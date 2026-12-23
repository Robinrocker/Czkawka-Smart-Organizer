# Czkawka Smart Organizer

English | [中文](README.md)

A Windows desktop assistant for organizing duplicate files, built on the [Czkawka](https://github.com/qarmin/czkawka) command-line engine. After exact duplicate detection it never deletes anything: duplicates are **quarantined on the same drive**, a `.lnk` shortcut is left in the original location, and every action is written to a CSV ledger that can be audited and reverted. Optionally, a **fully offline** local multimodal model (llama.cpp) helps choose which copy to keep, finds semantically similar / contained files, and consolidates similar folders.

> This project is not affiliated with Czkawka. It is an external tool that calls the Czkawka CLI, which must be downloaded separately.
>
> The UI is in Simplified Chinese.

## Highlights

| Feature | Description |
| --- | --- |
| Exact duplicates | `czkawka_cli dup` with full-file BLAKE3 hashing (files from 1 byte); multi-folder and cross-drive scans |
| Safe quarantine | Duplicates are moved into `_Czkawka_隔离\<batch>` at the root of **their own drive** (same-volume move, no cross-drive copy); `name.ext.lnk` is left in place |
| Audit ledger | Each batch writes `预览.csv` (preview), `执行计划.csv` (plan) and `执行流水.csv` (execution log) with SHA256 for manual recovery |
| Protection rules | Skips system, program, game, dev-project, chat-data and mainstream cloud-sync folders, plus hidden/system/read-only/encrypted/offline/reparse-point/hard-linked files |
| Keep recommendation | Folder-semantics score + drive priority + modification time; double-click to override |
| Local AI keep advice (optional) | Chat4B advises on complex groups, with optional visual folder check; advisory only, no file access |
| Semantic similarity / containment (optional) | Embed2B vectors: similar images/videos/documents, ZIP and document text containment, natural-language image search; P0 exact + P1 CPU pre-folding engines to save compute; batch quarantine of semantic clusters |
| Similar-folder merge (optional) | Embed2B clustering + Chat4B review proposes a merge target; never overwrites existing files, cross-drive copies verified by SHA256 |
| File type filter | All / Images+RAW / Video / Images+Video / Documents+Archives, linked across views |
| Cloud listing check (read-only) | Compare an exported cloud-drive CSV/JSON listing with local files by size + hash, offline |

## Workflow

```mermaid
flowchart LR
    A[Pick folders] --> B[Pre-walk<br/>exclude system/program/project/sync dirs]
    B --> C[czkawka_cli dup<br/>BLAKE3 exact match]
    C --> D[Re-check groups<br/>write preview CSV]
    D --> E{Keep recommendation}
    E -->|rules| F[Folder score + drive priority + time]
    E -->|optional| G[Local Chat4B advice<br/>optional visual check]
    F --> H[Manual review / select]
    G --> H
    H --> I[Re-verify before execution<br/>identity, attributes, hash]
    I --> J[Same-drive move to _Czkawka_隔离<br/>leave .lnk]
    J --> K[Execution ledger CSV]
```

## Safety boundaries

- **No deletion**: only same-drive moves and shortcuts; the quarantine is never emptied automatically.
- **Human confirmation**: recommendations are never auto-executed; batch selection excludes high-risk groups (whole-drive scans, removable drives, groups near executables).
- **Re-verification**: files whose identity, attributes, size or hash changed since the scan are skipped; a ledger write failure aborts the batch.
- **Quarantine ACL**: each batch folder is restricted to the current user and SYSTEM.
- **Offline AI**: `llama-server` is started on a random `127.0.0.1` port with a one-time API key and offline environment variables; only loopback is allowed and there is no cloud fallback. AI output is advisory only.
- **Limitations**: name-based rules cannot recognise every application or custom sync folder. Keep independent backups, pause sync and close programs before executing.

## Requirements

- Windows 10/11 (NTFS, Win32 API, COM shortcuts)
- Python ≥ 3.11 with Tk, or the packaged EXE
- Windows `czkawka_cli.exe` from [Czkawka releases](https://github.com/qarmin/czkawka/releases)
- Optional: `ffmpeg` / `ffprobe` on `PATH` (or winget `Gyan.FFmpeg`) for video frames
- Optional: local models (below); a discrete GPU is recommended

## Installation

```powershell
git clone <your-fork-url> Czkawka-Smart-Organizer
cd Czkawka-Smart-Organizer
python -m venv env
.\env\Scripts\python.exe -m pip install -r requirements.txt
copy config.example.json config.json   # edit as needed
```

### Configuration (`config.json`, optional)

| Key | Meaning | Environment variable |
| --- | --- | --- |
| `czkawka_cli_path` | Full path to `czkawka_cli.exe`, or its folder | `CZKAWKA_CLI_PATH` |
| `local_ai_home` | Root of the local model deployment | `LOCAL_AI_HOME` |
| `extra_blocked_dirs` | Extra protected folder names (matched by name, case-insensitive) | — |

Lookup order:

- Czkawka CLI: `config.json` → `CZKAWKA_CLI_PATH` → program folder → `PATH`
- Local models: `config.json` → `LOCAL_AI_HOME` → `LocalAI\` next to the program

Paths may contain variables such as `%USERPROFILE%`. If Czkawka is not found, a setup dialog appears at startup. `config.json` and all generated records stay local and are git-ignored.

### Local model deployment (optional)

Requires `llama-server.exe` from [llama.cpp](https://github.com/ggml-org/llama.cpp) and two GGUF models with vision projectors (mmproj):

```text
LocalAI\
├─ runtime\llama-server.exe (+ DLLs)
└─ models\
   ├─ Chat4B\   manifest.json, <weights>.gguf, mmproj-<...>.gguf   (~4B multimodal chat)
   └─ Embed2B\  manifest.json, <weights>.gguf, mmproj-<...>.gguf   (~2B multimodal embedding, dim 2048)
```

`manifest.json` must list **exactly two files**; the one whose name starts with `mmproj` is the projector, and `size` is the exact byte size:

```json
{"files": [
  {"rfilename": "model-Q4_K_M.gguf", "size": 2700000000},
  {"rfilename": "mmproj-model-f16.gguf", "size": 670000000}
]}
```

Use a recent llama.cpp build (flags such as `--fit`, `--cache-ram`, `--reasoning` are used). The prototype used Qwen-family 4B multimodal chat and 2B multimodal embedding models. If you change the embedding model, keep dimension 2048 or delete `整理记录\语义索引.sqlite` to rebuild. Without models, duplicate scanning and quarantine still work.

## Quick start

1. Self-check:
   ```powershell
   $env:CZKAWKA_CLI_PATH = 'C:\path\to\czkawka_cli.exe'   # or set it in config.json
   .\env\Scripts\python.exe app.pyw --check                # prints OK on success
   ```
2. Launch `app.pyw` (double-click, or `pythonw app.pyw`).
3. Click 「＋ 多选文件夹」 (add folders). Start with a small data folder; avoid software, games, projects, sync and backup folders.
4. Optionally choose a file-type filter and set 「磁盘优先级」 (drive priority, e.g. `D > E`).
5. Click 「扫描预览」 (scan preview) and review the logs in 「整理记录」 (records folder).
6. Review the keep choice per group (double-click to change); optionally run 「本地 AI 分析」 (local AI).
7. Select groups, make sure you have backups and sync is paused, then click 「执行隔离并建链接」 (quarantine & link).
8. Verify with `执行流水.csv`.

**Recovery**: find rows marked 「已隔离」 (quarantined) in `执行流水.csv`, verify the SHA256 of the quarantined file, copy it back to the original path and remove the `.lnk`. Never overwrite an occupied path.

## Build EXE

```powershell
.\build.ps1
.\dist\Czkawka-Smart-Organizer.exe --check
```

Put an optional `app.ico` in the repository root to set the icon.

## Disclaimer

This software is provided "as is", without warranty of any kind. File organization is risky: rules and AI can be wrong, and shortcuts can break after migration or drive changes. Keep independent backups and review every group before executing. The authors and contributors are not liable for any data loss.

## License

[MIT](LICENSE)
