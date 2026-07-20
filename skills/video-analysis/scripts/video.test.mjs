import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runDoctor } from './lib/toolchain.js';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const videoScriptPath = path.join(scriptDirectory, 'video.mjs');
const repoRoot = path.resolve(scriptDirectory, '../../..');

const runCli = (args, env = {}) =>
  spawnSync(process.execPath, [videoScriptPath, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });

const parseJsonStdout = (result) => JSON.parse(result.stdout.trim());

test('video CLI prints usage', () => {
  const result = runCli(['help']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /motion-strip --input VIDEO/u);
  assert.match(result.stdout, /doctor/u);
});

test('doctor reports missing ffmpeg with invalid override paths', () => {
  const report = runDoctor({
    ffmpegPath: '/definitely/missing/ffmpeg',
    ffprobePath: '/definitely/missing/ffprobe',
  });

  assert.equal(report.ok, false);
  assert.deepEqual(report.missing, ['ffmpeg', 'ffprobe']);
  assert.match(report.installHint, /ffmpeg/u);
});

test('doctor CLI exits non-zero when tools are missing', () => {
  const result = runCli([
    'doctor',
    '--ffmpeg-path',
    '/definitely/missing/ffmpeg',
    '--ffprobe-path',
    '/definitely/missing/ffprobe',
  ]);
  assert.notEqual(result.status, 0, result.stderr);
  const report = parseJsonStdout(result);
  assert.equal(report.action, 'doctor');
  assert.equal(report.ok, false);
  assert.deepEqual(report.missing, ['ffmpeg', 'ffprobe']);
  assert.match(report.installHint, /ffmpeg/u);
});

test('frames rejects non-positive fps before invoking ffmpeg', () => {
  const result = runCli([
    'frames',
    '--input',
    '/path/to/video.mp4',
    '--output-dir',
    '/tmp/frames',
    '--fps',
    '0',
  ]);

  assert.notEqual(result.status, 0, result.stderr);
  assert.match(result.stderr, /--fps to be greater than 0/u);
});

test('frames rejects fps and interval together', () => {
  const result = runCli([
    'frames',
    '--input',
    '/path/to/video.mp4',
    '--output-dir',
    '/tmp/frames',
    '--fps',
    '10',
    '--interval',
    '0.5',
  ]);

  assert.notEqual(result.status, 0, result.stderr);
  assert.match(result.stderr, /--fps or --interval for frames, not both/u);
});

test('frames rejects non-integer max-frames', () => {
  const result = runCli([
    'frames',
    '--input',
    '/path/to/video.mp4',
    '--output-dir',
    '/tmp/frames',
    '--max-frames',
    '2.5',
  ]);

  assert.notEqual(result.status, 0, result.stderr);
  assert.match(result.stderr, /--max-frames to be a positive integer/u);
});

test('overview rejects non-positive width', () => {
  const result = runCli([
    'overview',
    '--input',
    '/path/to/video.mp4',
    '--output-dir',
    '/tmp/overview',
    '--width',
    '-1',
  ]);

  assert.notEqual(result.status, 0, result.stderr);
  assert.match(result.stderr, /--width to be greater than 0/u);
});

test('doctor succeeds when ffmpeg and ffprobe exist locally', () => {
  const result = runCli(['doctor']);
  const report = parseJsonStdout(result);
  if (!report.ok) {
    assert.fail(`Expected doctor to succeed locally: ${result.stderr}`);
  }

  assert.equal(result.status, 0, result.stderr);
  assert.match(report.ffmpeg.path, /ffmpeg/u);
  assert.match(report.ffprobe.path, /ffprobe/u);
});

test('probe, overview, frames, and motion-strip run against a generated sample video', async (t) => {
  const doctorResult = runCli(['doctor']);
  const doctorReport = parseJsonStdout(doctorResult);
  if (!doctorReport.ok) {
    t.skip('ffmpeg/ffprobe unavailable');
    return;
  }

  const workdir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-video-analysis-'));
  t.after(async () => {
    await fs.rm(workdir, { recursive: true, force: true });
  });

  const inputPath = path.join(workdir, 'sample.mp4');
  const generate = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=320x240:rate=10:duration=2',
      '-pix_fmt',
      'yuv420p',
      '-y',
      inputPath,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(generate.status, 0, generate.stderr);

  const probeResult = runCli(['probe', '--input', inputPath]);
  assert.equal(probeResult.status, 0, probeResult.stderr);
  const probe = parseJsonStdout(probeResult);
  assert.equal(probe.action, 'probe');
  assert.ok(probe.probe.durationSeconds > 0);

  const overviewDir = path.join(workdir, 'overview');
  const overviewResult = runCli([
    'overview',
    '--input',
    inputPath,
    '--output-dir',
    overviewDir,
    '--max-frames',
    '4',
  ]);
  assert.equal(overviewResult.status, 0, overviewResult.stderr);
  const overview = parseJsonStdout(overviewResult);
  assert.equal(overview.action, 'overview');
  assert.ok(overview.frames.length > 0);
  await fs.access(overview.contactSheetPath);

  const framesDir = path.join(workdir, 'frames');
  const framesResult = runCli([
    'frames',
    '--input',
    inputPath,
    '--output-dir',
    framesDir,
    '--at',
    '0.5',
    '--at',
    '1.0',
  ]);
  assert.equal(framesResult.status, 0, framesResult.stderr);
  const frames = parseJsonStdout(framesResult);
  assert.equal(frames.frames.length, 2);

  const stripDir = path.join(workdir, 'strip');
  const stripResult = runCli([
    'motion-strip',
    '--input',
    inputPath,
    '--output-dir',
    stripDir,
    '--from',
    '0',
    '--to',
    '1.5',
    '--grid',
    '2x2',
  ]);
  assert.equal(stripResult.status, 0, stripResult.stderr);
  const strip = parseJsonStdout(stripResult);
  assert.equal(strip.action, 'motion-strip');
  await fs.access(strip.imagePath);
});
