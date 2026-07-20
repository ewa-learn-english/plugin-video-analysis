# plugin-video-analysis

Standalone Codex and Claude Code plugin for deterministic local video inspection. The host agent reads generated manifests and images; this plugin does not launch nested agent sessions.

## Prerequisites

- Node.js 18 or newer
- System `ffmpeg` and `ffprobe` on `PATH`

From the repository root, check tooling before use:

```sh
VIDEO_CLI="skills/video-analysis/scripts/video.mjs"
node "$VIDEO_CLI" doctor
```

If doctor reports missing tools:

- macOS: `brew install ffmpeg`
- Debian/Ubuntu: `sudo apt install ffmpeg`
- Windows: install from [ffmpeg.org](https://ffmpeg.org/download.html) and add the binaries to `PATH`

Doctor prints structured JSON and exits non-zero when `ffmpeg` or `ffprobe` is missing.

## Privacy

All analysis runs locally against files you provide. The CLI reads the input video path, writes artifacts only to the output directory you pass, and prints structured JSON to stdout. Nothing is uploaded by the plugin itself.

## Install in Codex

From this repository root:

```sh
codex plugin marketplace add .
codex plugin add plugin-video-analysis@plugin-video-analysis
```

Reinstall after local changes:

```sh
python3 /path/to/codex/skills/.system/plugin-creator/scripts/update_plugin_cachebuster.py .
codex plugin add plugin-video-analysis@plugin-video-analysis
```

## Install in Claude Code

From this repository root:

```sh
claude plugin marketplace add .
claude plugin install plugin-video-analysis@plugin-video-analysis
```

Claude Code must be installed locally for those commands.

## CLI usage

From the repository root:

```sh
VIDEO_CLI="skills/video-analysis/scripts/video.mjs"

node "$VIDEO_CLI" doctor
node "$VIDEO_CLI" probe --input /path/to/video.mp4
node "$VIDEO_CLI" overview --input /path/to/video.mp4 --output-dir /tmp/video-overview
node "$VIDEO_CLI" frames --input /path/to/video.mp4 --output-dir /tmp/video-frames --at 1.5 --at 2.0
node "$VIDEO_CLI" motion-strip --input /path/to/video.mp4 --output-dir /tmp/video-strip --from 1.0 --to 2.0 --grid 5x3
```

When the plugin is installed elsewhere, resolve `VIDEO_CLI` from the loaded skill directory as documented in `skills/video-analysis/SKILL.md`.

Commands:

| Command | Purpose |
| --- | --- |
| `doctor` | Verify `ffmpeg` / `ffprobe` availability |
| `probe` | Read duration, resolution, streams |
| `overview` | Uniform sample frames plus one contact sheet |
| `frames` | Extract frames by timestamp or uniform sampling |
| `motion-strip` | Build a uniform tiled JPEG strip for a focused range |

Time values accept seconds, `SS.mmm`, `MM:SS`, or `HH:MM:SS.mmm`.

## Tests

```sh
npm test
```

When ffmpeg is available locally, the test suite generates a tiny sample video and exercises the real CLI.

## Layout

- `.codex-plugin/plugin.json` — Codex manifest
- `.claude-plugin/plugin.json` — Claude manifest
- `.agents/plugins/marketplace.json` — Codex marketplace entry
- `.claude-plugin/marketplace.json` — Claude marketplace entry
- `skills/video-analysis/SKILL.md` — shared skill instructions
- `skills/video-analysis/scripts/video.mjs` — CLI entry point

## License

MIT
