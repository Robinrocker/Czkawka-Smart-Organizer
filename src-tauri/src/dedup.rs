use crate::{
    blocking,
    config::{self, AppConfig},
    sidecar::Runner,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, State};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

#[cfg(test)]
mod tests;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DedupFileItem {
    path: String,
    name: String,
    drive: String,
    bus: String,
    folder_class: String,
    depth: usize,
    mtime: f64,
    size: u64,
    is_keep: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DedupGroup {
    id: usize,
    size: u64,
    cross_drive: bool,
    near_program: bool,
    ai_status: String,
    ai_category: String,
    ai_reason: String,
    selected: bool,
    keep_index: usize,
    files: Vec<DedupFileItem>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DedupScanResult {
    ok: bool,
    #[serde(default)]
    out_dir: String,
    summary: String,
    #[serde(default)]
    groups: Vec<DedupGroup>,
    error: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DedupAiResult {
    ok: bool,
    #[serde(default)]
    groups: Vec<DedupGroup>,
    summary: String,
    error: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct DiffBox {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DedupImageCompare {
    ok: bool,
    #[serde(default)]
    verdict: String,
    #[serde(default)]
    reason: String,
    #[serde(default)]
    global_diff: f64,
    #[serde(default)]
    max_block_diff: f64,
    #[serde(default)]
    edge_diff: f64,
    #[serde(default)]
    preview_a: String,
    #[serde(default)]
    preview_b: String,
    r#box: Option<DiffBox>,
    error: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DedupExecuteResult {
    ok: bool,
    #[serde(default)]
    moved: usize,
    #[serde(default)]
    skipped: usize,
    #[serde(default)]
    failed: usize,
    #[serde(default)]
    out_dir: String,
    summary: String,
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuarantineBatch {
    batch_id: String,
    dir_path: String,
    created_at: String,
    moved_count: usize,
    restored_count: usize,
    total_bytes: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    ok: bool,
    #[serde(default)]
    restored: usize,
    #[serde(default)]
    skipped: usize,
    #[serde(default)]
    failed: usize,
    summary: String,
    error: Option<String>,
}

#[tauri::command]
pub async fn run_dedup_scan(
    app: AppHandle,
    runner: State<'_, Runner>,
    roots: Vec<String>,
    file_type: Option<String>,
) -> Result<DedupScanResult, String> {
    let runner = runner.inner().clone();
    blocking(move || {
        runner.dispatch(
            Some(app),
            &config::load()?,
            json!({
                "kind":"dedup_scan","roots":roots,"fileType":file_type
            }),
        )
    })
    .await
}

#[tauri::command]
pub async fn run_dedup_ai_analyze(
    app: AppHandle,
    runner: State<'_, Runner>,
    groups: Vec<DedupGroup>,
    mode: Option<String>,
    include_visual: Option<bool>,
) -> Result<DedupAiResult, String> {
    let runner = runner.inner().clone();
    blocking(move || {
        runner.dispatch(
            Some(app),
            &config::load()?,
            json!({
                "kind":"dedup_ai_analyze","groups":groups,"mode":mode,"includeVisual":include_visual
            }),
        )
    })
    .await
}

#[tauri::command]
pub async fn compare_dedup_images(
    path_a: String,
    path_b: String,
) -> Result<DedupImageCompare, String> {
    blocking(move || {
        Runner::default().dispatch(
            None,
            &config::load()?,
            json!({
                "kind":"dedup_compare","pathA":path_a,"pathB":path_b
            }),
        )
    })
    .await
}

#[tauri::command]
pub async fn execute_dedup_quarantine(
    app: AppHandle,
    runner: State<'_, Runner>,
    groups: Vec<DedupGroup>,
    roots: Vec<String>,
    out_dir: Option<String>,
    allow_usb: Option<bool>,
) -> Result<DedupExecuteResult, String> {
    let runner = runner.inner().clone();
    blocking(move || {
        runner.dispatch(
            Some(app),
            &config::load()?,
            json!({
                "kind":"dedup_execute","roots":roots,"groups":groups,"outDir":out_dir,"allowUsb":allow_usb
            }),
        )
    })
    .await
}

fn plain(path: &Path, directory: bool) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    if directory {
        meta.is_dir()
    } else {
        meta.is_file()
    }
}

const JOURNALS: [&str; 3] = ["整理流水.csv", "执行流水.csv", "语义隔离流水.csv"];

fn read_batch(dir: &Path) -> Result<Option<QuarantineBatch>, String> {
    let mut moved = HashMap::new();
    let mut restored = HashSet::new();
    let mut created = None;
    let mut found = false;
    for name in JOURNALS.into_iter().chain(["恢复流水.csv"]) {
        let file = dir.join(name);
        if !plain(&file, false) {
            continue;
        }
        let restore = name == "恢复流水.csv";
        if !restore {
            found = true;
        }
        let mut csv = csv::Reader::from_path(&file).map_err(|e| e.to_string())?;
        for row in csv.deserialize::<HashMap<String, String>>() {
            // A truncated last record cannot provide evidence of a completed move.
            let Ok(row) = row else { continue };
            let Some(status) = row.get("状态") else {
                continue;
            };
            let Some(original) = row.get("原路径") else {
                continue;
            };
            let Some(box_path) = row.get("隔离路径").or_else(|| row.get("隔离位置")) else {
                continue;
            };
            if original.is_empty() || box_path.is_empty() {
                continue;
            }
            let key = (original.clone(), box_path.clone());
            if restore {
                if status == "已恢复" {
                    if let Some(bytes) = row.get("字节").and_then(|v| v.parse::<u64>().ok()) {
                        if let Some(value) = moved.get_mut(&key) {
                            *value = bytes;
                        }
                    }
                    restored.insert(key);
                }
                continue;
            }
            if moved.contains_key(&key) || !matches!(status.as_str(), "已隔离" | "已隔离并建链接")
            {
                continue;
            }
            if let Some(date) = row.get("时间").filter(|s| !s.is_empty()) {
                if created.as_ref().is_none_or(|old| date < old) {
                    created = Some(date.clone());
                }
            }
            let bytes = row
                .get("字节")
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or_else(|| {
                    // Legacy journals omit sizes. Never follow arbitrary paths from a CSV.
                    let path = Path::new(box_path);
                    let batch = path.parent();
                    let root = batch.and_then(Path::parent);
                    if path.is_absolute()
                        && !box_path.starts_with(['\\', '/'])
                        && batch.and_then(Path::file_name) == dir.file_name()
                        && root.and_then(Path::file_name) == Some("_Czkawka_隔离".as_ref())
                        && root.is_some_and(|p| {
                            p.parent().is_some_and(|d| d.parent().is_none()) && plain(p, true)
                        })
                        && batch.is_some_and(|p| plain(p, true))
                        && plain(path, false)
                    {
                        fs::metadata(path).map_or(0, |m| m.len())
                    } else {
                        0
                    }
                });
            moved.entry(key).or_insert(bytes);
        }
    }
    if !found {
        return Ok(None);
    }
    let created_at = created.unwrap_or_else(|| {
        fs::metadata(dir)
            .and_then(|m| m.created().or_else(|_| m.modified()))
            .ok()
            .and_then(|t| OffsetDateTime::from(t).format(&Rfc3339).ok())
            .unwrap_or_default()
    });
    Ok(Some(QuarantineBatch {
        batch_id: dir.file_name().unwrap().to_string_lossy().into_owned(),
        dir_path: dir.to_string_lossy().into_owned(),
        created_at,
        moved_count: moved.len(),
        restored_count: moved.keys().filter(|key| restored.contains(key)).count(),
        total_bytes: moved.values().copied().fold(0, u64::saturating_add),
    }))
}

fn list_batches(engine: &Path) -> Result<Vec<QuarantineBatch>, String> {
    let records = engine.join("整理记录");
    if !records.try_exists().map_err(|e| e.to_string())? {
        return Ok(vec![]);
    }
    if !plain(&records, true) {
        return Err("整理记录目录异常".into());
    }
    let mut result = Vec::new();
    for entry in fs::read_dir(records).map_err(|e| e.to_string())? {
        let dir = entry.map_err(|e| e.to_string())?.path();
        if plain(&dir, true) {
            if let Some(batch) = read_batch(&dir)? {
                result.push(batch);
            }
        }
    }
    result.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then(b.batch_id.cmp(&a.batch_id))
    });
    Ok(result)
}

#[tauri::command]
pub async fn list_quarantine_batches() -> Result<Vec<QuarantineBatch>, String> {
    blocking(|| list_batches(Path::new(&config::load()?.engine_dir))).await
}

fn restore_batch(runner: &Runner, config: &AppConfig, dir: &Path) -> Result<RestoreResult, String> {
    let records = PathBuf::from(&config.engine_dir).join("整理记录");
    if !dir.is_absolute()
        || dir.parent() != Some(records.as_path())
        || !plain(&records, true)
        || !plain(dir, true)
        || dir.canonicalize().map_err(|e| e.to_string())?.parent()
            != Some(records.canonicalize().map_err(|e| e.to_string())?.as_path())
        || !JOURNALS.iter().any(|name| plain(&dir.join(name), false))
    {
        return Err("批次目录越界或缺少隔离流水".into());
    }
    runner.dispatch(None, config, json!({"kind":"dedup_restore","dirPath":dir}))
}

#[tauri::command]
pub async fn restore_quarantine_batch(
    runner: State<'_, Runner>,
    dir_path: String,
) -> Result<RestoreResult, String> {
    let runner = runner.inner().clone();
    blocking(move || restore_batch(&runner, &config::load()?, Path::new(&dir_path))).await
}
