# VidUp

https://dukyyman.github.io/VidUp/

**A professional, completely free, browser-based video editor.**
No accounts. No AI. No paid services, API keys or backends. Everything runs locally
in your browser as a static site.

VidUp is inspired by DaVinci Resolve + Premiere Pro + After Effects, rebuilt as a
zero-install web app. It edits real video and audio, renders real exports
(MP4/WebM/GIF/WAV/PNG sequences) from the project model — not screen recordings —
and persists everything to your browser's local storage.

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
```

Production build & preview:

```bash
npm run build      # type-checks (tsc --noEmit) then bundles to dist/
npm run preview    # serves dist/ at http://localhost:4173
npm test           # vitest unit/integration suite (72 tests)
npm run typecheck  # tsc --noEmit only
```

Requires a modern Chromium/Firefox/Safari with WebCodecs for export
(Chrome/Edge ≥ 94 recommended). Everything else works everywhere.

## Deploying (GitHub Pages)

This repo ships a ready-made workflow: `.github/workflows/pages.yml`.
On every push to `main` it type-checks, tests, builds and publishes `dist/`
to GitHub Pages. One-time setup:

1. Push the repo to GitHub.
2. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Push to `main` (or run the *Deploy to GitHub Pages* workflow manually).

The site is fully static and uses relative asset paths (`base: './'`), so it works
on project pages (`user.github.io/repo/`) and user/organization pages alike.
No server, no environment variables, no secrets.

## Architecture

```
src/
  App.tsx              application shell: title bar, workspace host, inspector dock,
                       status bar, global shortcuts, autosave
  main.tsx             entry (React 19, StrictMode)
  core/                framework-free logic — pure, unit-tested
    types.ts           unified project model (Project/Timeline/Clip/Track/Asset/…)
    store.ts           observable app store: project lifecycle, undo/redo, clipboard,
                       import pipeline, autosave
    timelineOps.ts     pure timeline ops (trim/split/ripple/snap/move/tracks)
    keyframes.ts       keyframe tracks + evaluation
    easing.ts          cubic-bezier easing (Newton–Raphson)
    effects.ts         effect definitions (metadata; pixels live in engine/)
    transitions.ts     transition definitions
    commands.ts        Ctrl+K command registry
    storage.ts         IndexedDB persistence (projects, media blobs, thumbs, peaks, LUTs)
    projectFile.ts     portable .vidup project files (JSON manifest + embedded media)
    audioAnalysis.ts   waveform peaks
    lut.ts             .cube LUT parsing + sampling
    gif.ts             dependency-free GIF89a encoder
    zip.ts             dependency-free ZIP writer (store-only, CRC32)
  engine/              media pipelines — run on canvas / Web Audio / WebCodecs
    compositor.ts      timeline → canvas renderer (tracks, blend modes, transitions,
                       masks, text, LUTs, effects)
    effectsFx.ts       pixel/canvas effect implementations
    fusion.ts          node-based compositor (topological evaluation, real pixels)
    audioEngine.ts     Web Audio: FX chains (EQ/compressor/reverb), LUFS/peak metering,
                       ducking, offline mixdown for export
    exporter.ts        WebCodecs encode + mediabunny mux → MP4/WebM; WAV/GIF/PNG seq
    playback.ts        play/pause/seek against the project clock
    previewSources.ts  decode frame providers (<video>, images, generated)
  media/probe.ts       metadata/duration/fps probing, image-sequence detection,
                       hashing, thumbnails
  components/          shared UI (Timeline, PreviewMonitor, Inspector, TitleBar,
                       CommandPalette, Modal/toast/context-menu hosts, HomeScreen)
  workspaces/          the 11 workspaces (see below)
tests/                 vitest suite (node + fake-indexeddb)
```

**Design rules**

- **Unified project model** — one `Project` object owns everything (media, timelines,
  fusion graphs, named versions). Immutable-ish updates funnel through
  `store.update()`, which deep-clones, pushes an undo snapshot (limit 120) and schedules
  an autosave. Undo/redo is snapshot-based and covers every mutation the UI can make.
- **No UI in the core** — `core/` never touches the DOM and is fully unit-tested.
- **Export is real** — `engine/exporter.ts` re-renders every frame from the project
  model (compositor + effects + transitions + text + audio graph) and encodes with
  `VideoEncoder`/`AudioEncoder`, muxed by [Mediabunny](https://github.com/Vanilagy/mediabunny).
  Nothing is captured from the preview; the preview is only a view of the same model.
- **Everything is local** — persistence is IndexedDB; project files (`.vidup`) are
  plain JSON with optional embedded base64 media (warns past 120 MB).

## What's in the box

| Workspace | Highlights |
| --- | --- |
| **Media** | import (file picker + drag-drop), smart bins, search/filter, favorites, color labels, duplicate detection via content hash, image sequences auto-converted to video, relink missing media, thumbnails & waveforms, storage usage |
| **Edit** | multi-track timeline, trim/split/ripple/slip, blade tool, magnetic snapping, markers, in/out range, linked audio/video, track lock/mute/solo/opacity/blend, context menus |
| **Color** | primary wheels (lift/gamma/gain), curves (RGB + per-channel), scopes (waveform/vectorscope/histogram), HSL qualifier keying, `.cube` LUT import/preview |
| **Fusion** | real node-based compositing — media/text/solid inputs, grade/blur/chroma-key/merge/transform/etc., topological evaluation, renders into the timeline like the compositor |
| **Audio** | channel strips with gain/pan/mute/solo, 4-band EQ, compressor, reverb, LUFS-integrated metering, true-peak/RMS readouts, volume automation lanes, sidechain ducking, offline mixdown |
| **Motion** | keyframes on nearly every property, cubic-bezier easing, graph editor, animated text/titles with per-character reveal styles, keyframe copy/paste |
| **Effects** | searchable library (usage: blur, keying, stylize, film grain, leaks…), favorites, drag-on Inspector editing, save/apply/delete presets, transitions library (dissolve/wipe/iris/glitch/…) |
| **Deliver** | MP4 (H.264/HEVC), WebM (VP9/AV1), GIF, WAV, PNG sequences — render queue with per-job frozen project snapshots, progress, cancel, auto-download, capability probing (`VideoEncoder.isConfigSupported`), presets (YouTube 1080p/4K, TikTok/Reels, Square, Twitter, 4K Master, WebM 1440p, AV1 small, Small 720p) |
| **Graphics** | thumbnail/frame studio: titles, shapes, gradients, brand-safe layouts, export stills |
| **Review** | timestamped comments on the playhead, resolve/unresolve, export report (Markdown/JSON), unresolved-only filter |
| **Project** | save/load, named versions, autosave, `.vidup` export/import, storage usage breakdown, pasted-media relinking |

Plus: dark professional UI with resizable panels, full keyboard shortcuts
(`Ctrl/Cmd+K` command palette, `Space` play, `S` split, `M` marker, `I`/`O` range,
`N` snap, arrows frame-step, `Ctrl+S/Z/Y`, …), toasts, context menus, and a status bar.

## Known limitations (honest list)

- **Browser constraints**: export requires WebCodecs (`VideoEncoder`/`AudioEncoder`).
  Without it, MP4/WebM export is disabled with an explanation; GIF/WAV/PNG export
  still work. HEVC/AV1 encoding availability depends on the browser and OS; the
  Deliver workspace probes `isConfigSupported` and shows exactly what's available.
- **4K export is heavy**: rendering is CPU/canvas-bound frame-by-frame. A 4K timeline
  exports slower than realtime on weak machines; use preview/proxy resolutions or
  shorter ranges. Memory is bounded by the frame pipeline, not the timeline length.
- **Image-sequence import conversion** (numbered frames → single video) uses
  `canvas.captureStream()` + `MediaRecorder`; if unavailable, frames import as
  individual images instead (with a toast saying so).
- **Audio metering is an approximation**: LUFS integration is computed with a
  K-weighting-ish approximation in the analysis path, not a certified BS.1770
  implementation. Peak/RMS readouts are accurate for the decoded sample data.
- **Ducking uses an RMS proxy** for the sidechain envelope (not a full multi-band
  detector) — effective for dialogue-vs-music, not surgical for bass-heavy material.
- **Named/appointed collaboration**: comments are local-only (no sync server).
  Review reports export to Markdown/JSON for hand-off.
- **Reverse playback** of video clips is emulated (frame-accurate seeks), not
  temporally reversed encoding.
- **Project files share media by content hash** only for duplicate detection at import
  time; duplicating a project reuses the same underlying media blobs by id.
- **No offline transcoding of exotic codecs** (ProRes, DNxHD, HEVC-in-MKV, etc.).
  Files the browser can't decode are reported as undecodable at import — never
  silently discarded or faked.
- **`.vidup` embedded media** is base64 — convenient but ~33% larger; the exporter
  warns past 120 MB and recommends manifest-only files + relinking.
- **Fusion cycles** in node graphs are broken by ignoring back-edges (with a console
  warning), not by fixed-point iteration.

### Not implemented (by design, not faked)

- No AI features of any kind, no cloud sync, no accounts, no telemetry.
- No timeline multicam editing, no audio recording from a microphone into the timeline.
- No nested timelines / timeline compound clips yet (single-level timelines).
- No GPU shader effects — all effects are Canvas 2D / CPU (including LUT sampling).

## Tech stack

React 19 · TypeScript 7 (strict) · Vite 8 · Mediabunny (BSD/MPL-2.0) · WebCodecs ·
Web Audio API (+ `OfflineAudioContext`) · Canvas 2D · IndexedDB · zero runtime CSS
frameworks (hand-rolled design system in `src/styles/global.css`) · Vitest +
fake-indexeddb for tests.

## Contributing

`npm run typecheck && npm test && npm run build` must all pass. Keep `core/` pure
(no DOM) — the test suite depends on it. If you add a control, it must work end to end;
if it can't, don't add it. Document limitations here instead of faking functionality.

## License

MIT — see [LICENSE](LICENSE).
