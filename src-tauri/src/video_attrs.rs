//! Offline video attributes. Probe outside the write lock and commit one file at a time.
mod identity;
mod mosaic;

use crate::{db, thumbs};
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock,
    },
    time::Duration,
};

fn language_tail(tail: &str) -> bool {
    static LANG: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
        r"(?i)^(?:[.\-_ &+\[\](（)）【】]+(?:zh|zho|chi|chs|cht|cmn|sc|tc|gb|big5|cn|tw|hk|hans|hant|chinese|ja|jp|jpn|japanese|en|eng|english|",
        r"ko|kr|kor|korean|简体?(?:中文?)?|簡體?(?:中文?)?|繁[体體]?(?:中文?)?|中文?|中字|中[英日](?:双语|雙語)?|双语|雙語|日文?|日语|日語|英文?|英语|英語|",
        r"(?:中文|[简繁]体(?:中文)?|[簡繁]體(?:中文)?|双语|日文|英文)?字幕|default|forced|sdh|cc|ai|auto))+[\])）】 ]*$"
    )).unwrap()
    });
    LANG.is_match(tail)
}

// Index only the current directory to avoid rescanning its entries per video.
#[derive(Default)]
struct Subtitles {
    dir: Option<PathBuf>,
    files: HashMap<String, Vec<String>>,
}

impl Subtitles {
    fn index(&mut self, dir: &Path, subdirs: bool) {
        let Ok(files) = fs::read_dir(dir) else { return };
        for file in files.flatten() {
            let name = file.file_name().to_string_lossy().to_lowercase();
            if subdirs
                && matches!(
                    name.as_str(),
                    "sub"
                        | "subs"
                        | "subtitle"
                        | "subtitles"
                        | "srt"
                        | "字幕"
                        | "字幕文件"
                        | "中文字幕"
                        | "外挂字幕"
                        | "外掛字幕"
                )
                && file.file_type().is_ok_and(|t| t.is_dir())
            {
                self.index(&file.path(), false);
                continue;
            }
            let Some((stem, ext)) = name.rsplit_once('.') else {
                continue;
            };
            if !matches!(ext, "srt" | "ass" | "ssa" | "vtt" | "sub" | "idx" | "sup")
                || !file.file_type().is_ok_and(|t| t.is_file())
            {
                continue;
            }
            let path = file.path().to_string_lossy().into_owned();
            for (pos, _) in stem.match_indices(['.', '-', '_', ' ', '&', '+', '[', '(', '（', '【'])
            {
                if pos > 0 && language_tail(&stem[pos..]) {
                    self.files
                        .entry(stem[..pos].into())
                        .or_default()
                        .push(path.clone());
                }
            }
            self.files.entry(stem.into()).or_default().push(path);
        }
    }

    fn find(&mut self, video: &Path) -> &[String] {
        let dir = video
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        if self.dir.as_deref() != Some(dir) {
            self.files.clear();
            self.index(dir, true);
            self.dir = Some(dir.into());
        }
        let stem = video
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        self.files.get(&stem).map_or(&[], Vec::as_slice)
    }
}

pub fn external_subtitles(path: &Path) -> Vec<String> {
    let mut paths = Subtitles::default().find(path).to_vec();
    paths.sort_unstable();
    paths
}

fn has_embedded(info: &Value) -> bool {
    static FOREIGN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?:^|[^a-z])(?:en|eng|english|ja|jp|jpn|japanese|ko|kor|korean)(?:$|[^a-z])|[日英韩韓][文语語]|日本|[ぁ-んァ-ヶ]").unwrap()
    });
    info["streams"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|s| s.is_object())
        .any(|stream| {
            let field = |name: &str| {
                stream["tags"]
                    .as_object()
                    .and_then(|m| m.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)))
                    .and_then(|(_, v)| v.as_str())
                    .unwrap_or_default()
                    .trim()
                    .to_ascii_lowercase()
            };
            let lang = field("language");
            let title = field("title");
            [lang.as_str(), title.as_str()].iter().any(|s| {
                s.contains(['中', '简', '簡', '繁'])
                    || s.split(|c: char| !c.is_ascii_alphabetic()).any(|token| {
                        matches!(
                            token,
                            "chi" | "zho" | "zh" | "cmn" | "chs" | "cht" | "sc" | "tc" | "chinese"
                        )
                    })
            }) || (matches!(lang.as_str(), "" | "und" | "unk" | "unknown")
                && !FOREIGN.is_match(&title))
        })
}

fn probe(exe: &Path, path: &Path, cancel: &AtomicBool) -> Option<bool> {
    let mut cmd = Command::new(exe);
    cmd.args([
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-select_streams",
        "s",
        "-show_entries",
        "stream=index:stream_tags=language,title",
        "-of",
        "json",
        "-i",
    ])
    .arg(path);
    let bytes = thumbs::cancellable_output(&mut cmd, Duration::from_secs(15), || {
        cancel.load(Ordering::Relaxed)
    })?;
    let info: Value = serde_json::from_slice(&bytes).ok()?;
    info["streams"].as_array()?;
    Some(has_embedded(&info))
}

// Called only for a missing key, under the same IMMEDIATE transaction as the scan.
// Rekey the whole row so optional fields (e.g. rating) and manual blanks survive.
fn adopt_or_insert(tx: &rusqlite::Transaction<'_>, key: &str, path: &Path) -> rusqlite::Result<()> {
    let raw = path.to_string_lossy();
    let code = mosaic::extract(&path.file_stem().unwrap_or_default().to_string_lossy());
    let old = tx
        .prepare_cached(
            "SELECT content_key FROM media_meta WHERE full_path=? COLLATE NOCASE
         ORDER BY manual_locked DESC, updated_at DESC, content_key LIMIT 1",
        )?
        .query_row([&raw], |r| r.get::<_, String>(0))
        .optional()?;
    if let Some(old) = old {
        tx.execute("UPDATE media_meta SET content_key=?1,full_path=?2,
                code=coalesce(nullif(code,''),?3),updated_at=strftime('%Y-%m-%dT%H:%M:%S','now','localtime')
                WHERE content_key=?4", params![key,raw,code,old])?;
        tx.execute(
            "UPDATE OR IGNORE media_tags SET content_key=? WHERE content_key=?",
            params![key, old],
        )?;
        tx.execute("DELETE FROM media_tags WHERE content_key=?", [&old])?;
        db::refresh_metadata_fts(tx, &old)?;
        // Earlier scans may already have created duplicates. Keep their metadata
        // for other copies but stop advertising this path under multiple keys.
        let stale = tx
            .prepare_cached(
                "UPDATE media_meta SET full_path='',rel_path='' WHERE full_path=? COLLATE NOCASE
             AND content_key<>? RETURNING content_key",
            )?
            .query_map(params![raw, key], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<HashSet<_>>>()?;
        db::refresh_batch_fts(tx, stale)?;
    } else {
        tx.execute(
            "INSERT INTO media_meta(content_key,full_path,rel_path,file_type,code,updated_at)
            VALUES (?,?,?,'视频',?,strftime('%Y-%m-%dT%H:%M:%S','now','localtime'))",
            params![
                key,
                raw,
                path.file_name().unwrap_or_default().to_string_lossy(),
                code
            ],
        )?;
    }
    db::refresh_metadata_fts(tx, key)
}

fn save(
    conn: &mut Connection,
    key: &str,
    path: &Path,
    detected: Option<&str>,
    overwrite: bool,
    cancel: &AtomicBool,
) -> rusqlite::Result<Option<(String, String, bool)>> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let raw = path.to_string_lossy();
    let read = || {
        tx.prepare_cached(
            "SELECT coalesce(code,''), manual_locked, coalesce(subtitle_status,''),
            coalesce(mosaic_status,'') FROM media_meta WHERE content_key=?",
        )?
        .query_row([key], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, bool>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
    };
    let row = read().optional()?;
    let added = row.is_none();
    let (code, locked, old_sub, old_mosaic) = if let Some(row) = row {
        row
    } else {
        adopt_or_insert(&tx, key, path)?;
        read()?
    };
    let detected = detected.unwrap_or(&old_sub);
    let subtitle =
        if detected == "none" && matches!(old_sub.as_str(), "external" | "embedded" | "hardsub") {
            old_sub.as_str()
        } else {
            detected
        };
    let mosaic = if !locked && (overwrite || old_mosaic.is_empty()) {
        let tags = tx
            .prepare_cached("SELECT DISTINCT tag FROM media_tags WHERE content_key=?")?
            .query_map([key], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        mosaic::detect(&raw, &code, &tags, "")
    } else {
        &old_mosaic
    };
    let changed = subtitle != old_sub || mosaic != old_mosaic;
    if changed {
        tx.prepare_cached(
            "UPDATE media_meta SET subtitle_status=?,mosaic_status=?,
             updated_at=strftime('%Y-%m-%dT%H:%M:%S','now','localtime') WHERE content_key=?",
        )?
        .execute(params![subtitle, mosaic, key])?;
    }
    if cancel.load(Ordering::Relaxed) {
        return Ok(None);
    }
    tx.commit()?;
    Ok(Some((subtitle.into(), mosaic.into(), added || changed)))
}

#[derive(Default)]
struct Stats {
    updated: usize,
    has: usize,
    none: usize,
    unknown_sub: usize,
    censored: usize,
    uncensored: usize,
    unknown: usize,
    skipped: usize,
    failed: usize,
}

impl Stats {
    fn record(&mut self, subtitle: &str, mosaic: &str, changed: bool) -> String {
        if changed {
            self.updated += 1;
        } else {
            self.skipped += 1;
        }
        match subtitle {
            "none" => self.none += 1,
            "external" | "embedded" | "hardsub" => self.has += 1,
            _ => self.unknown_sub += 1,
        }
        let sub = match subtitle {
            "external" => "外挂字幕",
            "embedded" => "内封字幕",
            "hardsub" => "硬字幕",
            "none" => "无字幕",
            _ => "字幕未能检测",
        };
        let kind = match mosaic {
            "censored" => {
                self.censored += 1;
                "有码"
            }
            "uncensored" => {
                self.uncensored += 1;
                "无码"
            }
            _ => {
                self.unknown += 1;
                "码制未知"
            }
        };
        format!("{sub}，{kind}")
    }

    fn result(&self, total: usize, cancelled: bool) -> Value {
        let prefix = if cancelled {
            "已取消（保留已完成部分）："
        } else {
            ""
        };
        let summary = format!("{prefix}共 {total} 个，更新 {} 个；有字幕 {} / 无字幕 {} / 未能检测 {}，有码 {} / 无码 {} / 未知 {}；跳过 {} 个，失败 {} 个",self.updated,self.has,self.none,self.unknown_sub,self.censored,self.uncensored,self.unknown,self.skipped,self.failed);
        json!({"ok":!cancelled,"cancelled":cancelled,"error":"","summary":summary,"total":total,"updated":self.updated,
        "hasSubtitle":self.has,"noSubtitle":self.none,"unknownSubtitle":self.unknown_sub,"censored":self.censored,"uncensored":self.uncensored,
        "unknownMosaic":self.unknown,"skipped":self.skipped,"failed":self.failed})
    }
}

pub fn scan(
    db_path: &str,
    mut paths: Vec<String>,
    embedded: bool,
    overwrite: bool,
    cancel: &AtomicBool,
    report: impl Fn(String),
) -> Result<Value, String> {
    let mut seen = HashSet::new();
    paths.retain(|p| seen.insert(p.to_lowercase()));
    let total = paths.len();
    let mut stats = Stats::default();
    if cancel.load(Ordering::Relaxed) {
        return Ok(stats.result(total, true));
    }
    let mut conn = db::open_media_index(db_path)?;
    let index = identity::Index::prepare(&mut conn).map_err(|e| e.to_string())?;
    let mut subs = Subtitles::default();
    let ffprobe = embedded.then(thumbs::ffprobe).flatten();
    for (n, raw) in paths.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let path = Path::new(raw);
        let mut process = || {
            let key = index.resolve(&conn, path)?;
            let sub = if !subs.find(path).is_empty() {
                Some("external")
            } else if embedded {
                ffprobe
                    .as_ref()
                    .and_then(|exe| probe(exe, path, cancel))
                    .map(|found| if found { "embedded" } else { "none" })
            } else {
                Some("none")
            };
            if cancel.load(Ordering::Relaxed) {
                return Ok(None);
            }
            save(&mut conn, &key, path, sub, overwrite, cancel).map_err(|e| e.to_string())
        };
        let note = if db::media_kind(path) != "video" {
            stats.skipped += 1;
            "不是视频，跳过".into()
        } else {
            match process() {
                Ok(Some((sub, mosaic, changed))) => stats.record(&sub, &mosaic, changed),
                Ok(None) => break,
                Err(e) => {
                    stats.failed += 1;
                    format!("失败：{e}")
                }
            }
        };
        report(format!(
            "{}/{total} {}（{note}）",
            n + 1,
            path.file_name().unwrap_or_default().to_string_lossy()
        ));
    }
    Ok(stats.result(total, cancel.load(Ordering::Relaxed)))
}

#[cfg(test)]
mod tests;
