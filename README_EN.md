# Czkawka Smart Organizer v4.0.0

English | [中文](README.md)

A Windows desktop media & duplicate-file smart organizer powered by **Tauri v2 (native Rust backend) + React / TypeScript + self-contained on-demand GPU inference sidecar**.

> The legacy pure-Python Tkinter version is archived on the [`v1-legacy`](../../tree/v1-legacy) branch. This project is an independent third-party wrapper around `czkawka_cli` and is not affiliated with the official Czkawka project.

## Highlights (v4.0.0)

- **Native Rust Backend (Tauri v2)**: SQLite semantic index with dual FTS5 search, multi-facet filtering & pagination, safe batch quarantine & rename, frame extraction & thumbnails.
- **Zero Python Cold-Start for High-Frequency Tasks**: Non-OCR subtitle & mosaic attribute scanning (`video_attrs.rs`), frame-based web lookup (`avscan.rs`, native `reqwest + rustls` with Windows system proxy support), and tag normalization (`tag_norm.rs`) all run natively in Rust.
- **Self-Contained On-Demand GPU Sidecar**: Decoupled headless `engine/` + `sidecar_bridge.py` (with optional `--server` persistent line protocol) providing Whisper subtitle generation/translation, InsightFace clustering, RapidOCR hardsub detection, and local llama.cpp VLM/LLM analysis — zero memory/VRAM footprint at startup, loaded strictly on demand.
- **Safety First**: Never deletes user files directly (same-volume quarantine + `.lnk` shortcuts + auditable CSV logs); local AI binds strictly to `127.0.0.1` with ephemeral API keys and offline-by-default networking.

## Build from Source

Prerequisites: Node.js 20+, Rust (`cargo`), Python 3.11+ (optional, for GPU sidecar tasks).

```powershell
npm install
npm run build
cd src-tauri
cargo test
cargo build --release --features custom-protocol
```

The standalone executable is generated at `src-tauri/target/release/czkawka-smart-organizer.exe`.

## License

[MIT](LICENSE)
