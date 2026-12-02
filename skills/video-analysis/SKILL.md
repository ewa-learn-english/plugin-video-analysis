---
name: video-analysis
description: Inspect local video files with ffmpeg-backed probe, overview contact sheets, uniformly sampled frames, and tiled motion strips. Use when visual evidence lives in a video attachment or local file and you need duration, resolution, timing, or scene structure. Visual stream only; audio is not analyzed.
---

# Video Analysis

Use this skill when the answer depends on what happens visually in a local video. The host agent reads generated manifests and images; the plugin only performs deterministic extraction.

## Resolve the CLI path

Installed skills do not run from the plugin repository. Resolve the helper relative to this skill directory:

```sh
SKILL_DIR="<absolute path to the directory containing this SKILL.md>"
VIDEO_CLI="$SKILL_DIR/scripts/video.mjs"
```

When the skill is loaded, derive `SKILL_DIR` from the loaded `SKILL.md` location. Do not assume the user's current working directory is the plugin root.

Run the doctor command before the first real analysis in a session:

```sh
node "$VIDEO_CLI" doctor
```

System `ffmpeg` and `ffprobe` must be on `PATH`. If doctor reports missing tools, install ffmpeg for the host OS and rerun doctor.

## Workflow

1. Start with `probe` or `overview` to learn duration, resolution, and representative frames.
2. Use `overview` for long or unfamiliar videos; inspect the contact sheet.
3. Use `frames --at TIME` for explicit timestamps, or `frames --from TIME --to TIME --fps N` for uniform sampling.
4. Use `motion-strip` for a compact tiled sequence inside a narrow range.
5. Answer from the JSON manifest paths and only open the images you need.

## Helper

```sh
node "$VIDEO_CLI" doctor
node "$VIDEO_CLI" probe --input /path/to/video.mp4
node "$VIDEO_CLI" overview --input /path/to/video.mp4 --output-dir /path/to/output/overview
node "$VIDEO_CLI" frames --input /path/to/video.mp4 --output-dir /path/to/output/frames --from 00:00:00 --to 00:00:02 --fps 10 --max-frames 20
node "$VIDEO_CLI" frames --input /path/to/video.mp4 --output-dir /path/to/output/frames --at 00:00:29.800 --at 00:00:30.500
node "$VIDEO_CLI" motion-strip --input /path/to/video.mp4 --output-dir /path/to/output/strip --from 00:00:29.800 --to 00:00:30.500 --grid 5x3
```

Without `--fps`, `motion-strip` distributes up to `COLUMNS * ROWS` frames evenly across the full `[--from, --to]` range; if an explicit `--fps` would exceed the grid capacity, `motion-strip` uniformly spans the full range within that grid. Time inputs accept seconds, `SS.mmm`, `MM:SS`, or `HH:MM:SS.mmm`. Manifests use canonical `HH:MM:SS.mmm`.

## Rules

- Analyze local files only. Do not point the helper at remote URLs.
- Pass explicit `--input` and `--output-dir` paths. The helper does not use hidden global state.
- Prefer overview first, then narrow ranges with frames or motion strips.
- Upload extracted images only when the user explicitly asks to see them.
