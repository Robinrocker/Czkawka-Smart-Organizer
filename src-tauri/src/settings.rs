use crate::{config, db::ChangeCount};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    collections::HashSet,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::Mutex,
};

const KEYS: &str = "搜索API配置.json";
const VOCAB: &str = "自定义标签词库.json";
static KEY_EDIT: Mutex<()> = Mutex::new(());

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchApiStatus {
    serper_configured: bool,
    tavily_configured: bool,
    serper_count: usize,
    tavily_count: usize,
    serper_masked: String,
    tavily_masked: String,
    serper_masks: Vec<String>,
    tavily_masks: Vec<String>,
    config_path: String,
}

#[derive(Serialize, Deserialize)]
pub struct TagVocabEntry {
    tag: String,
    #[serde(default)]
    prompt: String,
    #[serde(default)]
    category: String,
}

pub fn records() -> Result<PathBuf, String> {
    let dir = PathBuf::from(config::load()?.engine_dir);
    if !dir.is_absolute() || !dir.is_dir() {
        return Err("请先配置有效的引擎目录".into());
    }
    Ok(dir.join("整理记录"))
}

fn read_json(path: &Path, missing: Value) -> Result<Value, String> {
    let bytes = match fs::read(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(missing),
        other => other.map_err(|e| e.to_string())?,
    };
    // Do not include any deserialized values in errors returned over IPC.
    serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))
        .map_err(|_| "配置文件 JSON 损坏，请检查后再试".into())
}

fn mask(key: &str) -> String {
    let len = key.chars().count();
    match len {
        0 => String::new(),
        1..=8 => "********".into(),
        _ => format!(
            "{}********{}",
            key.chars().take(4).collect::<String>(),
            key.chars().skip(len - 4).collect::<String>()
        ),
    }
}

fn keys(path: &Path) -> Result<Map<String, Value>, String> {
    match read_json(path, json!({}))? {
        Value::Object(data) => Ok(data),
        _ => Err("搜索 API 配置格式错误".into()),
    }
}

fn unique_keys<'a>(items: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    let mut seen = HashSet::new();
    items
        .map(str::trim)
        .filter(|key| !key.is_empty() && seen.insert(*key))
        .collect()
}

fn split_keys(input: &str) -> Vec<&str> {
    unique_keys(input.split(['\r', '\n', ',', ';']))
}

// Match Python's _split_api_keys: array entries are already separate keys.
fn configured_keys(value: Option<&Value>) -> Vec<&str> {
    match value {
        Some(Value::String(input)) => split_keys(input),
        Some(Value::Array(items)) => unique_keys(items.iter().filter_map(Value::as_str)),
        _ => Vec::new(),
    }
}

fn masked_keys(keys: &[&str]) -> String {
    match keys {
        [] => String::new(),
        [key] => mask(key),
        [first, ..] => format!("{} 等 {} 个", mask(first), keys.len()),
    }
}

fn status(path: &Path, data: &Map<String, Value>) -> SearchApiStatus {
    let serper = configured_keys(data.get("serper"));
    let tavily = configured_keys(data.get("tavily"));
    SearchApiStatus {
        serper_configured: !serper.is_empty(),
        tavily_configured: !tavily.is_empty(),
        serper_count: serper.len(),
        tavily_count: tavily.len(),
        serper_masked: masked_keys(&serper),
        tavily_masked: masked_keys(&tavily),
        serper_masks: serper.iter().map(|key| mask(key)).collect(),
        tavily_masks: tavily.iter().map(|key| mask(key)).collect(),
        config_path: path.to_string_lossy().into_owned(),
    }
}

pub fn api_status(dir: &Path) -> Result<SearchApiStatus, String> {
    let path = dir.join(KEYS);
    Ok(status(&path, &keys(&path)?))
}

#[derive(Default)]
pub struct KeyEdit {
    pub append: bool,
    pub remove_serper_index: Option<usize>,
    pub remove_tavily_index: Option<usize>,
}

pub fn save_keys(
    dir: &Path,
    serper: Option<String>,
    tavily: Option<String>,
    clear_serper: bool,
    clear_tavily: bool,
    edit: KeyEdit,
) -> Result<SearchApiStatus, String> {
    let _guard = KEY_EDIT.lock().map_err(|_| "配置锁不可用")?;
    let path = dir.join(KEYS);
    let mut data = keys(&path)?;
    for (source, value, clear, remove) in [
        ("serper", serper, clear_serper, edit.remove_serper_index),
        ("tavily", tavily, clear_tavily, edit.remove_tavily_index),
    ] {
        if clear {
            data.remove(source);
            continue;
        }
        let old = data.get(source);
        let mut items = configured_keys(old);
        let incoming = split_keys(value.as_deref().unwrap_or_default());
        let index = remove.filter(|&i| i < items.len());
        if index.is_none() && incoming.is_empty() {
            continue;
        }
        if let Some(i) = index {
            items.remove(i);
        }
        let replace = !edit.append && !incoming.is_empty();
        if replace {
            items = incoming;
        } else if !incoming.is_empty() {
            items = unique_keys(items.into_iter().chain(incoming));
        }
        if items.is_empty() {
            data.remove(source);
        } else {
            // Legacy array entries can contain delimiters. Keep them intact.
            let saved = if !replace && matches!(old, Some(Value::Array(_))) {
                json!(items)
            } else {
                Value::String(items.join("\n"))
            };
            data.insert(source.into(), saved);
        }
    }
    config::persist(&path, &data).map_err(|e| e.to_string())?;
    Ok(status(&path, &data))
}

fn clean_vocab(entries: Vec<TagVocabEntry>) -> Result<Vec<TagVocabEntry>, String> {
    let mut seen = HashSet::new();
    let mut vocab = vec![];
    let line = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    for mut entry in entries {
        entry.tag = line(&entry.tag)
            .trim_start_matches(['#', '＃'])
            .trim_matches([' ', '。', '.', '"', '\'', '“', '”'])
            .to_owned();
        if entry.tag.is_empty() || entry.tag.chars().count() > 24 {
            return Err("词库标签长度须为 1 至 24 个字符".into());
        }
        if !seen.insert(entry.tag.to_lowercase()) {
            continue;
        }
        entry.prompt = line(&entry.prompt);
        entry.category = line(&entry.category);
        if entry.prompt.is_empty() {
            entry.prompt = entry.tag.clone();
        }
        if entry.category.is_empty() {
            entry.category = "自定义".into();
        }
        vocab.push(entry);
    }
    Ok(vocab)
}

// v1 accepts a versioned object, a bare list or a tag-to-prompt mapping.
pub fn vocab(dir: &Path) -> Result<Vec<TagVocabEntry>, String> {
    let mut data = read_json(&dir.join(VOCAB), json!([]))?;
    if matches!(data.get("tags"), Some(Value::Array(_) | Value::Object(_))) {
        data = data["tags"].take();
    }
    let invalid = "标签词库文件格式不正确";
    let mut entries = vec![];
    match data {
        Value::Array(items) => {
            for item in items {
                let entry = if item.is_string() {
                    json!({"tag":item})
                } else {
                    item
                };
                entries.push(serde_json::from_value(entry).map_err(|_| invalid)?);
            }
        }
        Value::Object(map) => {
            for (tag, mut value) in map {
                if value.is_object() {
                    value["tag"] = Value::String(tag);
                } else {
                    value = json!({"tag":tag,"prompt":value});
                }
                entries.push(serde_json::from_value(value).map_err(|_| invalid)?);
            }
        }
        _ => return Err(invalid.into()),
    }
    clean_vocab(entries)
}

pub fn save_vocab(dir: &Path, entries: Vec<TagVocabEntry>) -> Result<ChangeCount, String> {
    let tags = clean_vocab(entries)?;
    config::persist(&dir.join(VOCAB), &json!({"version":1,"tags":tags}))
        .map_err(|e| e.to_string())?;
    Ok(ChangeCount {
        changed: tags.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_round_trip_and_redaction() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("整理记录");
        assert!(!api_status(&dir).unwrap().serper_configured);
        let s = save_keys(
            &dir,
            Some(" abcd-fixture-1234 ".into()),
            Some("短模拟".into()),
            false,
            false,
            KeyEdit::default(),
        )
        .unwrap();
        let value = serde_json::to_value(s).unwrap();
        assert_eq!(value["serperMasked"], "abcd********1234");
        assert_eq!(value["tavilyMasked"], "********");
        assert!(!value.to_string().contains("fixture"));
        assert!(!value.to_string().contains("短模拟"));
        save_keys(
            &dir,
            Some("  ".into()),
            None,
            false,
            true,
            KeyEdit::default(),
        )
        .unwrap();
        assert_eq!(
            read_json(&dir.join(KEYS), Value::Null).unwrap(),
            json!({"serper":"abcd-fixture-1234"})
        );
        let s = api_status(&dir).unwrap();
        assert!(s.serper_configured && !s.tavily_configured);
        fs::write(dir.join(KEYS), "{").unwrap();
        assert!(save_keys(&dir, None, None, true, true, KeyEdit::default()).is_err());
        assert_eq!(fs::read_to_string(dir.join(KEYS)).unwrap(), "{");
    }

    #[test]
    fn multiple_keys_preserve_order_and_mask_each_key() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let path = dir.join(KEYS);
        let original = json!({
            "serper": ["  ", " abcd-fixture-1234 ", "another", "abcd-fixture-1234"],
            "tavily": " short, short; second\r\n third \rsecond",
            "other": true
        });
        fs::write(&path, original.to_string()).unwrap();
        let status = serde_json::to_value(api_status(dir).unwrap()).unwrap();
        assert_eq!(status["serperCount"], 2);
        assert_eq!(status["tavilyCount"], 3);
        assert_eq!(status["serperMasked"], "abcd********1234 等 2 个");
        assert_eq!(status["tavilyMasked"], "******** 等 3 个");
        assert_eq!(
            status["serperMasks"],
            json!(["abcd********1234", "********"])
        );
        assert_eq!(
            status["tavilyMasks"],
            json!(["********", "********", "********"])
        );
        for secret in ["fixture", "another", "short", "second", "third"] {
            assert!(!status.to_string().contains(secret));
        }

        let saved = save_keys(
            dir,
            Some(" A, B; A\r\n a\rB ".into()),
            Some(" one;two, one ".into()),
            false,
            false,
            KeyEdit::default(),
        )
        .unwrap();
        assert_eq!((saved.serper_count, saved.tavily_count), (3, 2));
        assert_eq!(
            read_json(&path, Value::Null).unwrap(),
            json!({
                "serper": "A\nB\na", "tavily": "one\ntwo", "other": true
            })
        );
        assert_eq!(
            serde_json::to_value(api_status(dir).unwrap()).unwrap(),
            serde_json::to_value(saved).unwrap()
        );

        let cleared = save_keys(
            dir,
            Some(" ,;\n ".into()),
            Some("ignored".into()),
            false,
            true,
            KeyEdit::default(),
        )
        .unwrap();
        assert_eq!((cleared.serper_count, cleared.tavily_count), (3, 0));
        assert!(!cleared.tavily_configured && cleared.tavily_masked.is_empty());
    }

    #[test]
    fn append_keys_deduplicates_across_old_and_new_entries() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join(KEYS);
        fs::write(&path, r#"{"serper":"A,B","tavily":["X,Y","Z"]}"#).unwrap();
        let saved = save_keys(
            tmp.path(),
            Some(" B;C;A;C;D ".into()),
            Some("Z;W;W".into()),
            false,
            false,
            KeyEdit {
                append: true,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!((saved.serper_count, saved.tavily_count), (4, 3));
        assert_eq!(
            read_json(&path, Value::Null).unwrap(),
            json!({"serper":"A\nB\nC\nD","tavily":["X,Y","Z","W"]})
        );
    }

    #[test]
    fn remove_keys_uses_mask_indices_and_ignores_out_of_range() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join(KEYS);
        fs::write(&path, r#"{"serper":"A,A,B,C","tavily":"X,Y","other":true}"#).unwrap();
        let remove = |s, t| {
            save_keys(
                tmp.path(),
                None,
                None,
                false,
                false,
                KeyEdit {
                    remove_serper_index: Some(s),
                    remove_tavily_index: Some(t),
                    ..Default::default()
                },
            )
            .unwrap()
        };
        remove(1, 0);
        assert_eq!(
            read_json(&path, Value::Null).unwrap(),
            json!({"serper":"A\nC","tavily":"Y","other":true})
        );
        let saved = remove(2, 0);
        assert!(saved.tavily_masks.is_empty() && !saved.tavily_configured);
        assert_eq!(
            read_json(&path, Value::Null).unwrap(),
            json!({"serper":"A\nC","other":true})
        );
    }

    #[test]
    fn vocab_round_trip_and_legacy_formats() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        assert!(vocab(dir).unwrap().is_empty());
        fs::write(dir.join(VOCAB), r#"{"猫":"cat"}"#).unwrap();
        assert_eq!(vocab(dir).unwrap()[0].prompt, "cat");
        fs::write(
            dir.join(VOCAB),
            r#"["猫",{"tag":"夜","prompt":"night","category":"景物"}]"#,
        )
        .unwrap();
        assert_eq!(save_vocab(dir, vocab(dir).unwrap()).unwrap().changed, 2);
        let saved = vocab(dir).unwrap();
        assert_eq!(saved[0].prompt, "猫");
        assert_eq!(saved[1].category, "景物");
        assert_eq!(
            read_json(&dir.join(VOCAB), Value::Null).unwrap()["tags"][1]["prompt"],
            "night"
        );
    }
}
