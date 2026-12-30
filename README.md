# Czkawka Smart Organizer v4.0.0

[English](README_EN.md) | 中文

基于 **Tauri v2（Rust 原生后端）+ React / TypeScript + 自包含按需 GPU 推理引擎** 的 Windows 本地媒体与重复文件智能整理桌面客户端。

> 旧版纯 Python Tkinter 版本已归档在 [`v1-legacy`](../../tree/v1-legacy) 分支。本项目与 Czkawka 官方无关，只是调用其 CLI 的外部工具。

## v4.0.0 核心特性

| 模块 | 实现与亮点 |
| --- | --- |
| **原生 Rust 后端（Tauri v2）** | SQLite 语义索引（双 FTS5 全文检索）、多维组合筛选与分页、安全重命名与批量隔离、高清抽帧与缩略图、单实例控制 |
| **高频操作零 Python 冷启动** | **字幕与有码/无码扫描（非 OCR）**（`video_attrs.rs`）、**单帧搜番**（`avscan.rs`，原生 `reqwest + rustls` 支持 Windows 系统代理）、**标签规范化清洗**（`tag_norm.rs`）全部原生 Rust 实现 |
| **自包含按需 GPU 推理侧车** | 独立无 GUI 的 `engine/` 引擎目录与 `sidecar_bridge.py`（支持 `--server` 持久行协议），完整保留 Whisper 字幕生成/翻译、InsightFace 人脸聚类与人物墙、RapidOCR 硬字幕检测、本地 Chat4B / Embed2B VLM 剧情与智能入库分拣；默认零加载、零显存占用，仅在触发对应 GPU 任务时按需唤醒 |
| **安全边界** | **绝不擅自删除文件**（同盘隔离 + `.lnk` 快捷方式 + 可审计 CSV 流水）；执行前二次校验文件身份/大小/修改时间；本地 AI 严格绑定 `127.0.0.1` 随机端口与一次性 API Key，默认完全离线 |

## 目录结构

```text
├── src/                  # React + TypeScript + Tailwind 前端界面
├── src-tauri/            # Rust 原生后端（Tauri v2）
│   ├── src/              # db / video_attrs / avscan / tag_norm / intake / sidecar 等
│   └── tests/            # Python 侧车与集成测试套件
├── engine/               # 自包含无 GUI 的按需 GPU 推理引擎（解耦 v1）
└── sidecar_bridge.py     # Rust ↔ Python JSONL 侧车桥接（支持单次 & --server 持久模式）
```

## 开发与构建

需要环境：Node.js 20+、Rust 工具链（`cargo`）、Python 3.11+（仅 GPU 推理侧车按需使用）。

```powershell
# 1. 安装前端依赖并构建
npm install
npm run build

# 2. 运行 Rust 单元测试
cd src-tauri
cargo test

# 3. 编译带内置前端的正式版 EXE（务必带 custom-protocol）
cargo build --release --features custom-protocol
```

编译产物位于 `src-tauri/target/release/czkawka-smart-organizer.exe`。

## 安全与隐私说明

- 所有本地配置、生产数据库（`*.sqlite`）、搜索 API Key 与日志均已加入 `.gitignore`，请勿提交个人数据目录。
- 本项目按 [MIT License](LICENSE) 开源。
