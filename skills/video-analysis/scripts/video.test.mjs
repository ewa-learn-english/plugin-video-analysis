import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { planUniformSampleTimes } from './lib/sampling.js';
import { clampSampleTime, parseProbe } from './lib/service.js';
import { normalizeVideoTimeRange, parseVideoTime } from './lib/time.js';
import { runDoctor } from './lib/toolchain.js';
import { parseArguments, parseGrid } from './video.mjs';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const videoScriptPath = path.join(scriptDirectory, 'video.mjs');
const repoRoot = path.resolve(scriptDirectory, '../../..');

const runCli = (args, env = {}, scriptPath = videoScriptPath) =>
  spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });

const parseJsonStdout = (result) => JSON.parse(result.stdout.trim());

const requireFfmpeg = (t) => {
  const doctorResult = runCli(['doctor']);
  const doctorReport = parseJsonStdout(doctorResult);
  if (!doctorReport.ok) {
    t.skip('ffmpeg/ffprobe unavailable');
    return undefined;
  }

  return doctorReport;
};

const createTempWorkdir = async (t) => {
  const workdir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-video-analysis-'));
  t.after(async () => {
    await fs.rm(workdir, { recursive: true, force: true });
  });
  return workdir;
};

const generateSampleVideo = ({ duration = 2, extraArgs = [], outputPath, rate = 10 }) => {
  const result = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `testsrc=size=320x240:rate=${rate}:duration=${duration}`,
      ...extraArgs,
      '-pix_fmt',
      'yuv420p',
      '-y',
      outputPath,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
};

test('video CLI prints usage for help, --help, and -h', () => {
  for (const args of [['help'], ['--help'], ['-h'], ['frames', '--help'], ['frames', '-h']]) {
    const result = runCli(args);
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stdout, /motion-strip --input VIDEO/u);
    assert.match(result.stdout, /doctor/u);
  }
});

test('video CLI executes when invoked through a symlink', async (t) => {
  const workdir = await createTempWorkdir(t);
  const symlinkPath = path.join(workdir, 'video-cli-link.mjs');
  await fs.symlink(videoScriptPath, symlinkPath);

  const result = runCli(['--help'], {}, symlinkPath);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /motion-strip --input VIDEO/u);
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

test('parseArguments preserves repeated --at=VALUE options', () => {
  const equalsOnly = parseArguments(['frames', '--at=0.5', '--at=1.0', '--at=1.5']);
  assert.deepEqual(equalsOnly.options.at, ['0.5', '1.0', '1.5']);

  const mixed = parseArguments(['frames', '--at', '0.25', '--at=0.75', '--at', '1.25']);
  assert.deepEqual(mixed.options.at, ['0.25', '0.75', '1.25']);
});

test('parseVideoTime rejects malformed segments and accepts valid timestamps', () => {
  assert.equal(parseVideoTime(0), 0);
  assert.equal(parseVideoTime('.5'), 0.5);
  assert.equal(parseVideoTime('1.5'), 1.5);
  assert.equal(parseVideoTime('01:30'), 90);
  assert.equal(parseVideoTime('00:00:29.800'), 29.8);
  assert.equal(parseVideoTime('00:00:02.500000000'), 2.5);

  for (const invalid of ['', '   ', '.', '1.', '::', '1:', ':1', '1::2', '0x10', '1e2', '-1', '1.5:00', '1:2:3:4']) {
    assert.throws(() => parseVideoTime(invalid), /Invalid/u, `Expected "${invalid}" to throw`);
  }
});

test('parseGrid requires exactly two positive integers', () => {
  assert.deepEqual(parseGrid('5x3'), { columns: 5, rows: 3 });
  for (const invalid of ['', '2x2x99', '0x3', '5x0', '5x', 'x3', '2.5x3', '-2x3']) {
    assert.throws(() => parseGrid(invalid), /COLUMNSxROWS/u, `Expected "${invalid}" to throw`);
  }

  for (const gridArgs of [['--grid', '2x2x99'], ['--grid='], ['--grid']]) {
    const cliResult = runCli([
      'motion-strip',
      '--input',
      '/path/to/video.mp4',
      '--output-dir',
      '/tmp/strip',
      '--from',
      '0',
      '--to',
      '1',
      ...gridArgs,
    ]);
    assert.notEqual(cliResult.status, 0, cliResult.stderr);
    assert.match(cliResult.stderr, /COLUMNSxROWS/u);
  }
});

test('CLI rejects URL schemes in --input before invoking ffmpeg', () => {
  for (const uri of [
    'http://example.com/video.mp4',
    'https://example.com/video.mp4',
    'file:///tmp/video.mp4',
    'rtsp://example.com/live',
    'x://example.com/video.mp4',
    'pipe:0',
  ]) {
    const result = runCli(['probe', '--input', uri]);
    assert.notEqual(result.status, 0, `${uri}: ${result.stderr}`);
    assert.match(result.stderr, /local file path/u);
  }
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

test('parseProbe falls back from avg_frame_rate 0/0 to r_frame_rate and resolves duration fallbacks', () => {
  const withZeroAvgRate = parseProbe({
    inputPath: '/tmp/sample.webm',
    json: {
      format: { format_name: 'matroska,webm' },
      streams: [
        {
          avg_frame_rate: '0/0',
          codec_name: 'vp9',
          codec_type: 'video',
          height: 720,
          index: 0,
          r_frame_rate: '30/1',
          width: 1280,
        },
      ],
    },
  });
  assert.equal(withZeroAvgRate.fps, 30);
  assert.equal(withZeroAvgRate.durationSeconds, undefined);
  assert.equal(clampSampleTime(1.5, withZeroAvgRate.durationSeconds, withZeroAvgRate.fps), 1.5);

  const withStreamDuration = parseProbe({
    inputPath: '/tmp/stream-dur.mkv',
    json: {
      format: {},
      streams: [{ codec_type: 'video', duration: '4.25' }],
    },
  });
  assert.equal(withStreamDuration.durationSeconds, 4.25);

  const withDurationTag = parseProbe({
    inputPath: '/tmp/tag-dur.mkv',
    json: {
      format: {},
      streams: [
        {
          avg_frame_rate: '0/1',
          codec_type: 'video',
          r_frame_rate: '24/1',
          tags: { DURATION: '00:00:02.500000000' },
        },
      ],
    },
  });
  assert.equal(withDurationTag.fps, 24);
  assert.equal(withDurationTag.durationSeconds, 2.5);

  const audioWithCoverArt = parseProbe({
    inputPath: '/tmp/song.m4a',
    json: {
      format: { duration: '2.0' },
      streams: [
        { codec_type: 'audio', index: 0 },
        {
          codec_name: 'mjpeg',
          codec_type: 'video',
          disposition: { attached_pic: 1 },
          height: 300,
          index: 1,
          width: 300,
        },
      ],
    },
  });
  assert.equal(audioWithCoverArt.width, undefined);
  assert.equal(audioWithCoverArt.streams[1].attachedPic, true);
});

test('normalizeVideoTimeRange clamps to known duration and requires --to when duration is unknown', () => {
  assert.deepEqual(
    normalizeVideoTimeRange({ durationSeconds: 2, from: '0', to: '10' }),
    { fromSeconds: 0, toSeconds: 2 },
  );
  assert.throws(
    () => normalizeVideoTimeRange({ durationSeconds: 2, from: '3', to: '10' }),
    /before video duration/u,
  );
  assert.deepEqual(
    normalizeVideoTimeRange({ durationSeconds: undefined, from: '0', to: '1.5' }),
    { fromSeconds: 0, toSeconds: 1.5 },
  );
  assert.throws(
    () => normalizeVideoTimeRange({ durationSeconds: undefined }),
    /pass --to explicitly/u,
  );
});

test('planUniformSampleTimes covers full [from, to] for motion-strip while preserving frames cadence', () => {
  const stripDefault = planUniformSampleTimes({
    coverRange: true,
    fromSeconds: 0,
    maxFrames: 15,
    toSeconds: 10,
  });
  assert.equal(stripDefault.length, 15);
  assert.equal(stripDefault[0], 0);
  assert.equal(stripDefault[stripDefault.length - 1], 10);

  const stripCappedFps = planUniformSampleTimes({
    coverRange: true,
    fps: 30,
    fromSeconds: 29.8,
    maxFrames: 15,
    toSeconds: 30.5,
  });
  assert.equal(stripCappedFps.length, 15);
  assert.equal(stripCappedFps[0], 29.8);
  assert.equal(stripCappedFps[stripCappedFps.length - 1], 30.5);

  const exactFps = planUniformSampleTimes({
    coverRange: true,
    fps: 5,
    fromSeconds: 0,
    maxFrames: 15,
    toSeconds: 1,
  });
  assert.equal(exactFps.length, 6);
  assert.equal(exactFps[0], 0);
  assert.equal(exactFps[exactFps.length - 1], 1);

  const framesIntervalCap = planUniformSampleTimes({
    fromSeconds: 0,
    intervalSeconds: 1,
    maxFrames: 3,
    toSeconds: 10,
  });
  assert.deepEqual(framesIntervalCap, [0, 1, 2]);
});

test('doctor succeeds when ffmpeg and ffprobe exist locally', (t) => {
  const report = requireFfmpeg(t);
  if (report === undefined) {
    return;
  }

  assert.match(report.ffmpeg.path, /ffmpeg/u);
  assert.match(report.ffprobe.path, /ffprobe/u);
});

test('probe, overview, frames, and motion-strip run against a generated sample video', async (t) => {
  if (requireFfmpeg(t) === undefined) {
    return;
  }

  const workdir = await createTempWorkdir(t);
  const inputPath = path.join(workdir, 'sample.mp4');
  generateSampleVideo({ duration: 2, outputPath: inputPath, rate: 10 });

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
    '--at=0.5',
    '--at=1.0',
  ]);
  assert.equal(framesResult.status, 0, framesResult.stderr);
  const frames = parseJsonStdout(framesResult);
  assert.equal(frames.frames.length, 2);
  assert.equal(frames.frames[0].timecode, '00:00:00.500');
  assert.equal(frames.frames[1].timecode, '00:00:01.000');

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
  assert.equal(strip.frames.length, 4);
  assert.equal(strip.frames[0].timeSeconds, 0);
  assert.equal(strip.frames[strip.frames.length - 1].timeSeconds, 1.5);
  await fs.access(strip.imagePath);
});

test('overview succeeds on 1-fps, 1-frame, and VFR trailing-tail videos without ENOENT', async (t) => {
  if (requireFfmpeg(t) === undefined) {
    return;
  }

  const workdir = await createTempWorkdir(t);

  const oneFpsPath = path.join(workdir, '1fps.mp4');
  generateSampleVideo({ duration: 5, outputPath: oneFpsPath, rate: 1 });
  const oneFpsResult = runCli([
    'overview',
    '--input',
    oneFpsPath,
    '--output-dir',
    path.join(workdir, 'overview-1fps'),
    '--max-frames',
    '6',
  ]);
  assert.equal(oneFpsResult.status, 0, oneFpsResult.stderr);
  const oneFpsOverview = parseJsonStdout(oneFpsResult);
  assert.ok(oneFpsOverview.frames.length >= 4);
  await fs.access(oneFpsOverview.contactSheetPath);
  for (const frame of oneFpsOverview.frames) {
    await fs.access(frame.path);
  }

  const oneFramePath = path.join(workdir, '1frame.mp4');
  generateSampleVideo({
    duration: 1,
    extraArgs: ['-frames:v', '1'],
    outputPath: oneFramePath,
    rate: 1,
  });
  const oneFrameResult = runCli([
    'overview',
    '--input',
    oneFramePath,
    '--output-dir',
    path.join(workdir, 'overview-1frame'),
    '--max-frames',
    '4',
  ]);
  assert.equal(oneFrameResult.status, 0, oneFrameResult.stderr);
  const oneFrameOverview = parseJsonStdout(oneFrameResult);
  assert.ok(oneFrameOverview.frames.length >= 1);
  await fs.access(oneFrameOverview.contactSheetPath);
  for (const frame of oneFrameOverview.frames) {
    await fs.access(frame.path);
  }

  const vfrTailPath = path.join(workdir, 'vfr-tail.mp4');
  const vfrGen = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=320x240:rate=1:duration=2',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=8000:cl=mono',
      '-t',
      '6',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-y',
      vfrTailPath,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(vfrGen.status, 0, vfrGen.stderr);

  const vfrResult = runCli([
    'overview',
    '--input',
    vfrTailPath,
    '--output-dir',
    path.join(workdir, 'overview-vfr'),
    '--max-frames',
    '5',
  ]);
  assert.equal(vfrResult.status, 0, vfrResult.stderr);
  const vfrOverview = parseJsonStdout(vfrResult);
  assert.ok(vfrOverview.frames.length >= 2);
  await fs.access(vfrOverview.contactSheetPath);
  for (const frame of vfrOverview.frames) {
    await fs.access(frame.path);
  }
});

test('motion-strip covers full requested range with and without --fps', async (t) => {
  if (requireFfmpeg(t) === undefined) {
    return;
  }

  const workdir = await createTempWorkdir(t);
  const inputPath = path.join(workdir, '5s.mp4');
  generateSampleVideo({ duration: 5, outputPath: inputPath, rate: 10 });

  const defaultStripResult = runCli([
    'motion-strip',
    '--input',
    inputPath,
    '--output-dir',
    path.join(workdir, 'strip-default'),
    '--from',
    '0',
    '--to',
    '5',
    '--grid',
    '5x3',
  ]);
  assert.equal(defaultStripResult.status, 0, defaultStripResult.stderr);
  const defaultStrip = parseJsonStdout(defaultStripResult);
  assert.equal(defaultStrip.frames.length, 15);
  assert.equal(defaultStrip.frames[0].timeSeconds, 0);
  assert.ok(defaultStrip.frames[defaultStrip.frames.length - 1].timeSeconds >= 4.5);
  await fs.access(defaultStrip.imagePath);

  const cappedFpsResult = runCli([
    'motion-strip',
    '--input',
    inputPath,
    '--output-dir',
    path.join(workdir, 'strip-capped-fps'),
    '--from',
    '0.5',
    '--to',
    '2.5',
    '--fps',
    '30',
    '--grid',
    '5x3',
  ]);
  assert.equal(cappedFpsResult.status, 0, cappedFpsResult.stderr);
  const cappedFpsStrip = parseJsonStdout(cappedFpsResult);
  assert.equal(cappedFpsStrip.frames.length, 15);
  assert.equal(cappedFpsStrip.frames[0].timeSeconds, 0.5);
  assert.equal(cappedFpsStrip.frames[cappedFpsStrip.frames.length - 1].timeSeconds, 2.5);
  await fs.access(cappedFpsStrip.imagePath);
});

test('durationless WebM supports probe and explicit frames --at without collapsing to 0', async (t) => {
  if (requireFfmpeg(t) === undefined) {
    return;
  }

  const workdir = await createTempWorkdir(t);
  const webmPath = path.join(workdir, 'nodur.webm');
  const gen = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=320x240:rate=5:duration=2',
      '-c:v',
      'libvpx',
      '-f',
      'webm',
      'pipe:1',
    ],
    { maxBuffer: 10 * 1024 * 1024 },
  );
  if (gen.status !== 0) {
    t.skip('libvpx encoder unavailable in local ffmpeg');
    return;
  }

  await fs.writeFile(webmPath, gen.stdout);

  const probeResult = runCli(['probe', '--input', webmPath]);
  assert.equal(probeResult.status, 0, probeResult.stderr);
  const probe = parseJsonStdout(probeResult);
  assert.equal(probe.probe.durationSeconds, undefined);

  const framesResult = runCli([
    'frames',
    '--input',
    webmPath,
    '--output-dir',
    path.join(workdir, 'webm-frames'),
    '--at=0.4',
    '--at=1.2',
  ]);
  assert.equal(framesResult.status, 0, framesResult.stderr);
  const frames = parseJsonStdout(framesResult);
  assert.equal(frames.frames.length, 2);
  assert.equal(frames.frames[0].timecode, '00:00:00.400');
  assert.equal(frames.frames[1].timecode, '00:00:01.200');
  for (const frame of frames.frames) {
    await fs.access(frame.path);
  }
});

test('filenames match manifest timecodes and deduplicate clamped timestamps when --to > duration', async (t) => {
  if (requireFfmpeg(t) === undefined) {
    return;
  }

  const workdir = await createTempWorkdir(t);
  const inputPath = path.join(workdir, 'short.mp4');
  generateSampleVideo({ duration: 2, outputPath: inputPath, rate: 10 });

  const rangeResult = runCli([
    'frames',
    '--input',
    inputPath,
    '--output-dir',
    path.join(workdir, 'frames-over-duration'),
    '--from',
    '0',
    '--to',
    '10',
    '--fps',
    '2',
  ]);
  assert.equal(rangeResult.status, 0, rangeResult.stderr);
  const rangeManifest = parseJsonStdout(rangeResult);
  assert.ok(rangeManifest.range.toSeconds <= 2.05);

  const seenTimecodes = new Set();
  for (const frame of rangeManifest.frames) {
    assert.ok(!seenTimecodes.has(frame.timecode), `Duplicate timecode ${frame.timecode}`);
    seenTimecodes.add(frame.timecode);
    const expectedToken = frame.timecode.replaceAll(':', '-').replaceAll('.', '-');
    assert.ok(
      path.basename(frame.path).endsWith(`-${expectedToken}.jpg`),
      `Filename ${path.basename(frame.path)} did not match timecode ${frame.timecode}`,
    );
    await fs.access(frame.path);
  }

  const clampedAtResult = runCli([
    'frames',
    '--input',
    inputPath,
    '--output-dir',
    path.join(workdir, 'frames-clamped-at'),
    '--at',
    '1.9',
    '--at',
    '5.0',
    '--at',
    '10.0',
  ]);
  assert.equal(clampedAtResult.status, 0, clampedAtResult.stderr);
  const clampedAtManifest = parseJsonStdout(clampedAtResult);
  assert.equal(clampedAtManifest.frames.length, 1);
  assert.equal(clampedAtManifest.frames[0].timecode, '00:00:01.900');
  assert.ok(path.basename(clampedAtManifest.frames[0].path).endsWith('-00-00-01-900.jpg'));
});

test('overview and motion-strip handle % characters in --output-dir and clean up temp dirs', async (t) => {
  if (requireFfmpeg(t) === undefined) {
    return;
  }

  const workdir = await createTempWorkdir(t);
  const inputPath = path.join(workdir, 'sample.mp4');
  generateSampleVideo({ duration: 2, outputPath: inputPath, rate: 10 });

  const percentDir = path.join(workdir, 'out%100%d');
  const stripResult = runCli([
    'motion-strip',
    '--input',
    inputPath,
    '--output-dir',
    percentDir,
    '--from',
    '0',
    '--to',
    '1.5',
    '--grid',
    '2x2',
  ]);
  assert.equal(stripResult.status, 0, stripResult.stderr);
  const strip = parseJsonStdout(stripResult);
  await fs.access(strip.imagePath);

  const overviewPercentDir = path.join(workdir, 'overview%100');
  const overviewResult = runCli([
    'overview',
    '--input',
    inputPath,
    '--output-dir',
    overviewPercentDir,
    '--max-frames',
    '3',
  ]);
  assert.equal(overviewResult.status, 0, overviewResult.stderr);
  const overview = parseJsonStdout(overviewResult);
  await fs.access(overview.contactSheetPath);

  const entries = await fs.readdir(percentDir);
  assert.equal(
    entries.some((entry) => entry.startsWith('.strip-tiles-')),
    false,
    'Temporary strip tile directory should be cleaned up',
  );
});

test('frames and overview return a clear error for audio-only files', async (t) => {
  if (requireFfmpeg(t) === undefined) {
    return;
  }

  const workdir = await createTempWorkdir(t);
  const audioPath = path.join(workdir, 'audio-only.wav');
  const gen = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=8000:cl=mono',
      '-t',
      '1',
      '-y',
      audioPath,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(gen.status, 0, gen.stderr);

  const probeResult = runCli(['probe', '--input', audioPath]);
  assert.equal(probeResult.status, 0, probeResult.stderr);
  const probe = parseJsonStdout(probeResult);
  assert.equal(probe.probe.width, undefined);

  const overviewResult = runCli([
    'overview',
    '--input',
    audioPath,
    '--output-dir',
    path.join(workdir, 'audio-overview'),
  ]);
  assert.notEqual(overviewResult.status, 0);
  assert.match(overviewResult.stderr, /does not contain a video stream/u);

  const framesResult = runCli([
    'frames',
    '--input',
    audioPath,
    '--output-dir',
    path.join(workdir, 'audio-frames'),
    '--at',
    '0.5',
  ]);
  assert.notEqual(framesResult.status, 0);
  assert.match(framesResult.stderr, /does not contain a video stream/u);

  const coverJpg = path.join(workdir, 'cover.jpg');
  const coverGen = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=64x64:d=0.1',
      '-frames:v',
      '1',
      '-y',
      coverJpg,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(coverGen.status, 0, coverGen.stderr);

  const m4aWithCover = path.join(workdir, 'audio-cover.m4a');
  const m4aGen = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      audioPath,
      '-i',
      coverJpg,
      '-map',
      '0:a:0',
      '-map',
      '1:v:0',
      '-c:a',
      'aac',
      '-c:v',
      'mjpeg',
      '-disposition:v:0',
      'attached_pic',
      '-y',
      m4aWithCover,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(m4aGen.status, 0, m4aGen.stderr);

  const coverOverviewResult = runCli([
    'overview',
    '--input',
    m4aWithCover,
    '--output-dir',
    path.join(workdir, 'cover-overview'),
  ]);
  assert.notEqual(coverOverviewResult.status, 0);
  assert.match(coverOverviewResult.stderr, /does not contain a video stream/u);
});

test('sparse-then-dense VFR videos preserve late dense frames and failed runs keep prior frames', async (t) => {
  if (requireFfmpeg(t) === undefined) {
    return;
  }

  const workdir = await createTempWorkdir(t);
  const colors = ['black', 'red', 'green', 'blue', 'yellow'];
  const durations = [2.8, 0.1, 0.1, 0.1, 0.1];
  const concatLines = [];
  for (let index = 0; index < colors.length; index += 1) {
    const imgPath = path.join(workdir, `frame-${index}.png`);
    const gen = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        `color=c=${colors[index]}:s=160x120:d=0.1`,
        '-frames:v',
        '1',
        '-y',
        imgPath,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(gen.status, 0, gen.stderr);
    concatLines.push(`file '${imgPath}'`, `duration ${durations[index]}`);
  }
  concatLines.push(`file '${path.join(workdir, 'frame-4.png')}'`);
  const listPath = path.join(workdir, 'vfr.txt');
  await fs.writeFile(listPath, `${concatLines.join('\n')}\n`);

  const vfrPath = path.join(workdir, 'sparse-dense-vfr.mp4');
  const vfrGen = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listPath,
      '-vsync',
      'vfr',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-y',
      vfrPath,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(vfrGen.status, 0, vfrGen.stderr);

  const stripResult = runCli([
    'motion-strip',
    '--input',
    vfrPath,
    '--output-dir',
    path.join(workdir, 'vfr-strip'),
    '--from',
    '2.9',
    '--to',
    '3.1',
    '--grid',
    '3x1',
  ]);
  assert.equal(stripResult.status, 0, stripResult.stderr);
  const strip = parseJsonStdout(stripResult);
  assert.equal(strip.frames.length, 3);
  assert.equal(strip.frames[0].timecode, '00:00:02.900');
  assert.equal(strip.frames[2].timecode, '00:00:03.100');
  const img0 = await fs.readFile(strip.frames[0].path);
  const img1 = await fs.readFile(strip.frames[1].path);
  const img2 = await fs.readFile(strip.frames[2].path);
  assert.equal(img0.equals(img1), false);
  assert.equal(img1.equals(img2), false);

  // Repeated scalar options keep the last supplied value.
  const repeatedCapResult = runCli([
    'frames',
    '--input',
    vfrPath,
    '--output-dir',
    path.join(workdir, 'repeated-cap'),
    '--from',
    '0',
    '--to',
    '3',
    '--interval',
    '1',
    '--max-frames=1',
    '--max-frames=2',
  ]);
  assert.equal(repeatedCapResult.status, 0, repeatedCapResult.stderr);
  const repeatedCap = parseJsonStdout(repeatedCapResult);
  assert.equal(repeatedCap.frames.length, 2);
  assert.deepEqual(
    repeatedCap.frames.map((frame) => frame.timeSeconds),
    [0, 1],
  );

  // Reusing an output dir with a failing extraction preserves existing frames.
  const reusedDir = path.join(workdir, 'reused-frames');
  const okRun = runCli(['frames', '--input', vfrPath, '--output-dir', reusedDir, '--at', '0']);
  assert.equal(okRun.status, 0, okRun.stderr);
  const existingFramePath = parseJsonStdout(okRun).frames[0].path;
  const originalBytes = await fs.readFile(existingFramePath);

  const failingFfmpeg = path.join(workdir, 'fail-ffmpeg.sh');
  await fs.writeFile(failingFfmpeg, '#!/bin/sh\nif [ "$1" = "-version" ]; then echo "ffmpeg version fake"; exit 0; fi\nexit 1\n');
  await fs.chmod(failingFfmpeg, 0o755);

  const failedRun = runCli([
    'frames',
    '--input',
    vfrPath,
    '--output-dir',
    reusedDir,
    '--at',
    '0',
    '--ffmpeg-path',
    failingFfmpeg,
  ]);
  assert.notEqual(failedRun.status, 0);
  const preservedBytes = await fs.readFile(existingFramePath);
  assert.equal(preservedBytes.equals(originalBytes), true);
});

test('motion-strip works when ffmpeg is discovered via a relative PATH entry', async (t) => {
  if (requireFfmpeg(t) === undefined) {
    return;
  }

  const whichFfmpeg = spawnSync('which', ['ffmpeg'], { encoding: 'utf8' });
  const whichFfprobe = spawnSync('which', ['ffprobe'], { encoding: 'utf8' });
  if (whichFfmpeg.status !== 0 || whichFfprobe.status !== 0) {
    t.skip('cannot resolve ffmpeg/ffprobe paths');
    return;
  }

  const workdir = await createTempWorkdir(t);
  const relBinDir = path.join(workdir, 'rel-bin');
  await fs.mkdir(relBinDir, { recursive: true });
  await fs.symlink(whichFfmpeg.stdout.trim(), path.join(relBinDir, 'ffmpeg'));
  await fs.symlink(whichFfprobe.stdout.trim(), path.join(relBinDir, 'ffprobe'));

  const inputPath = path.join(workdir, 'sample.mp4');
  generateSampleVideo({ duration: 2, outputPath: inputPath, rate: 10 });

  const result = spawnSync(
    process.execPath,
    [
      videoScriptPath,
      'motion-strip',
      '--input',
      inputPath,
      '--output-dir',
      path.join(workdir, 'strip-rel-path'),
      '--from',
      '0',
      '--to',
      '1.5',
      '--grid',
      '2x2',
    ],
    {
      cwd: workdir,
      encoding: 'utf8',
      env: { ...process.env, PATH: `rel-bin${path.delimiter}/usr/bin${path.delimiter}/bin` },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const strip = parseJsonStdout(result);
  await fs.access(strip.imagePath);
});
