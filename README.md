# AE Mobile Compositor (Milestone 3 — Full Prototype + Native Android Scaffold)

Mobile-first After Effects-style Full Compositor built with **WebGL2**, **TypeScript**, **Web Audio + FFmpeg**, and a **C++20 / Kotlin Android packaging layer** — runs cleanly on Node v26+ with zero external npm dependencies required.

## Implemented Features

- **Core Compositor Engine**: Parent-child `mat3` DAG transforms (`src/engine/dag.ts`), `linear`/`easeInOut`/`spring`/`hold` keyframes (`src/engine/keyframes.ts`), and deterministic seeded `wiggle()`/`wave()`/`pulse()` expression VM (`src/engine/expressions.ts`).
- **WebGL2 Ping-Pong GPU Pipeline**: Analytical SDF masks, blend modes, Color Grade shader, Chromatic Aberration, radial Bloom, Vignette, and Film Grain (`src/shaders/compositorShaders.ts`, `src/renderer/webglCompositor.ts`).
- **Video & Image Layer Import**: Drag-and-drop or file picker import for MP4/WebM/PNG/JPG (`src/ui/mediaManager.ts`) with real-time playback sync and frame-accurate `seekVideosForExport()`.
- **Interactive Node-Graph Editor**: Draggable nodes, cycle-guarded port wiring, topological FBO execution, and per-node parameter inspector (`src/engine/effectGraph.ts`, `src/ui/nodeGraphView.ts`).
- **Multi-Track Audio Mixing & FFmpeg Muxing**: Live Web Audio API playback with timeline waveform visualization, gain, stereo pan, fade in/out, trim, 1-click 120 BPM synth beat generator, and server-side multi-track `amix` AAC + H.264 MP4 export (`src/engine/audioMixer.ts`, `src/ui/audioEngine.ts`, `src/export/ffmpegExporter.ts`).
- **Native Android & Web Bundle Packaging**:
  - `scripts/build-web.ts` builds `dist/` and syncs assets to `mobile/android/app/src/main/assets/public/`.
  - `mobile/android/` hosts the Kotlin `WebViewAssetLoader` + `CompositorBridge` JNI bridge, `C++20` NDK core (`compositor_engine.cpp`), and **hardware-accelerated `MediaCodec` + `EGL14` + `MediaMuxer` native MP4 export** (`NativeMp4Exporter.kt`, `EglSurfaceFeeder.kt`) saving H.264 + AAC MP4 videos directly into Android `Movies/AEMobileCompositor`.

## Commands

```bash
# Run full unit, audio+video MP4 ffprobe, web-bundle & C++20 clang++ checks
pnpm test

# Build static dist/ bundle and sync Android WebView assets
pnpm build:web

# Start local WebGL2 + FFmpeg studio on http://127.0.0.1:4173
pnpm dev
```

## Building the Android APK

`openjdk-17` can run locally on Termux (`java -version`), while full Android SDK 35 + NDK compilation is automated via [android-apk.yml](.github/workflows/android-apk.yml):
1. Run `pnpm build:web` to refresh `mobile/android/app/src/main/assets/public/`.
2. Push to GitHub (or trigger **Build Android APK** workflow manually) to build and download `app-debug.apk`, or open `mobile/android` in Android Studio.
