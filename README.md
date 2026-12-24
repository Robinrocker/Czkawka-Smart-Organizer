# Czkawka Smart Organizer

<p align="center"><img src="assets/app_icon_preview.png" alt="Czkawka Smart Organizer 图标" width="160"></p>

[English](README_EN.md) | 中文

基于 [Czkawka](https://github.com/qarmin/czkawka) 命令行引擎的 Windows 桌面重复文件整理助手。精确查重之后，不直接删除文件，而是把副本**同盘隔离**、原位留下 `.lnk` 快捷方式，并写入完整的 CSV 操作流水，可逐条核对和恢复。可选接入**完全离线**的本地多模态模型（llama.cpp），辅助选择保留文件、发现语义相似/包含的文件、整理同类文件夹，以及把新文件分拣进已有分类库。

> 本项目与 Czkawka 官方无关，只是调用其 CLI 的外部工具。Czkawka 需要单独下载。

## 核心亮点

| 能力 | 说明 |
| --- | --- |
| 精确查重 | 调用 `czkawka_cli dup`，BLAKE3 全文件哈希，1 字节起的小文件也参与；支持多选文件夹、跨盘扫描 |
| 安全隔离 | 副本移入**所在盘**根目录的 `_Czkawka_隔离\批次号`（同卷移动，不跨盘复制），原位留下 `原名.扩展名.lnk` |
| 可审计流水 | 每批生成 `预览.csv` / `执行计划.csv` / `执行流水.csv`，含 SHA256，可按流水手动恢复 |
| 保护规则 | 自动跳过系统、程序、游戏、开发工程、聊天数据、主流网盘同步目录，以及隐藏/系统/只读/加密/离线/重解析点/硬链接文件 |
| 保留文件推荐 | 按目录语义评分 + 磁盘优先级 + 修改时间等规则推荐；可双击改选 |
| 本地 AI 选留（可选） | Chat4B 对复杂重复组给出保留建议，可选「目录视觉体检」；只建议，不直接操作文件 |
| 语义相似/包含（可选） | Embed2B 向量：相似图片/视频/文档、ZIP 与文档文本包含关系、自然语言搜图；P0 精确 + P1 CPU 预折叠双引擎节省算力 |
| 512px 像素级复核与闪切对比 | 相似图片缩放到 512px 后逐块比较亮度与边缘差异，把连拍、裁剪、局部改动与真正同源区分开；对比窗口框出最大差异区并局部放大，支持 A/B 闪烁切换 |
| 语义簇安全批量隔离 | 只对勾选的簇执行；逐个成员按扫描快照（文件身份、大小、修改时间）复核，并在持有文件句柄锁时移动，不一致即跳过，全程写入流水 |
| 同类文件夹合并（可选） | Embed2B 聚类 + Chat4B 审阅，给出合并目标；执行时不覆盖已有文件，跨盘复制先校验 SHA256 |
| 智能入库分拣（可选） | 学习目标分类库的目录与命名规律，为新文件给出目标目录和置信度；人工指定 > 规则 > 库内规律/AI，确认后才移动 |
| 多级策略与对话微调（可选） | 用日常语言描述要求（按人名归类、出现次数达标才建目录、设置兜底目录等），由 Chat4B 或 Qwen4-35B 编译成结构化规则，先预览、再应用 |
| 离线元数据与搜索 API（可选） | 优先读取本地 `.nfo` 与编号映射表；仍缺信息时可手动开启联网，经 Serper / Tavily 等搜索源查询编号，结果缓存到本机 |
| 三级视频字幕检测（可选） | 依次检查外挂字幕文件、内封字幕轨（ffprobe）、画面硬字幕（本地视觉模型），上一级已确认中文字幕即停止 |
| 文件类型联动筛选 | 全部 / 图片+RAW / 视频 / 图片+视频 / 文档+压缩包，扫描与后续视图联动 |
| 网盘清单只读核对 | 导入网盘导出的 CSV/JSON 清单，与本地文件按大小+哈希比对，只读，不联网 |

## 工作流

```mermaid
flowchart LR
    A[多选文件夹] --> B[预遍历<br/>排除系统/程序/工程/网盘目录]
    B --> C[czkawka_cli dup<br/>BLAKE3 精确查重]
    C --> D[复核候选组<br/>生成 预览.csv]
    D --> E{保留文件推荐}
    E -->|规则| F[目录评分 + 磁盘优先级 + 时间]
    E -->|可选| G[本地 Chat4B 建议<br/>可选视觉体检]
    F --> H[人工核对 / 勾选]
    G --> H
    H --> I[执行前二次校验<br/>文件身份、属性、哈希]
    I --> J[同盘移入 _Czkawka_隔离<br/>原位留下 .lnk]
    J --> K[执行流水.csv]
```

```mermaid
flowchart TB
    subgraph App[app.pyw · Tkinter GUI + smart_intake_engine.py]
        S[查重与隔离]
        SEM[语义相似/包含/搜图]
        MRG[同类文件夹合并]
        INT[智能入库分拣]
        CLOUD[网盘清单只读核对]
    end
    S --> CZ[czkawka_cli.exe]
    SEM --> EMB[llama-server · Embed2B<br/>127.0.0.1 随机端口 + 一次性 API Key]
    MRG --> EMB
    MRG --> CHAT[llama-server · Chat4B]
    INT --> EMB
    INT --> CHAT
    INT -.可选.-> Q4[llama-server · Qwen4-35B]
    INT -.默认关闭.-> WEB[搜索 API / 网页搜索]
    S --> CHAT
    SEM --> DB[(整理记录/语义索引.sqlite)]
    S --> LOG[(整理记录/批次 CSV)]
```

## 安全边界

- **不删除文件**：只做移动（同盘隔离）与建立快捷方式，隔离区不会自动清空。
- **执行前人工确认**：自动推荐不会自动勾选执行；批量勾选不覆盖盘根扫描、可移动盘、附近有程序等高风险组。
- **执行时重新校验**：文件身份、属性、大小、哈希与扫描时不一致则跳过；流水写入失败则中止整批。
- **隔离目录权限**：每个批次目录设置为仅当前用户与 SYSTEM 可访问；无法核验权限时跳过。
- **本地 AI 模型完全离线**：模型由程序在 `127.0.0.1` 随机端口拉起，带一次性 API Key，并设置离线环境变量；只允许回环地址，不会回退到任何云端服务。AI 结果只是建议，没有文件写权限，最终由人确认。
- **联网默认关闭**：唯一会访问外网的是入库分拣里的「允许按需联网查编号」，每次打开窗口默认不勾选；在「配置搜索 API」中保存 Key 会同时为当前窗口开启。开启后只把编号发给所选搜索源（含搜索 API 或网页搜索），把对话中要求查询的词条发给 DuckDuckGo / Wikipedia，不发送文件、路径或完整文件名。
- **API Key 只存本机**：Serper / Tavily 的 Key 以**明文**保存在 `整理记录\搜索API配置.json`（已写入 `.gitignore`），也可改用环境变量 `SERPER_API_KEY` / `TAVILY_API_KEY`。请勿分享 `整理记录` 目录。
- **限制**：目录名规则无法识别所有软件与自定义同步目录；扫描整盘前请确认范围。请在已有独立备份、暂停同步、关闭占用程序后执行。

## 环境要求

- Windows 10/11（依赖 NTFS、Win32 API、COM 快捷方式）
- Python ≥ 3.11（含 Tk），或直接使用打包好的 EXE
- [Czkawka](https://github.com/qarmin/czkawka/releases) 的 Windows 版 `czkawka_cli.exe`
- 可选：`ffmpeg` / `ffprobe`（视频抽帧与字幕检测，需在 `PATH` 或通过 winget 安装 `Gyan.FFmpeg`）
- 可选：本地模型（见下文），建议有独立显卡

## 安装

```powershell
git clone <your-fork-url> Czkawka-Smart-Organizer
cd Czkawka-Smart-Organizer
python -m venv env
.\env\Scripts\python.exe -m pip install -r requirements.txt
copy config.example.json config.json   # 按需修改
```

### 配置（`config.json`，可选）

| 字段 | 说明 | 等价环境变量 |
| --- | --- | --- |
| `czkawka_cli_path` | `czkawka_cli.exe` 的完整路径，或其所在目录 | `CZKAWKA_CLI_PATH` |
| `local_ai_home` | 本地模型部署根目录 | `LOCAL_AI_HOME` |
| `qwen4_home` | 本地 35B 军师（Qwen4-35B）部署根目录，留空即用默认位置 | `QWEN4_HOME` |
| `extra_blocked_dirs` | 额外受保护的目录名列表（按文件夹名匹配，不区分大小写），用于排除你的私人目录 | — |

查找顺序：

- Czkawka CLI：`config.json` → `CZKAWKA_CLI_PATH` → 程序同目录 → `PATH`
- 本地模型：`config.json` → `LOCAL_AI_HOME` → 程序同目录下的 `LocalAI\`
- 35B 军师：`config.json` → `QWEN4_HOME` → 程序同目录下的 `Qwen4\`

路径支持 `%USERPROFILE%` 等环境变量。找不到 Czkawka 时，启动后会弹出配置引导。

`config.json`、`整理记录/`、`上次范围.json`、`磁盘优先级.txt` 都只保存在本机，已写入 `.gitignore`。

### 本地模型部署（可选）

本地 AI 依赖 [llama.cpp](https://github.com/ggml-org/llama.cpp) 的 `llama-server.exe`，以及两个带视觉投影（mmproj）的 GGUF 模型。目录结构：

```text
LocalAI\
├─ runtime\
│  └─ llama-server.exe          # 以及同目录下的 DLL（CUDA/Vulkan 版本均可）
└─ models\
   ├─ Chat4B\                   # 约 4B 的多模态对话模型（选留建议、目录审阅）
   │  ├─ manifest.json
   │  ├─ <主权重>.gguf
   │  └─ mmproj-<...>.gguf
   └─ Embed2B\                  # 约 2B 的多模态嵌入模型（输出维度 2048）
      ├─ manifest.json
      ├─ <主权重>.gguf
      └─ mmproj-<...>.gguf
```

`manifest.json` 必须**恰好列出两个文件**，文件名以 `mmproj` 开头的视为视觉投影，`size` 为精确字节数（用于完整性校验）：

```json
{
  "files": [
    {"rfilename": "model-Q4_K_M.gguf", "size": 2700000000},
    {"rfilename": "mmproj-model-f16.gguf", "size": 670000000}
  ]
}
```

入库分拣的对话还可选用更大的 Qwen4-35B 军师，单独部署在 `qwen4_home`。未部署时自动只提供 Chat4B：

```text
Qwen4\
├─ runtime\llama-server.exe      # 以及同目录下的 DLL
├─ manifest.json
└─ <文件名含 -IQ3_S- 或 -Q4_K_M- 的 GGUF，可为多个分片>
```

这里的 `manifest.json` 是一个数组，`rfilename` 为相对 `qwen4_home` 的路径：

```json
[
  {"rfilename": "model-IQ3_S-00001-of-00002.gguf", "size": 8000000000},
  {"rfilename": "model-IQ3_S-00002-of-00002.gguf", "size": 7000000000}
]
```

说明：

- 程序启动 `llama-server` 时使用了 `--fit`、`--cache-ram`、`--reasoning`、`--no-ui` 等较新的参数，请使用**较新版本**的 llama.cpp。
- 原型使用 Qwen 系列 4B 多模态对话模型与 2B 多模态嵌入模型（嵌入维度 2048）。更换模型时需确认嵌入维度一致，否则请清理 `整理记录\语义索引.sqlite` 后重建。
- 不配置模型时，查重与隔离功能照常可用，AI 相关按钮会提示未找到部署。

## 快速上手

1. 运行环境自检：
   ```powershell
   $env:CZKAWKA_CLI_PATH = 'C:\path\to\czkawka_cli.exe'   # 或写入 config.json
   .\env\Scripts\python.exe app.pyw --check                # 输出 OK 即通过
   ```
2. 启动：双击 `app.pyw`，或 `.\env\Scripts\pythonw.exe app.pyw`。
3. 点「＋ 多选文件夹」选择资料目录（建议先选一个小目录；不要选软件、游戏、工程、同步盘或备份库）。
4. 可选：选择文件类型筛选，设置「磁盘优先级」（如 `D > E`）。
5. 点「扫描预览」，在「整理记录」中核对扫描日志与跳过清单。
6. 上表选组、下表核对保留文件（双击可改选）；可选点「本地 AI 分析」获取建议。
7. 双击勾选或使用批量勾选，确认已备份并暂停同步后，点「执行隔离并建链接」。
8. 按 `执行流水.csv` 核对结果。确认无误后再自行处理隔离区。

### 智能入库分拣（可选）

1. 点「智能入库分拣（AI）」，选择待整理来源目录与目标分类库。
2. 点「开始 AI 初分」，核对每项的目标目录、置信度与依据；可多选后「批量改选目标」。
3. 在对话框里用日常语言补充要求，例如「标题带人名的按名字归类，少于 3 次的不单独建目录」；核对预览后点「应用待确认方案」。
4. 需要查编号时，点「配置搜索 API」填写 Key（保存后自动开启联网），或直接勾选「允许按需联网查编号」。
5. 勾选要处理的项，点「执行安全移入」。同名同内容的文件进隔离区，同名不同内容自动改名，不覆盖已有文件；结果见 `入库分拣流水.csv`。

### 恢复

在 `执行流水.csv` 中找到「已隔离」行，核对隔离文件 SHA256 后复制回原路径并删除对应 `.lnk`。原路径已被占用时请另存核对，不要覆盖。

## 打包 EXE

```powershell
.\build.ps1                       # 默认使用 .\env\Scripts\python.exe
.\dist\Czkawka-Smart-Organizer.exe --check
```

图标取自 `assets\app_icon.ico`，会一并打包进 EXE。整理记录与配置文件均位于 EXE 同目录。

## 免责声明

本软件按「原样」提供，不提供任何明示或暗示的担保。文件整理具有风险：规则与 AI 都可能误判，快捷方式可能因迁移、断盘等原因失效。请在使用前确保重要数据有独立备份，并在执行前逐组核对。因使用本软件造成的任何数据丢失或损失，作者与贡献者不承担责任。AI 输出仅供参考。

## 许可证

[MIT](LICENSE)
