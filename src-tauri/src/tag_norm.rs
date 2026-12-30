//! Offline cleanup. A single transaction covers tags, credits and both FTS indexes.
mod vocab;
use crate::db;
use regex::Regex;
use rusqlite::{params, Connection, TransactionBehavior};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock,
    },
};
use unicode_normalization::UnicodeNormalization;

fn simplify(text: &str) -> String {
    static PAIRS: LazyLock<HashMap<char, char>> = LazyLock::new(|| {
        let mut chars = vocab::ZH_PAIRS.chars();
        std::iter::from_fn(|| Some((chars.next()?, chars.next()?))).collect()
    });
    text.nfkc()
        .map(|c| PAIRS.get(&c).copied().unwrap_or(c))
        .collect()
}

fn key(text: &str) -> String {
    static OTHER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\pL\pN\pM]+").unwrap());
    OTHER
        .replace_all(&simplify(text).to_lowercase(), "")
        .chars()
        .map(|c| match c {
            'ァ'..='ヶ' => char::from_u32(c as u32 - 0x60).unwrap(),
            '単' => '单',
            _ => c,
        })
        .collect()
}

fn clean_actor(actor: &str) -> Option<String> {
    static ROLE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&format!(
            r"^(?:(?:[ms][男女]|{})[a-z\d甲乙丙丁]?)+$",
            vocab::ROLES
                .split_whitespace()
                .map(key)
                .collect::<Vec<_>>()
                .join("|")
        ))
        .unwrap()
    });
    static NON_ENTITY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&format!(
            r"^(?:{}|\d+)+$",
            vocab::NON_ENTITY
                .split_whitespace()
                .collect::<Vec<_>>()
                .join("|")
        ))
        .unwrap()
    });
    let mut seen = HashSet::new();
    let mut changed = false;
    let mut clean = Vec::new();
    for name in actor
        .split([',', '，', '、', '/', '|', ';', '；'])
        .map(str::trim)
        .filter(|x| !x.is_empty())
    {
        let k = key(name);
        if !k.chars().any(char::is_alphabetic)
            || k.contains('的')
            || k.starts_with(['们', '們', '某'])
            || k.ends_with(['们', '們', '某'])
            || ROLE.is_match(&k)
            || NON_ENTITY.is_match(&k)
            || !seen.insert(k)
        {
            changed = true;
        } else {
            clean.push(name);
        }
    }
    changed.then(|| clean.join("、"))
}

fn normalize_tag(raw: &str) -> String {
    static STANDARD: LazyLock<HashMap<String, &'static str>> = LazyLock::new(|| {
        let mut map = HashMap::new();
        for line in vocab::SYNONYMS.lines() {
            let (canonical, aliases) = line.split_once('|').unwrap();
            for alias in aliases.split_whitespace() {
                map.insert(key(alias), canonical.trim());
            }
        }
        for name in vocab::STANDARD.split_whitespace() {
            map.insert(key(name), name);
        }
        map
    });
    static FLUFF: LazyLock<HashSet<String>> =
        LazyLock::new(|| vocab::FLUFF.split_whitespace().map(key).collect());
    let line = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let tag = line
        .trim_start_matches(['#', '＃'])
        .trim_matches([' ', '。', '.', '"', '\'', '“', '”']);
    let k = key(tag);
    if let Some(canonical) = STANDARD.get(&k) {
        return (*canonical).into();
    }
    let max = if tag.chars().any(|c| c > '\u{024f}') {
        10
    } else {
        24
    };
    if k.is_empty() || FLUFF.contains(&k) || tag.chars().count() > max {
        String::new()
    } else if tag.chars().any(|c| ('ぁ'..='ヿ').contains(&c)) {
        tag.into()
    } else {
        simplify(tag)
    }
}

#[derive(Default)]
struct Counts {
    scanned: usize,
    renamed: usize,
    removed: usize,
    recast: usize,
    files: usize,
}

impl Counts {
    fn result(&self, cancelled: bool) -> Value {
        let summary = if cancelled {
            "标签清洗已取消，未作任何改动。".into()
        } else if self.files == 0 {
            "没有需要清洗的标签。".into()
        } else {
            let credits = if self.recast > 0 {
                format!("清理 {} 个文件的演员栏，", self.recast)
            } else {
                String::new()
            };
            format!("标签清洗完成：检查 {} 条，归一 {} 条，删除空泛词 {} 条，{}更新 {} 个文件。手动标签与向量自动标签未改动。",self.scanned,self.renamed,self.removed,credits,self.files)
        };
        json!({"ok":!cancelled, "cancelled":cancelled, "error":"", "summary":summary,
            "scanned":self.scanned,"renamed":self.renamed,"removed":self.removed,"filesUpdated":self.files})
    }
}

pub fn normalize(
    path: &str,
    roots: Vec<String>,
    cancel: &AtomicBool,
    report: impl Fn(String),
) -> Result<Value, String> {
    let mut conn = db::open_media_index(path)?;
    clean_db(&mut conn, roots, cancel, report)
        .map_err(|e| format!("标签清洗失败，未作任何改动：{e}"))
}

fn clean_db(
    conn: &mut Connection,
    roots: Vec<String>,
    cancel: &AtomicBool,
    report: impl Fn(String),
) -> rusqlite::Result<Value> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let cancelled = || cancel.load(Ordering::Relaxed);
    let rollback = || Ok(Counts::default().result(true));
    if cancelled() {
        return rollback();
    }
    let scoped = !roots.is_empty();
    db::prepare_media(&tx, roots)?;
    // Materialize the scope once. Never mutate a table while walking its cursor.
    if scoped {
        tx.execute_batch("CREATE TEMP TABLE targets(content_key TEXT PRIMARY KEY);
            INSERT OR IGNORE INTO targets SELECT content_key FROM scoped_paths WHERE content_key IS NOT NULL;")?;
    }
    let scope = if scoped {
        " AND content_key IN (SELECT content_key FROM targets)"
    } else {
        ""
    };
    let mut counts = Counts::default();
    let mut touched = HashSet::new();
    let mut names = HashMap::new();
    let mut changes = Vec::new();
    {
        let mut query = tx.prepare(&format!("SELECT content_key, tag, source FROM media_tags t
            WHERE source IN ('plot_tag','vlm_tag','vlm_caption','nfo')
            AND NOT EXISTS (SELECT 1 FROM media_meta m WHERE m.content_key=t.content_key AND manual_locked<>0){scope}"))?;
        let mut rows = query.query([])?;
        while let Some(r) = rows.next()? {
            if counts.scanned.is_multiple_of(2000) {
                report(format!("清洗标签 {}", counts.scanned + 1));
            }
            if cancelled() {
                return rollback();
            }
            counts.scanned += 1;
            let tag: String = r.get(1)?;
            let new = names
                .entry(tag.clone())
                .or_insert_with(|| normalize_tag(&tag));
            if *new != tag {
                changes.push((
                    r.get::<_, String>(0)?,
                    tag,
                    r.get::<_, String>(2)?,
                    new.clone(),
                ));
            }
        }
    }
    for (id, old, source, new) in changes {
        if cancelled() {
            return rollback();
        }
        if !new.is_empty() {
            tx.prepare_cached("UPDATE OR IGNORE media_tags SET tag=?1,updated_at=strftime('%Y-%m-%dT%H:%M:%S','now','localtime') WHERE content_key=?2 AND tag=?3 AND source=?4")?
                .execute(params![new,id,old,source])?;
            counts.renamed += 1;
        } else {
            counts.removed += 1;
        }
        tx.prepare_cached("DELETE FROM media_tags WHERE content_key=? AND tag=? AND source=?")?
            .execute(params![id, old, source])?;
        touched.insert(id);
    }
    let mut credits = Vec::new();
    {
        let mut query = tx.prepare(&format!(
            "SELECT content_key,actor FROM media_meta WHERE manual_locked=0 AND actor<>''{scope}"
        ))?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            if cancelled() {
                return rollback();
            }
            if let Some(new) = clean_actor(&row.get::<_, String>(1)?) {
                credits.push((row.get::<_, String>(0)?, new));
            }
        }
    }
    for (id, new) in credits {
        if cancelled() {
            return rollback();
        }
        tx.prepare_cached("UPDATE media_meta SET actor=?,updated_at=strftime('%Y-%m-%dT%H:%M:%S','now','localtime') WHERE content_key=? AND manual_locked=0")?
            .execute(params![new,id])?;
        counts.recast += 1;
        touched.insert(id);
    }
    counts.files = touched.len();
    if !touched.is_empty() {
        report(format!("更新检索索引：{} 个文件", counts.files));
        if cancelled() {
            return rollback();
        }
        db::refresh_batch_fts(&tx, touched)?;
    }
    if cancelled() {
        return rollback();
    }
    tx.commit()?;
    Ok(counts.result(false))
}
#[cfg(test)]
mod tests;
