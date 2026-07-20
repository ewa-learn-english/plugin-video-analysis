import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_DIFF_THRESHOLDS,
  DEFAULT_DIFF_WIDTH,
  DEFAULT_FRAME_FPS,
  DEFAULT_MAX_FRAMES,
  DEFAULT_MOTION_STRIP_FPS,
  DEFAULT_OVERVIEW_FPS,
  DEFAULT_OVERVIEW_STRIP_COUNT,
  DEFAULT_ROI,
  DEFAULT_STRIP_COLUMNS,
  DEFAULT_STRIP_ROWS,
  DEFAULT_TILE_WIDTH,
  DEFAULT_WIDTH,
  TIME_DECIMAL_PLACES,
} from './constants.js';
import { computeVideoRawFrameDiff } from './diff.js';
import { selectRetainedFrameIndexes } from './retention.js';
import { planSparseSampleTimes } from './sampling.js';
import { resolveToolchain } from './toolchain.js';
import { formatVideoTime, normalizeVideoTimeRange, parseVideoTime } from './time.js';

const PROCESS_FAILURE_OUTPUT_MAX_CHARS = 12_000;
const FRAME_NUMBER_PAD_WIDTH = 6;
const JSON_INDENT = 2;
const METRIC_DECIMAL_SCALE = 1000;
const FOLLOW_UP_PADDING_SECONDS = 0.25;
const FOLLOW_UP_MERGE_GAP_SECONDS = 0.75;
const MIN_DIMENSION = 2;
const EVEN_DIVISOR = 2;
const RATE_PARTS = 2;

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

const trimProcessOutput = (value) => {
  const trimmed = value.trim();
  return trimmed.length <= PROCESS_FAILURE_OUTPUT_MAX_CHARS
    ? trimmed
    : `[truncated]\n${trimmed.slice(-PROCESS_FAILURE_OUTPUT_MAX_CHARS)}`;
};

const runProcess = (input) =>
  new Promise((resolve, reject) => {
    const child = spawn(input.command, input.args, {
      cwd: input.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => {
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr.push(String(chunk));
    });
    child.on('error', reject);
    child.on('close', (exitCode) => {
      if (exitCode === 0) {
        resolve({ stderr: stderr.join(''), stdout: Buffer.concat(stdout) });
        return;
      }

      reject(new Error([
        `${path.basename(input.command)} ${input.args.join(' ')} failed with exit code ${exitCode ?? 'unknown'}`,
        trimProcessOutput(stderr.join('')),
      ].filter((line) => line.length > 0).join('\n')));
    });
  });

const parseJsonObject = (value) => {
  const parsed = JSON.parse(value.toString('utf8'));
  if (!isRecord(parsed)) {
    throw new Error('ffprobe returned invalid JSON.');
  }

  return parsed;
};

const readString = (record, key) => {
  const value = record[key];
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
};

const readNumber = (record, key) => {
  const value = record[key];
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }

  const parsed = typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
};

const parseFrameRate = (value) => {
  if (!value) {
    return undefined;
  }

  const parts = value.split('/');
  if (parts.length !== RATE_PARTS) {
    return readNumber({ value }, 'value');
  }

  const numerator = Number(parts[0]);
  const denominator = Number(parts[1]);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return undefined;
  }

  return numerator / denominator;
};

const parseStreamFacts = (stream) => {
  if (!isRecord(stream)) {
    return undefined;
  }

  return {
    codecName: readString(stream, 'codec_name'),
    frameRate: parseFrameRate(readString(stream, 'avg_frame_rate') ?? readString(stream, 'r_frame_rate')),
    height: readNumber(stream, 'height'),
    index: readNumber(stream, 'index') ?? 0,
    type: readString(stream, 'codec_type') ?? 'unknown',
    width: readNumber(stream, 'width'),
  };
};

const parseProbe = ({ inputPath, json }) => {
  const streams = (json.streams ?? []).flatMap((stream) => {
    const parsed = parseStreamFacts(stream);
    return parsed === undefined ? [] : [parsed];
  });
  const videoStream = streams.find((stream) => stream.type === 'video');
  const format = json.format ?? {};
  const durationSeconds = readNumber(format, 'duration') ?? 0;

  return {
    audioAnalyzed: false,
    durationSeconds,
    formatName: readString(format, 'format_name'),
    fps: videoStream?.frameRate,
    height: videoStream?.height,
    inputPath,
    streams,
    width: videoStream?.width,
  };
};

const writeJson = async (filePath, value) => {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(value, undefined, JSON_INDENT)}\n`);
};

const roundMetric = (value) => Math.round(value * METRIC_DECIMAL_SCALE) / METRIC_DECIMAL_SCALE;

const normalizeThresholds = (request) => ({
  changedThreshold: request.changedThreshold ?? DEFAULT_DIFF_THRESHOLDS.changedThreshold,
  heartbeatSeconds: request.heartbeatSeconds ?? DEFAULT_DIFF_THRESHOLDS.heartbeatSeconds,
  pixelDiffThreshold: request.pixelDiffThreshold ?? DEFAULT_DIFF_THRESHOLDS.pixelDiffThreshold,
  roiChangedThreshold: request.roiChangedThreshold ?? DEFAULT_DIFF_THRESHOLDS.roiChangedThreshold,
});

const normalizeRangeForProbe = (probe, request) =>
  normalizeVideoTimeRange({
    durationSeconds: probe.durationSeconds,
    from: request.from,
    to: request.to,
  });

const resolveFrameFps = (request) => {
  if (request.fps !== undefined) {
    return request.fps;
  }

  if (request.intervalSeconds !== undefined) {
    return DEFAULT_FRAME_FPS / request.intervalSeconds;
  }

  return DEFAULT_FRAME_FPS;
};

const normalizeDiffDimension = (value) => {
  const dimension = Math.max(MIN_DIMENSION, Math.round(value));
  return dimension % EVEN_DIVISOR === 0 ? dimension : dimension + 1;
};

const createRawFrameFilter = ({ fps, height, width }) =>
  [
    `fps=${fps}`,
    `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,
    'format=gray',
  ].join(',');

const formatSecondsArgument = (seconds) => seconds.toFixed(TIME_DECIMAL_PLACES);

const extractRawFrames = async ({ diffWidth, fps, inputPath, probe, range, toolchain }) => {
  const fromSeconds = range.fromSeconds ?? 0;
  const toSeconds = range.toSeconds ?? probe.durationSeconds;
  const durationSeconds = toSeconds - fromSeconds;
  if (durationSeconds <= 0) {
    return [];
  }

  const width = normalizeDiffDimension(diffWidth);
  const height = width;
  const output = await runProcess({
    command: toolchain.ffmpegPath,
    args: [
      '-v',
      'error',
      '-ss',
      formatSecondsArgument(fromSeconds),
      '-i',
      inputPath,
      '-map',
      '0:v:0',
      '-t',
      formatSecondsArgument(durationSeconds),
      '-vf',
      createRawFrameFilter({ fps, height, width }),
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      'pipe:1',
    ],
  });
  const frameSize = width * height;
  if (output.stdout.length % frameSize !== 0) {
    throw new Error([
      'ffmpeg raw frame output did not align to the expected diff frame size.',
      `Expected ${width}x${height} gray frames (${frameSize} bytes each), got ${output.stdout.length} bytes.`,
    ].join(' '));
  }

  const frames = [];
  for (let offset = 0; offset + frameSize <= output.stdout.length; offset += frameSize) {
    const index = frames.length;
    frames.push({
      data: output.stdout.subarray(offset, offset + frameSize),
      index,
      timeSeconds: fromSeconds + index / fps,
    });
  }

  return frames;
};

const zeroMetrics = () => ({
  changedPct: 0,
  meanDelta: 0,
  roiChangedPct: 0,
  roiMeanDelta: 0,
  samePct: 100,
});

const buildDiffFrames = ({ diffHeight, diffWidth, probe, rawFrames, roi, thresholds }) =>
  rawFrames.map((frame, index) => {
    const previous = rawFrames[Math.max(0, index - 1)] ?? frame;
    const metrics = index === 0
      ? zeroMetrics()
      : computeVideoRawFrameDiff({
        current: frame.data,
        height: diffHeight,
        previous: previous.data,
        roi,
        threshold: thresholds.pixelDiffThreshold,
        width: diffWidth,
      });

    return {
      frameNumber: Math.max(1, Math.round(frame.timeSeconds * (probe.fps ?? DEFAULT_FRAME_FPS)) + 1),
      index: frame.index,
      metrics,
      timeSeconds: frame.timeSeconds,
    };
  });

const toDiffSamples = (frames) =>
  frames.map((frame) => ({
    changedPct: frame.metrics.changedPct,
    index: frame.index,
    roiChangedPct: frame.metrics.roiChangedPct,
    timeSeconds: frame.timeSeconds,
  }));

const pickEvenly = (values, count) => {
  if (count <= 0 || values.length === 0) {
    return [];
  }

  if (values.length <= count) {
    return values;
  }

  const step = (values.length - 1) / Math.max(1, count - 1);
  return Array.from({ length: count }, (_value, index) =>
    values[Math.round(index * step)]).filter((value) => value !== undefined);
};

const limitSelections = ({ maxFrames, selections }) => {
  if (maxFrames === undefined || selections.length <= maxFrames) {
    return selections;
  }

  if (maxFrames <= 0) {
    return [];
  }

  const important = selections.filter((selection) =>
    selection.reasons.includes('diff') || selection.reasons.includes('roi-diff'));
  if (important.length >= maxFrames) {
    return [...pickEvenly(important, maxFrames)].toSorted((left, right) => left.index - right.index);
  }

  const importantIndexes = new Set(important.map((selection) => selection.index));
  const remainingSlots = Math.max(0, maxFrames - important.length);
  const supplemental = pickEvenly(
    selections.filter((selection) => !importantIndexes.has(selection.index)),
    remainingSlots,
  );
  return [...important, ...supplemental].toSorted((left, right) => left.index - right.index);
};

const selectFrames = ({ dedupe, diffFrames, maxFrames, request, thresholds }) => {
  const selected = dedupe === 'none'
    ? diffFrames.map((frame) => ({ index: frame.index, reasons: ['uniform'] }))
    : selectRetainedFrameIndexes({
      burstNeighborhood: request.burstNeighborhood,
      samples: toDiffSamples(diffFrames),
      thresholds,
    });

  return limitSelections({ maxFrames, selections: selected });
};

const timeToken = (seconds) => formatVideoTime(seconds).replaceAll(':', '-').replaceAll('.', '-');

const clampSampleTime = (seconds, durationSeconds) => {
  const endPadding = Math.min(0.1, Math.max(0.001, durationSeconds * 0.05));
  const maxSeconds = Math.max(0, durationSeconds - endPadding);
  return Math.max(0, Math.min(seconds, maxSeconds));
};

const extractFrameImage = async ({ durationSeconds, inputPath, outputPath, seconds, toolchain, width }) => {
  const safeSeconds = durationSeconds === undefined
    ? seconds
    : clampSampleTime(seconds, durationSeconds);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await runProcess({
    command: toolchain.ffmpegPath,
    args: [
      '-v',
      'error',
      '-ss',
      formatSecondsArgument(safeSeconds),
      '-i',
      inputPath,
      '-map',
      '0:v:0',
      '-frames:v',
      '1',
      '-vf',
      `scale=${width}:-2`,
      '-strict',
      'unofficial',
      '-q:v',
      '3',
      '-y',
      outputPath,
    ],
  });
  await fs.access(outputPath);
};

const buildFrameEntry = ({ diffFrame, outputPath, selection }) => ({
  changedPct: roundMetric(diffFrame.metrics.changedPct),
  frameNumber: diffFrame.frameNumber,
  path: outputPath,
  reasons: selection.reasons,
  roiChangedPct: roundMetric(diffFrame.metrics.roiChangedPct),
  samePct: roundMetric(diffFrame.metrics.samePct),
  timecode: formatVideoTime(diffFrame.timeSeconds),
  timeSeconds: diffFrame.timeSeconds,
});

const buildUniformFrameEntry = ({ frameNumber, outputPath, timeSeconds }) => ({
  frameNumber,
  path: outputPath,
  reasons: ['uniform'],
  timecode: formatVideoTime(timeSeconds),
  timeSeconds,
});

export const probeVideo = async (request) => {
  const toolchain = resolveToolchain(request.toolchain);
  const output = await runProcess({
    command: toolchain.ffprobePath,
    args: ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', request.inputPath],
  });
  const json = parseJsonObject(output.stdout);
  return parseProbe({
    inputPath: request.inputPath,
    json: {
      format: isRecord(json.format) ? json.format : undefined,
      streams: Array.isArray(json.streams) ? json.streams : [],
    },
  });
};

const extractFramesAtTimes = async ({
  durationSeconds,
  frameDir,
  inputPath,
  manifestPath,
  range,
  sampleTimes,
  toolchain,
  width,
}) => {
  const frames = [];
  for (let index = 0; index < sampleTimes.length; index += 1) {
    const timeSeconds = sampleTimes[index];
    const frameNumber = index + 1;
    const safeSeconds = durationSeconds === undefined
      ? timeSeconds
      : clampSampleTime(timeSeconds, durationSeconds);
    const outputPath = path.join(
      frameDir,
      `frame-${String(frameNumber).padStart(FRAME_NUMBER_PAD_WIDTH, '0')}-${timeToken(safeSeconds)}.jpg`,
    );
    await extractFrameImage({
      durationSeconds,
      inputPath,
      outputPath,
      seconds: timeSeconds,
      toolchain,
      width,
    });
    frames.push(buildUniformFrameEntry({
      frameNumber,
      outputPath,
      timeSeconds: safeSeconds,
    }));
  }

  const manifest = {
    action: 'frames',
    frames,
    inputPath,
    manifestPath,
    range,
  };
  await writeJson(manifestPath, manifest);
  return manifest;
};

export const extractFrames = async (request) => {
  const toolchain = resolveToolchain(request.toolchain);
  const probe = await probeVideo({ inputPath: request.inputPath, toolchain: request.toolchain });
  const range = normalizeRangeForProbe(probe, request);
  const frameDir = path.join(request.outputDir, 'frames');
  const manifestPath = path.join(request.outputDir, 'frames-manifest.json');
  await fs.mkdir(frameDir, { recursive: true });

  if (request.atTimes !== undefined && request.atTimes.length > 0) {
    const sampleTimes = request.atTimes.map((value) => parseVideoTime(value));
    return extractFramesAtTimes({
      durationSeconds: probe.durationSeconds,
      frameDir,
      inputPath: request.inputPath,
      manifestPath,
      range,
      sampleTimes,
      toolchain,
      width: request.width ?? DEFAULT_WIDTH,
    });
  }

  const thresholds = normalizeThresholds(request);
  const fps = resolveFrameFps(request);
  const diffWidth = normalizeDiffDimension(request.diffWidth ?? DEFAULT_DIFF_WIDTH);
  const diffHeight = diffWidth;
  const rawFrames = await extractRawFrames({
    diffWidth,
    fps,
    inputPath: request.inputPath,
    probe,
    range,
    toolchain,
  });
  const diffFrames = buildDiffFrames({
    diffHeight,
    diffWidth,
    probe,
    rawFrames,
    roi: request.roi ?? DEFAULT_ROI,
    thresholds,
  });
  const selections = selectFrames({
    dedupe: request.dedupe ?? 'percent',
    diffFrames,
    maxFrames: request.maxFrames,
    request,
    thresholds,
  });

  const frames = [];
  const framesByIndex = new Map(diffFrames.map((frame) => [frame.index, frame]));
  for (const selection of selections) {
    const diffFrame = framesByIndex.get(selection.index);
    if (!diffFrame) {
      continue;
    }

    const outputPath = path.join(
      frameDir,
      `frame-${String(diffFrame.frameNumber).padStart(FRAME_NUMBER_PAD_WIDTH, '0')}-${timeToken(diffFrame.timeSeconds)}.jpg`,
    );
    await extractFrameImage({
      durationSeconds: probe.durationSeconds,
      inputPath: request.inputPath,
      outputPath,
      seconds: diffFrame.timeSeconds,
      toolchain,
      width: request.width ?? DEFAULT_WIDTH,
    });
    frames.push(buildFrameEntry({ diffFrame, outputPath, selection }));
  }

  const manifest = {
    action: 'frames',
    frames,
    inputPath: request.inputPath,
    manifestPath,
    range,
  };
  await writeJson(manifestPath, manifest);
  return manifest;
};

const composeStripImage = async ({ columns, ffmpegPath, frames, outputPath, rows, tileWidth }) => {
  if (frames.length === 0) {
    throw new Error('Cannot compose a motion strip without frames.');
  }

  const tempDir = path.join(path.dirname(outputPath), `.strip-tiles-${process.pid}`);
  await fs.mkdir(tempDir, { recursive: true });

  try {
    const linkedPaths = [];
    for (let index = 0; index < frames.length; index += 1) {
      const linkedPath = path.join(tempDir, `${String(index + 1).padStart(4, '0')}.jpg`);
      await fs.copyFile(frames[index].path, linkedPath);
      linkedPaths.push(linkedPath);
    }

    const paddedCount = columns * rows;
    while (linkedPaths.length < paddedCount) {
      const linkedPath = path.join(tempDir, `${String(linkedPaths.length + 1).padStart(4, '0')}.jpg`);
      await fs.copyFile(frames.at(-1).path, linkedPath);
      linkedPaths.push(linkedPath);
    }

    await runProcess({
      command: ffmpegPath,
      args: [
        '-v',
        'error',
        '-framerate',
        '1',
        '-start_number',
        '1',
        '-i',
        path.join(tempDir, '%04d.jpg'),
        '-vf',
        `scale=${tileWidth}:-1,tile=${columns}x${rows}:padding=0:margin=0`,
        '-frames:v',
        '1',
        '-y',
        outputPath,
      ],
    });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
};

export const createMotionStrip = async (request) => {
  const columns = request.columns ?? DEFAULT_STRIP_COLUMNS;
  const rows = request.rows ?? DEFAULT_STRIP_ROWS;
  const maxFrames = columns * rows;
  await fs.mkdir(request.outputDir, { recursive: true });
  const frameManifest = await extractFrames({
    ...request,
    dedupe: request.dedupe ?? 'percent',
    fps: request.fps ?? DEFAULT_MOTION_STRIP_FPS,
    maxFrames,
    outputDir: request.outputDir,
    toolchain: request.toolchain,
    width: request.width ?? DEFAULT_WIDTH,
  });
  const imagePath = path.join(request.outputDir, 'motion-strip.jpg');
  const manifestPath = path.join(request.outputDir, 'motion-strip-manifest.json');
  const toolchain = resolveToolchain(request.toolchain);
  await composeStripImage({
    columns,
    ffmpegPath: toolchain.ffmpegPath,
    frames: frameManifest.frames,
    outputPath: imagePath,
    rows,
    tileWidth: request.tileWidth ?? DEFAULT_TILE_WIDTH,
  });
  const manifest = {
    action: 'motion-strip',
    frames: frameManifest.frames,
    grid: { columns, rows },
    imagePath,
    inputPath: request.inputPath,
    manifestPath,
    range: frameManifest.range,
  };
  await writeJson(manifestPath, manifest);
  return manifest;
};

const createFollowUpRange = ({ durationSeconds, peak }) => {
  const fromSeconds = Math.max(0, peak.timeSeconds - FOLLOW_UP_PADDING_SECONDS);
  const toSeconds = Math.min(durationSeconds, peak.timeSeconds + FOLLOW_UP_PADDING_SECONDS);
  return {
    fromSeconds,
    reason: 'motion peak',
    score: Math.max(peak.changedPct, peak.roiChangedPct),
    timecode: `${formatVideoTime(fromSeconds)}-${formatVideoTime(toSeconds)}`,
    toSeconds,
  };
};

const withRangeEnd = ({ durationSeconds, peak, range }) => {
  const toSeconds = Math.min(durationSeconds, peak.timeSeconds + FOLLOW_UP_PADDING_SECONDS);
  return {
    ...range,
    score: Math.max(range.score, Math.max(peak.changedPct, peak.roiChangedPct)),
    timecode: `${formatVideoTime(range.fromSeconds)}-${formatVideoTime(toSeconds)}`,
    toSeconds,
  };
};

const createFollowUpRanges = ({ durationSeconds, samples, thresholds }) => {
  const peaks = samples.filter((sample) =>
    sample.changedPct >= thresholds.changedThreshold
    || sample.roiChangedPct >= thresholds.roiChangedThreshold);
  const ranges = [];
  for (const peak of peaks) {
    const previous = ranges.at(-1);
    if (previous && peak.timeSeconds - previous.toSeconds <= FOLLOW_UP_MERGE_GAP_SECONDS) {
      ranges[ranges.length - 1] = withRangeEnd({ durationSeconds, peak, range: previous });
      continue;
    }

    ranges.push(createFollowUpRange({ durationSeconds, peak }));
  }

  return ranges
    .toSorted((left, right) => right.score - left.score)
    .slice(0, DEFAULT_OVERVIEW_STRIP_COUNT)
    .toSorted((left, right) => left.fromSeconds - right.fromSeconds)
    .map(({ score: _score, ...range }) => range);
};

export const createOverview = async (request) => {
  const toolchain = resolveToolchain(request.toolchain);
  const probe = await probeVideo({ inputPath: request.inputPath, toolchain: request.toolchain });
  const range = normalizeRangeForProbe(probe, request);
  await fs.mkdir(request.outputDir, { recursive: true });
  const manifestPath = path.join(request.outputDir, 'overview-manifest.json');
  const contactSheetPath = path.join(request.outputDir, 'overview-contact-sheet.jpg');

  const sampleTimes = planSparseSampleTimes({
    durationSeconds: probe.durationSeconds,
    fromSeconds: range.fromSeconds,
    maxFrames: request.maxFrames ?? DEFAULT_MAX_FRAMES,
    toSeconds: range.toSeconds,
  });
  const sparseFramesManifest = await extractFramesAtTimes({
    durationSeconds: probe.durationSeconds,
    frameDir: path.join(request.outputDir, 'sparse-frames'),
    inputPath: request.inputPath,
    manifestPath: path.join(request.outputDir, 'sparse-frames-manifest.json'),
    range,
    sampleTimes,
    toolchain,
    width: request.width ?? DEFAULT_WIDTH,
  });

  const overviewDiffWidth = normalizeDiffDimension(DEFAULT_DIFF_WIDTH);
  const rawFrames = await extractRawFrames({
    diffWidth: overviewDiffWidth,
    fps: DEFAULT_OVERVIEW_FPS,
    inputPath: request.inputPath,
    probe,
    range,
    toolchain,
  });
  const diffFrames = buildDiffFrames({
    diffHeight: overviewDiffWidth,
    diffWidth: overviewDiffWidth,
    probe,
    rawFrames,
    roi: DEFAULT_ROI,
    thresholds: DEFAULT_DIFF_THRESHOLDS,
  });
  const followUpRanges = createFollowUpRanges({
    durationSeconds: probe.durationSeconds,
    samples: toDiffSamples(diffFrames),
    thresholds: DEFAULT_DIFF_THRESHOLDS,
  });

  const strips = [];
  for (const followUpRange of followUpRanges) {
    const stripDir = path.join(
      request.outputDir,
      `motion-strip-${timeToken(followUpRange.fromSeconds)}-${timeToken(followUpRange.toSeconds)}`,
    );
    strips.push(await createMotionStrip({
      columns: DEFAULT_STRIP_COLUMNS,
      from: followUpRange.fromSeconds,
      inputPath: request.inputPath,
      outputDir: stripDir,
      rows: DEFAULT_STRIP_ROWS,
      to: followUpRange.toSeconds,
      toolchain: request.toolchain,
    }));
  }

  const contactColumns = Math.min(5, Math.max(1, sparseFramesManifest.frames.length));
  const contactRows = Math.max(1, Math.ceil(sparseFramesManifest.frames.length / contactColumns));
  await composeStripImage({
    columns: contactColumns,
    ffmpegPath: toolchain.ffmpegPath,
    frames: sparseFramesManifest.frames,
    outputPath: contactSheetPath,
    rows: contactRows,
    tileWidth: request.width ?? DEFAULT_TILE_WIDTH,
  });

  const manifest = {
    action: 'overview',
    contactSheetPath,
    followUpRanges,
    inputPath: request.inputPath,
    manifestPath,
    probe,
    range,
    sparseFrames: sparseFramesManifest.frames,
    strips,
  };
  await writeJson(manifestPath, manifest);
  return manifest;
};

export { runDoctor } from './toolchain.js';
