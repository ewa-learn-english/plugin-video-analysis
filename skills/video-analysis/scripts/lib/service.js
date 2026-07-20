import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_FRAME_FPS,
  DEFAULT_MAX_FRAMES,
  DEFAULT_MOTION_STRIP_FPS,
  DEFAULT_STRIP_COLUMNS,
  DEFAULT_STRIP_ROWS,
  DEFAULT_TILE_WIDTH,
  DEFAULT_WIDTH,
  TIME_DECIMAL_PLACES,
} from './constants.js';
import { planUniformSampleTimes } from './sampling.js';
import { resolveToolchain } from './toolchain.js';
import { formatVideoTime, normalizeVideoTimeRange, parseVideoTime } from './time.js';

const PROCESS_FAILURE_OUTPUT_MAX_CHARS = 12_000;
const FRAME_NUMBER_PAD_WIDTH = 6;
const JSON_INDENT = 2;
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

const normalizeRangeForProbe = (probe, request) =>
  normalizeVideoTimeRange({
    durationSeconds: probe.durationSeconds,
    from: request.from,
    to: request.to,
  });

const resolveSampleFps = (request) => {
  if (request.fps !== undefined) {
    return request.fps;
  }

  if (request.intervalSeconds !== undefined) {
    return DEFAULT_FRAME_FPS / request.intervalSeconds;
  }

  return undefined;
};

const formatSecondsArgument = (seconds) => seconds.toFixed(TIME_DECIMAL_PLACES);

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
  return safeSeconds;
};

const buildFrameEntry = ({ frameNumber, outputPath, timeSeconds }) => ({
  frameNumber,
  path: outputPath,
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
    const outputPath = path.join(
      frameDir,
      `frame-${String(frameNumber).padStart(FRAME_NUMBER_PAD_WIDTH, '0')}-${timeToken(timeSeconds)}.jpg`,
    );
    const safeSeconds = await extractFrameImage({
      durationSeconds,
      inputPath,
      outputPath,
      seconds: timeSeconds,
      toolchain,
      width,
    });
    frames.push(buildFrameEntry({ frameNumber, outputPath, timeSeconds: safeSeconds }));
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

  const sampleTimes = request.atTimes !== undefined && request.atTimes.length > 0
    ? request.atTimes.map((value) => parseVideoTime(value))
    : planUniformSampleTimes({
      durationSeconds: probe.durationSeconds,
      fps: resolveSampleFps(request),
      fromSeconds: range.fromSeconds,
      intervalSeconds: request.intervalSeconds,
      maxFrames: request.maxFrames,
      toSeconds: range.toSeconds,
    });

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
};

const composeStripImage = async ({ columns, ffmpegPath, frames, outputPath, rows, tileWidth }) => {
  if (frames.length === 0) {
    throw new Error('Cannot compose a motion strip without frames.');
  }

  const tempDir = path.join(path.dirname(outputPath), `.strip-tiles-${process.pid}`);
  await fs.mkdir(tempDir, { recursive: true });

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
    fps: request.fps ?? DEFAULT_MOTION_STRIP_FPS,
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
  const toolchain = resolveToolchain(request.toolchain);
  const probe = await probeVideo({ inputPath: request.inputPath, toolchain: request.toolchain });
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
    frameDir,
    inputPath: request.inputPath,
    manifestPath: path.join(request.outputDir, 'frames-manifest.json'),
    range,
    sampleTimes,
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
