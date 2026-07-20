import { accessSync, constants as fsConstants } from 'node:fs';
import { spawnSync } from 'node:child_process';

const INSTALL_HINTS = {
  darwin: 'Install with Homebrew: brew install ffmpeg',
  linux: 'Install with your package manager, for example: sudo apt install ffmpeg',
  win32: 'Install from https://ffmpeg.org/download.html and add ffmpeg to PATH',
};

const isExecutable = (executablePath) => {
  try {
    accessSync(executablePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const resolveOnPath = (command) => {
  const result = spawnSync('sh', ['-lc', `command -v ${command}`], { encoding: 'utf8' });
  const resolved = result.stdout.trim();
  return resolved.length > 0 ? resolved : undefined;
};

const readVersionLine = (executablePath) => {
  const result = spawnSync(executablePath, ['-version'], { encoding: 'utf8' });
  if (result.status !== 0) {
    return undefined;
  }

  return result.stdout.split('\n')[0]?.trim();
};

export const resolveToolchain = (override = {}) => {
  const ffmpegPath = override.ffmpegPath ?? resolveOnPath('ffmpeg');
  const ffprobePath = override.ffprobePath ?? resolveOnPath('ffprobe');

  if (ffmpegPath === undefined) {
    throw new Error('ffmpeg was not found on PATH.');
  }

  if (ffprobePath === undefined) {
    throw new Error('ffprobe was not found on PATH.');
  }

  if (!isExecutable(ffmpegPath)) {
    throw new Error(`ffmpeg is not executable: ${ffmpegPath}`);
  }

  if (!isExecutable(ffprobePath)) {
    throw new Error(`ffprobe is not executable: ${ffprobePath}`);
  }

  return { ffmpegPath, ffprobePath };
};

export const runDoctor = (override = {}) => {
  const ffmpegPath = override.ffmpegPath ?? resolveOnPath('ffmpeg');
  const ffprobePath = override.ffprobePath ?? resolveOnPath('ffprobe');
  const missing = [];

  if (ffmpegPath === undefined || !isExecutable(ffmpegPath)) {
    missing.push('ffmpeg');
  }

  if (ffprobePath === undefined || !isExecutable(ffprobePath)) {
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
    ffmpeg: {
      path: ffmpegPath,
      version: readVersionLine(ffmpegPath),
    },
    ffprobe: {
      path: ffprobePath,
      version: readVersionLine(ffprobePath),
    },
    ok: true,
  };
};
