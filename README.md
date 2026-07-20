# plugin-video-analysis

Standalone Codex and Claude Code plugin for deterministic local video inspection. The host agent reads generated manifests and images; this plugin does not launch nested agent sessions.

## Prerequisites

- Node.js 18 or newer
- System `ffmpeg` and `ffprobe` on `PATH`

Check tooling before use:

```sh
node skills/video-analysis/scripts/video.mjs doctor
```

If doctor reports missing tools:

- macOS: `brew install ffmpeg`
- Debian/Ubuntu: `sudo apt install ffmpeg`
- Windows: install from [ffmpeg.org](https://ffmpeg.org/download.html) and add the binaries to `PATH`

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

Point Claude Code at the repo-local marketplace:

```sh
claude plugin marketplace add .claude-plugin
claude plugin install plugin-video-analysis@plugin-video-analysis
```

Claude Code must be installed locally for those commands.

## CLI usage

Run from the repository root:

```sh
CLI="node skills/video-analysis/scripts/video.mjs"

"$CLI" doctor
"$CLI" probe --input /path/to/video.mp4
"$CLI" overview --input /path/to/video.mp4 --output-dir /tmp/video-overview
"$CLI" frames --input /path/to/video.mp4 --output-dir /tmp/video-frames --at 1.5 --at 2.0
"$CLI" motion-strip --input /path/to/video.mp4 --output-dir /tmp/video-strip --from 1.0 --to 2.0 --grid 5x3
```

Commands:

| Command | Purpose |
| --- | --- |
| `doctor` | Verify `ffmpeg` / `ffprobe` availability |
| `probe` | Read duration, resolution, streams |
| `overview` | Sparse contact sheet plus motion strips at detected peaks |
| `frames` | Extract frames by timestamp or motion-aware sampling |
| `motion-strip` | Build a tiled JPEG strip for a focused range |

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
