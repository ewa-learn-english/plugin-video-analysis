---
name: video-analysis
description: Inspect local video files with ffmpeg-backed probe, overview contact sheets, sampled frames, and motion strips. Use when visual evidence lives in a video attachment or local file and you need duration, resolution, timing, UI motion, or scene structure. Visual stream only; audio is not analyzed.
---

# Video Analysis

Use this skill when the answer depends on what happens visually in a local video: UI behavior, animations, timing, gestures, regressions, or general scene structure. The host agent reads generated manifests and images; the plugin only performs deterministic extraction.

## Prerequisites

Run the doctor command before the first real analysis in a session:

```sh
node skills/video-analysis/scripts/video.mjs doctor
```

System `ffmpeg` and `ffprobe` must be on `PATH`. If doctor reports missing tools, install ffmpeg for the host OS and rerun doctor.

## Workflow

1. Start with `probe` or `overview` to learn duration, resolution, sparse frames, motion peaks, and useful follow-up ranges.
2. Use `overview` for long or unfamiliar videos; inspect the contact sheet and any motion strips.
3. Use `frames --at TIME` for explicit timestamps, or `frames --from TIME --to TIME --fps N` for sampled motion-aware frames.
4. Use `motion-strip` when a compact grid of frames helps explain timing inside a narrow range.
5. Answer from the JSON manifest paths and only open the images you need. Do not load every extracted frame into context.

## Helper

Run from the plugin repository root (or any workspace that has this plugin installed):

```sh
CLI="node skills/video-analysis/scripts/video.mjs"

"$CLI" doctor
"$CLI" probe --input /path/to/video.mp4
"$CLI" overview --input /path/to/video.mp4 --output-dir /path/to/output/overview
"$CLI" frames --input /path/to/video.mp4 --output-dir /path/to/output/frames --from 00:00:00 --to 00:00:02 --fps 10 --max-frames 20
"$CLI" frames --input /path/to/video.mp4 --output-dir /path/to/output/frames --at 00:00:29.800 --at 00:00:30.500
"$CLI" motion-strip --input /path/to/video.mp4 --output-dir /path/to/output/strip --from 00:00:29.800 --to 00:00:30.500 --fps 30 --grid 5x3
```

Time inputs accept seconds, `SS.mmm`, `MM:SS`, or `HH:MM:SS.mmm`. Manifests and labels use canonical `HH:MM:SS.mmm`.

## Rules

- Analyze local files only. Do not point the helper at remote URLs.
- Pass explicit `--input` and `--output-dir` paths. The helper does not use hidden global state.
- Prefer overview first, then narrow ranges with frames or motion strips.
- Upload extracted images only when the user explicitly asks to see them.
