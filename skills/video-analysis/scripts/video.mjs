#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  createMotionStrip,
  createOverview,
  extractFrames,
  probeVideo,
  runDoctor,
} from './lib/service.js';

const GRID_PATTERN = /^(\d+)x(\d+)$/u;

const usage = `Usage:
  node skills/video-analysis/scripts/video.mjs doctor
  node skills/video-analysis/scripts/video.mjs probe --input VIDEO [--ffmpeg-path PATH] [--ffprobe-path PATH]
  node skills/video-analysis/scripts/video.mjs overview --input VIDEO --output-dir DIR [--from TIME --to TIME] [--max-frames N] [--width N] [--tile-width N]
  node skills/video-analysis/scripts/video.mjs frames --input VIDEO --output-dir DIR [--from TIME --to TIME] [--fps N|--interval N] [--at TIME] [--max-frames N] [--width N]
  node skills/video-analysis/scripts/video.mjs motion-strip --input VIDEO --output-dir DIR --from TIME --to TIME [--fps N] [--grid COLUMNSxROWS] [--tile-width N] [--width N]

Time inputs accept seconds, SS.mmm, MM:SS, or HH:MM:SS.mmm.
All commands print structured JSON to stdout. Write artifacts only under the requested output directory.
`;

const appendOption = (options, key, value) => {
  if (Object.hasOwn(options, key)) {
    const existing = options[key];
    options[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
    return;
  }

  options[key] = value;
};

const parseArguments = (argv) => {
  const [command, ...rest] = argv;
  const options = {};
  const positionals = [];

  for (let index = 0; index < rest.length; index += 1) {
    const raw = rest[index];
    if (!raw.startsWith('--')) {
      positionals.push(raw);
      continue;
    }

    const option = raw.slice(2);
    const equalsIndex = option.indexOf('=');
    if (equalsIndex !== -1) {
      appendOption(options, option.slice(0, equalsIndex), option.slice(equalsIndex + 1));
      continue;
    }

    if (option === 'help') {
      options.help = true;
      continue;
    }

    const next = rest[index + 1];
    if (index + 1 >= rest.length || next.startsWith('--')) {
      options[option] = true;
      continue;
    }

    appendOption(options, option, next);
    index += 1;
  }

  return { command, options, positionals };
};

function fail(message) {
  throw new Error(`${message}\n\n${usage}`);
}

const optionalOption = (args, name) => {
  const raw = args.options[name];
  const value = Array.isArray(raw) ? raw[raw.length - 1] : raw;
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const requireOption = (args, name) => {
  const value = optionalOption(args, name);
  if (value === undefined) {
    fail(`Expected --${name}.`);
  }

  return value;
};

const optionalNumberOption = (args, name) => {
  const value = optionalOption(args, name);
  if (value === undefined) {
    return undefined;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    fail(`Expected --${name} to be a number.`);
  }

  return parsed;
};

const optionalPositiveNumberOption = (args, name) => {
  const parsed = optionalNumberOption(args, name);
  if (parsed === undefined) {
    return undefined;
  }

  if (parsed <= 0) {
    fail(`Expected --${name} to be greater than 0.`);
  }

  return parsed;
};

const optionalPositiveIntegerOption = (args, name) => {
  const parsed = optionalPositiveNumberOption(args, name);
  if (parsed === undefined) {
    return undefined;
  }

  if (!Number.isInteger(parsed)) {
    fail(`Expected --${name} to be a positive integer.`);
  }

  return parsed;
};

const collectRepeatedOption = (args, name) => {
  const value = args.options[name];
  if (value === undefined) {
    return [];
  }

  return (Array.isArray(value) ? value : [value]).filter((entry) => typeof entry === 'string');
};

const parseGrid = (value) => {
  if (value === undefined) {
    return {};
  }

  const match = GRID_PATTERN.exec(value);
  if (match === null) {
    fail('Expected --grid to use COLUMNSxROWS, for example 5x3.');
  }

  const columns = Number(match[1]);
  const rows = Number(match[2]);
  if (!Number.isSafeInteger(columns) || !Number.isSafeInteger(rows) || columns <= 0 || rows <= 0) {
    fail('Expected --grid to use COLUMNSxROWS, for example 5x3.');
  }

  return { columns, rows };
};

const toolchainFromArguments = (args) => {
  const ffmpegPath = optionalOption(args, 'ffmpeg-path');
  const ffprobePath = optionalOption(args, 'ffprobe-path');
  return ffmpegPath === undefined && ffprobePath === undefined
    ? undefined
    : { ffmpegPath, ffprobePath };
};

const emitJson = (value) => {
  console.log(JSON.stringify(value, undefined, 2));
};

const runDoctorCommand = (args) => {
  const report = runDoctor(toolchainFromArguments(args) ?? {});
  emitJson(report);
  if (!report.ok) {
    process.exitCode = 1;
  }
};

const runProbeCommand = async (args) => {
  const probe = await probeVideo({
    inputPath: requireOption(args, 'input'),
    toolchain: toolchainFromArguments(args),
  });
  emitJson({ action: 'probe', ok: true, probe });
};

const runOverviewCommand = async (args) => {
  const manifest = await createOverview({
    from: optionalOption(args, 'from'),
    inputPath: requireOption(args, 'input'),
    maxFrames: optionalPositiveIntegerOption(args, 'max-frames'),
    outputDir: requireOption(args, 'output-dir'),
    tileWidth: optionalPositiveNumberOption(args, 'tile-width'),
    to: optionalOption(args, 'to'),
    toolchain: toolchainFromArguments(args),
    width: optionalPositiveNumberOption(args, 'width'),
  });
  emitJson({ action: 'overview', ok: true, ...manifest });
};

const runFramesCommand = async (args) => {
  const fps = optionalPositiveNumberOption(args, 'fps');
  const intervalSeconds = optionalPositiveNumberOption(args, 'interval');
  if (fps !== undefined && intervalSeconds !== undefined) {
    fail('Expected --fps or --interval for frames, not both.');
  }

  const atTimes = collectRepeatedOption(args, 'at');
  const manifest = await extractFrames({
    atTimes: atTimes.length > 0 ? atTimes : undefined,
    fps,
    from: optionalOption(args, 'from'),
    inputPath: requireOption(args, 'input'),
    intervalSeconds,
    maxFrames: optionalPositiveIntegerOption(args, 'max-frames'),
    outputDir: requireOption(args, 'output-dir'),
    to: optionalOption(args, 'to'),
    toolchain: toolchainFromArguments(args),
    width: optionalPositiveNumberOption(args, 'width'),
  });
  emitJson({ ok: true, ...manifest });
};

const runMotionStripCommand = async (args) => {
  const gridOption = Object.hasOwn(args.options, 'grid')
    ? (optionalOption(args, 'grid') ?? '')
    : undefined;
  const grid = parseGrid(gridOption);
  const manifest = await createMotionStrip({
    columns: grid.columns,
    fps: optionalPositiveNumberOption(args, 'fps'),
    from: requireOption(args, 'from'),
    inputPath: requireOption(args, 'input'),
    outputDir: requireOption(args, 'output-dir'),
    rows: grid.rows,
    tileWidth: optionalPositiveNumberOption(args, 'tile-width'),
    to: requireOption(args, 'to'),
    toolchain: toolchainFromArguments(args),
    width: optionalPositiveNumberOption(args, 'width'),
  });
  emitJson({ ok: true, ...manifest });
};

const isHelpRequest = (args) =>
  args.command === undefined
  || args.command === 'help'
  || args.command === '--help'
  || args.command === '-h'
  || args.options.help === true
  || args.positionals.includes('-h');

const main = async () => {
  const args = parseArguments(process.argv.slice(2));
  if (isHelpRequest(args)) {
    console.log(usage);
    return;
  }

  switch (args.command) {
    case 'doctor': {
      runDoctorCommand(args);
      return;
    }
    case 'probe': {
      await runProbeCommand(args);
      return;
    }
    case 'overview': {
      await runOverviewCommand(args);
      return;
    }
    case 'frames': {
      await runFramesCommand(args);
      return;
    }
    case 'motion-strip': {
      await runMotionStripCommand(args);
      return;
    }
    default: {
      fail(`Unknown command "${args.command}".`);
    }
  }
};

const resolveCanonicalPath = (filePath) => {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
};

const isDirectExecution = () => {
  const entryPath = process.argv[1];
  if (!entryPath) {
    return false;
  }

  return resolveCanonicalPath(entryPath) === resolveCanonicalPath(fileURLToPath(import.meta.url));
};

if (isDirectExecution()) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

export {
  main,
  parseArguments,
  parseGrid,
  toolchainFromArguments,
  usage,
};
