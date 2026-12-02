import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_MAX_FRAMES,
  DEFAULT_STRIP_COLUMNS,
  DEFAULT_STRIP_ROWS,
  DEFAULT_TILE_WIDTH,
  DEFAULT_WIDTH,
  MS_PER_SECOND,
  TIME_DECIMAL_PLACES,
} from './constants.js';
import { planUniformSampleTimes } from './sampling.js';
import { resolveToolchain } from './toolchain.js';
import { formatVideoTime, normalizeVideoTimeRange, parseVideoTime } from './time.js';

const PROCESS_FAILURE_OUTPUT_MAX_CHARS = 12_000;
const FRAME_NUMBER_PAD_WIDTH = 6;
const JSON_INDENT = 2;
const RATE_PARTS = 2;
const URL_SCHEME_PATTERN = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:\/\/|[a-zA-Z][a-zA-Z0-9+.-]+:)/u;
const FALLBACK_EOF_OFFSETS = ['-1', '-5', '-30'];

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

const isAttachedPic = (stream) =>
  isRecord(stream) && isRecord(stream.disposition) && Number(stream.disposition.attached_pic) === 1;

const assertLocalInputPath = (inputPath) => {
  if (typeof inputPath !== 'string' || inputPath.trim().length === 0) {
    throw new Error('Input must be a local file path.');
  }

  const trimmed = inputPath.trim();
  if (URL_SCHEME_PATTERN.test(trimmed)) {
    throw new Error(`Input must be a local file path, not a URL or protocol URI ("${inputPath}").`);
  }
};

const findPrimaryVideoStream = (probe) =>
  probe.streams.find((stream) => stream.type === 'video' && !stream.attachedPic);

const assertHasVideoStream = (probe) => {
  const videoStream = findPrimaryVideoStream(probe);
  if (videoStream === undefined) {
    throw new Error(`Input "${probe.inputPath}" does not contain a video stream.`);
  }

  return videoStream;
};

const resolveEnvForCwd = (cwd) => {
  if (!cwd || !process.env.PATH) {
    return undefined;
  }

  const resolvedPath = process.env.PATH
    .split(path.delimiter)
    .map((entry) => (entry.length > 0 && !path.isAbsolute(entry) ? path.resolve(entry) : entry))
    .join(path.delimiter);
  return { ...process.env, PATH: resolvedPath };
};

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
      env: resolveEnvForCwd(input.cwd),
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

const readPositiveNumber = (record, key) => {
  const value = readNumber(record, key);
  return value !== undefined && value > 0 ? value : undefined;
};

const readDurationTag = (record) => {
  if (!isRecord(record) || !isRecord(record.tags)) {
    return undefined;
  }

  for (const [key, value] of Object.entries(record.tags)) {
    if (key.toLowerCase() !== 'duration' || typeof value !== 'string') {
      continue;
    }

    try {
      const parsed = parseVideoTime(value);
      if (parsed > 0) {
        return parsed;
      }
    } catch {
      // Ignore malformed duration tags.
    }
  }

  return undefined;
};

const parseFrameRate = (value) => {
  if (!value) {
    return undefined;
  }

  const parts = value.split('/');
  if (parts.length !== RATE_PARTS) {
    const parsed = readNumber({ value }, 'value');
    return parsed !== undefined && parsed > 0 ? parsed : undefined;
  }

  const numerator = Number(parts[0]);
  const denominator = Number(parts[1]);
  if (
    !Number.isFinite(numerator)
    || !Number.isFinite(denominator)
    || numerator <= 0
    || denominator <= 0
  ) {
    return undefined;
  }

  return numerator / denominator;
};

const parseStreamFacts = (stream) => {
  if (!isRecord(stream)) {
    return undefined;
  }

  const attachedPic = isAttachedPic(stream);
  return {
    ...(attachedPic ? { attachedPic: true } : {}),
    codecName: readString(stream, 'codec_name'),
    frameRate: parseFrameRate(readString(stream, 'avg_frame_rate'))
      ?? parseFrameRate(readString(stream, 'r_frame_rate')),
    height: readNumber(stream, 'height'),
    index: readNumber(stream, 'index') ?? 0,
    type: readString(stream, 'codec_type') ?? 'unknown',
    width: readNumber(stream, 'width'),
  };
};

const parseDurationSeconds = ({ format, rawVideoStream }) =>
  readPositiveNumber(format, 'duration')
  ?? (rawVideoStream ? readPositiveNumber(rawVideoStream, 'duration') : undefined)
  ?? readDurationTag(rawVideoStream)
  ?? readDurationTag(format);

export const parseProbe = ({ inputPath, json }) => {
  const rawStreams = Array.isArray(json.streams) ? json.streams : [];
  const streams = rawStreams.flatMap((stream) => {
    const parsed = parseStreamFacts(stream);
    return parsed === undefined ? [] : [parsed];
  });
  const rawVideoStream = rawStreams.find(
    (stream) =>
      isRecord(stream)
      && readString(stream, 'codec_type') === 'video'
      && !isAttachedPic(stream),
  );
  const videoStream = streams.find((stream) => stream.type === 'video' && !stream.attachedPic);
  const format = isRecord(json.format) ? json.format : {};
  const durationSeconds = parseDurationSeconds({ format, rawVideoStream });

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

const normalizeRangeForProbe = (probe, request) =>
  normalizeVideoTimeRange({
    durationSeconds: probe.durationSeconds,
    from: request.from,
    to: request.to,
  });

const formatSecondsArgument = (seconds) => seconds.toFixed(TIME_DECIMAL_PLACES);

const timeToken = (timecode) => timecode.replaceAll(':', '-').replaceAll('.', '-');

const fileExists = async (filePath) => {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
};

export const clampSampleTime = (seconds, durationSeconds) => {
  const nonNegative = Math.max(0, seconds);
  if (durationSeconds === undefined || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return nonNegative;
  }

  const endPadding = Math.min(0.1, Math.max(0.001, durationSeconds * 0.05));
  const maxSeconds = Math.max(0, durationSeconds - endPadding);
  return Math.min(nonNegative, maxSeconds);
};

const resolveSampleTimes = ({ durationSeconds, sampleTimes }) => {
  const seen = new Set();
  const resolved = [];

  for (const rawSeconds of sampleTimes) {
    const safeSeconds = clampSampleTime(rawSeconds, durationSeconds);
    const roundedSeconds = Math.round(safeSeconds * MS_PER_SECOND) / MS_PER_SECOND;
    const timecode = formatVideoTime(roundedSeconds);
    if (seen.has(timecode)) {
      continue;
    }

    seen.add(timecode);
    resolved.push({ seconds: roundedSeconds, timecode });
  }

  return resolved;
};

const runFrameExtraction = async ({
  inputArgs,
  inputPath,
  outputArgs,
  outputPath,
  streamSelector,
  toolchain,
  width,
}) => {
  await runProcess({
    command: toolchain.ffmpegPath,
    args: [
      '-v',
      'error',
      ...inputArgs,
      '-i',
      inputPath,
      '-map',
      streamSelector,
      ...outputArgs,
      '-vf',
      `scale=${width}:-2`,
      '-strict',
      'unofficial',
      '-q:v',
      '3',
      '-update',
      '1',
      '-y',
      outputPath,
    ],
  });
};

const extractFrameImage = async ({
  durationSeconds,
  fps,
  inputPath,
  outputPath,
  seconds,
  streamSelector,
  toolchain,
  width,
}) => {
  const outputDir = path.dirname(outputPath);
  await fs.mkdir(outputDir, { recursive: true });
  const tempPath = path.join(outputDir, `.frame-${process.pid}-${crypto.randomUUID()}.tmp.jpg`);

  const tryExtract = async ({ ignoreError = false, inputArgs, outputArgs }) => {
    await fs.rm(tempPath, { force: true });
    try {
      await runFrameExtraction({
        inputArgs,
        inputPath,
        outputArgs,
        outputPath: tempPath,
        streamSelector,
        toolchain,
        width,
      });
    } catch (error) {
      await fs.rm(tempPath, { force: true });
      if (ignoreError) {
        return false;
      }

      throw error;
    }

    if (await fileExists(tempPath)) {
      await fs.rename(tempPath, outputPath);
      return true;
    }

    return false;
  };

  try {
    if (await tryExtract({
      inputArgs: ['-ss', formatSecondsArgument(seconds)],
      outputArgs: ['-frames:v', '1'],
    })) {
      return;
    }

    if (durationSeconds !== undefined && durationSeconds > 0 && seconds > 0) {
      const frameStep = fps !== undefined && Number.isFinite(fps) && fps > 0 ? 1 / fps : 0;
      let backoff = Math.max(1, frameStep * 2);
      while (true) {
        const candidate = Math.max(0, seconds - backoff);
        if (await tryExtract({
          inputArgs: ['-ss', formatSecondsArgument(candidate)],
          outputArgs: [],
        })) {
          return;
        }

        if (candidate === 0) {
          break;
        }

        backoff *= 4;
      }
    } else {
      for (const eofOffset of FALLBACK_EOF_OFFSETS) {
        if (await tryExtract({
          ignoreError: true,
          inputArgs: ['-sseof', eofOffset],
          outputArgs: [],
        })) {
          return;
        }
      }

      if (seconds > 0 && await tryExtract({
        inputArgs: ['-ss', '0'],
        outputArgs: [],
      })) {
        return;
      }
    }

    throw new Error(`ffmpeg did not produce a video frame at ${formatVideoTime(seconds)}.`);
  } finally {
    await fs.rm(tempPath, { force: true });
  }
};

const buildFrameEntry = ({ frameNumber, outputPath, timecode, timeSeconds }) => ({
  frameNumber,
  path: outputPath,
  timecode,
  timeSeconds,
});

export const probeVideo = async (request) => {
  assertLocalInputPath(request.inputPath);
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
  fps,
  frameDir,
  inputPath,
  manifestPath,
  range,
  sampleTimes,
  streamSelector,
  toolchain,
  width,
}) => {
  const resolvedTimes = resolveSampleTimes({ durationSeconds, sampleTimes });
  const frames = [];
  for (let index = 0; index < resolvedTimes.length; index += 1) {
    const { seconds, timecode } = resolvedTimes[index];
    const frameNumber = index + 1;
    const outputPath = path.join(
      frameDir,
      `frame-${String(frameNumber).padStart(FRAME_NUMBER_PAD_WIDTH, '0')}-${timeToken(timecode)}.jpg`,
    );
    await extractFrameImage({
      durationSeconds,
      fps,
      inputPath,
      outputPath,
      seconds,
      streamSelector,
      toolchain,
      width,
    });
    frames.push(buildFrameEntry({ frameNumber, outputPath, timecode, timeSeconds: seconds }));
  }

  const manifest = {
    action: 'frames',
    frames,
    inputPath,
    manifestPath,
    ...(range === undefined ? {} : { range }),
  };
  await writeJson(manifestPath, manifest);
  return manifest;
};

export const extractFrames = async (request) => {
  assertLocalInputPath(request.inputPath);
  const toolchain = resolveToolchain(request.toolchain);
  const probe = await probeVideo({ inputPath: request.inputPath, toolchain: request.toolchain });
  const videoStream = assertHasVideoStream(probe);

  const hasAtTimes = request.atTimes !== undefined && request.atTimes.length > 0;
  const range = hasAtTimes ? undefined : normalizeRangeForProbe(probe, request);
  const sampleTimes = hasAtTimes
    ? request.atTimes.map((value) => parseVideoTime(value))
    : planUniformSampleTimes({
      coverRange: request.coverRange,
      durationSeconds: probe.durationSeconds,
      fps: request.fps,
      fromSeconds: range.fromSeconds,
      intervalSeconds: request.intervalSeconds,
      maxFrames: request.maxFrames,
      toSeconds: range.toSeconds,
    });

  const frameDir = path.join(request.outputDir, 'frames');
  const manifestPath = path.join(request.outputDir, 'frames-manifest.json');
  await fs.mkdir(frameDir, { recursive: true });

  return extractFramesAtTimes({
    durationSeconds: probe.durationSeconds,
    fps: probe.fps,
    frameDir,
    inputPath: request.inputPath,
    manifestPath,
    range,
    sampleTimes,
    streamSelector: `0:${videoStream.index}`,
    toolchain,
    width: request.width ?? DEFAULT_WIDTH,
  });
};

const composeStripImage = async ({ columns, ffmpegPath, frames, outputPath, rows, tileWidth }) => {
  if (frames.length === 0) {
    throw new Error('Cannot compose a motion strip without frames.');
  }

  const resolvedOutputPath = path.resolve(outputPath);
  const outputDir = path.dirname(resolvedOutputPath);
  await fs.mkdir(outputDir, { recursive: true });
  const tempDir = await fs.mkdtemp(path.join(outputDir, '.strip-tiles-'));

  try {
    for (let index = 0; index < frames.length; index += 1) {
      const linkedPath = path.join(tempDir, `${String(index + 1).padStart(4, '0')}.jpg`);
      await fs.copyFile(frames[index].path, linkedPath);
    }

    const paddedCount = columns * rows;
    const lastFramePath = frames[frames.length - 1].path;
    for (let index = frames.length; index < paddedCount; index += 1) {
      const linkedPath = path.join(tempDir, `${String(index + 1).padStart(4, '0')}.jpg`);
      await fs.copyFile(lastFramePath, linkedPath);
    }

    await runProcess({
      command: ffmpegPath,
      cwd: tempDir,
      args: [
        '-v',
        'error',
        '-framerate',
        '1',
        '-start_number',
        '1',
        '-i',
        '%04d.jpg',
        '-vf',
        `scale=${tileWidth}:-1,tile=${columns}x${rows}:padding=0:margin=0`,
        '-frames:v',
        '1',
        '-update',
        '1',
        '-y',
        resolvedOutputPath,
      ],
    });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
};

export const createMotionStrip = async (request) => {
  assertLocalInputPath(request.inputPath);
  const columns = request.columns ?? DEFAULT_STRIP_COLUMNS;
  const rows = request.rows ?? DEFAULT_STRIP_ROWS;
  const maxFrames = columns * rows;
  const frameManifest = await extractFrames({
    coverRange: true,
    fps: request.fps,
    from: request.from,
    inputPath: request.inputPath,
    maxFrames,
    outputDir: request.outputDir,
    to: request.to,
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

export const createOverview = async (request) => {
  assertLocalInputPath(request.inputPath);
  const toolchain = resolveToolchain(request.toolchain);
  const probe = await probeVideo({ inputPath: request.inputPath, toolchain: request.toolchain });
  const videoStream = assertHasVideoStream(probe);
  const range = normalizeRangeForProbe(probe, request);
  await fs.mkdir(request.outputDir, { recursive: true });
  const manifestPath = path.join(request.outputDir, 'overview-manifest.json');
  const contactSheetPath = path.join(request.outputDir, 'overview-contact-sheet.jpg');
  const frameDir = path.join(request.outputDir, 'frames');

  const sampleTimes = planUniformSampleTimes({
    durationSeconds: probe.durationSeconds,
    fromSeconds: range.fromSeconds,
    maxFrames: request.maxFrames ?? DEFAULT_MAX_FRAMES,
    toSeconds: range.toSeconds,
  });
  const framesManifest = await extractFramesAtTimes({
    durationSeconds: probe.durationSeconds,
    fps: probe.fps,
    frameDir,
    inputPath: request.inputPath,
    manifestPath: path.join(request.outputDir, 'frames-manifest.json'),
    range,
    sampleTimes,
    streamSelector: `0:${videoStream.index}`,
    toolchain,
    width: request.width ?? DEFAULT_WIDTH,
  });

  const contactColumns = Math.min(5, Math.max(1, framesManifest.frames.length));
  const contactRows = Math.max(1, Math.ceil(framesManifest.frames.length / contactColumns));
  await composeStripImage({
    columns: contactColumns,
    ffmpegPath: toolchain.ffmpegPath,
    frames: framesManifest.frames,
    outputPath: contactSheetPath,
    rows: contactRows,
    tileWidth: request.tileWidth ?? DEFAULT_TILE_WIDTH,
  });

  const manifest = {
    action: 'overview',
    contactSheetPath,
    frames: framesManifest.frames,
    inputPath: request.inputPath,
    manifestPath,
    probe,
    range,
  };
  await writeJson(manifestPath, manifest);
  return manifest;
};

export { runDoctor } from './toolchain.js';
