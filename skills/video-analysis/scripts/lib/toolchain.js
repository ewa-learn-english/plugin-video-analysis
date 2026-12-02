import { spawnSync } from 'node:child_process';
import path from 'node:path';

const INSTALL_HINTS = {
  darwin: 'Install with Homebrew: brew install ffmpeg',
  linux: 'Install with your package manager, for example: sudo apt install ffmpeg',
  win32: 'Install from https://ffmpeg.org/download.html and add ffmpeg to PATH',
};

const normalizeExecutable = (commandOrPath) =>
  commandOrPath.includes('/') || commandOrPath.includes('\\')
    ? path.resolve(commandOrPath)
    : commandOrPath;

const probeExecutable = (commandOrPath) => {
  const normalized = normalizeExecutable(commandOrPath);
  const result = spawnSync(normalized, ['-version'], { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    return undefined;
  }

  return {
    path: normalized,
    version: result.stdout.split('\n')[0]?.trim(),
  };
};

export const resolveToolchain = (override = {}) => {
  const ffmpeg = probeExecutable(override.ffmpegPath ?? 'ffmpeg');
  if (ffmpeg === undefined) {
    throw new Error('ffmpeg was not found on PATH.');
  }

  const ffprobe = probeExecutable(override.ffprobePath ?? 'ffprobe');
  if (ffprobe === undefined) {
    throw new Error('ffprobe was not found on PATH.');
  }

  return { ffmpegPath: ffmpeg.path, ffprobePath: ffprobe.path };
};

export const runDoctor = (override = {}) => {
  const ffmpeg = probeExecutable(override.ffmpegPath ?? 'ffmpeg');
  const ffprobe = probeExecutable(override.ffprobePath ?? 'ffprobe');
  const missing = [];

  if (ffmpeg === undefined) {
    missing.push('ffmpeg');
  }

  if (ffprobe === undefined) {
    missing.push('ffprobe');
  }

  if (missing.length > 0) {
    return {
      action: 'doctor',
      installHint: INSTALL_HINTS[process.platform] ?? INSTALL_HINTS.linux,
      missing,
      ok: false,
    };
  }

  return {
    action: 'doctor',
    ffmpeg,
    ffprobe,
    ok: true,
  };
};
