use super::*;
use aho_corasick::AhoCorasick;
use std::collections::HashMap;

#[cfg(test)]
mod tests;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FacePersonStat {
    person_id: i64,
    name: String,
    file_count: usize,
    face_count: usize,
    cover_face_id: Option<i64>,
    cover_thumb_path: String,
    rating: i32,
    birth_year: Option<i32>,
    height_cm: Option<i32>,
    bust_cm: Option<i32>,
    waist_cm: Option<i32>,
    hip_cm: Option<i32>,
    cup: String,
    profile_note: String,
    profile_locked: bool,
    weight_kg: Option<i32>,
    profile_tags: Vec<String>,
}

const PROFILE_COLUMNS: &[(&str, &str)] = &[
    ("birth_year", "INTEGER"),
    ("height_cm", "INTEGER"),
    ("bust_cm", "INTEGER"),
    ("waist_cm", "INTEGER"),
    ("hip_cm", "INTEGER"),
    ("cup", "TEXT NOT NULL DEFAULT ''"),
    ("profile_note", "TEXT NOT NULL DEFAULT ''"),
    ("profile_locked", "INTEGER NOT NULL DEFAULT 0"),
    ("weight_kg", "INTEGER"),
    ("profile_tags", "TEXT NOT NULL DEFAULT ''"),
];

fn profile_tags(raw: &str) -> Vec<String> {
    clean_tags(raw.split([',', '、', '，']).map(str::to_owned).collect())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePersonProfileRequest {
    person_id: i64,
    #[serde(default, deserialize_with = "patch_field")]
    birth_year: Option<Option<i32>>,
    #[serde(default, deserialize_with = "patch_field")]
    height_cm: Option<Option<i32>>,
    #[serde(default, deserialize_with = "patch_field")]
    weight_kg: Option<Option<i32>>,
    #[serde(default, deserialize_with = "patch_field")]
    bust_cm: Option<Option<i32>>,
    #[serde(default, deserialize_with = "patch_field")]
    waist_cm: Option<Option<i32>>,
    #[serde(default, deserialize_with = "patch_field")]
    hip_cm: Option<Option<i32>>,
    #[serde(default, deserialize_with = "patch_field")]
    cup: Option<Option<String>>,
    #[serde(default, deserialize_with = "patch_field")]
    profile_note: Option<Option<String>>,
    profile_tags: Option<Vec<String>>,
    profile_locked: Option<bool>,
}

pub fn set_person_rating(path: &str, person_id: i64, rating: i32) -> Result<ChangeCount, String> {
    validate_rating(rating)?;
    write(path, |tx| {
        ensure_rating(tx, "face_persons")?;
        let changed = tx.execute(
            "UPDATE face_persons SET rating=?2 WHERE person_id=?1 AND merged_into IS NULL AND rating IS NOT ?2",
            params![person_id, rating],
        )?;
        Ok(ChangeCount { changed })
    })
}

pub fn update_person_profile(
    path: &str,
    req: UpdatePersonProfileRequest,
) -> Result<ChangeCount, String> {
    use rusqlite::types::Value;
    if let Some(Some(kg)) = req.weight_kg {
        if !(35..=120).contains(&kg) {
            return Err("体重（weightKg）须在 35 至 120 千克之间".into());
        }
    }
    let mut changes = Vec::new();
    for (field, patch) in [
        ("birth_year", req.birth_year),
        ("height_cm", req.height_cm),
        ("weight_kg", req.weight_kg),
        ("bust_cm", req.bust_cm),
        ("waist_cm", req.waist_cm),
        ("hip_cm", req.hip_cm),
    ] {
        if let Some(value) = patch {
            changes.push((field, Value::from(value)));
        }
    }
    for (field, patch) in [("cup", req.cup), ("profile_note", req.profile_note)] {
        if let Some(value) = patch {
            changes.push((field, Value::Text(value.unwrap_or_default())));
        }
    }
    if let Some(tags) = req.profile_tags {
        let mut tags = profile_tags(&tags.join(","));
        tags.truncate(10);
        changes.push(("profile_tags", Value::Text(tags.join(","))));
    }
    if changes.is_empty() && req.profile_locked.is_none() {
        return Ok(ChangeCount { changed: 0 });
    }
    changes.push((
        "profile_locked",
        Value::from(req.profile_locked.unwrap_or(true)),
    ));
    write(path, |tx| {
        let existing = columns(tx, "face_persons")?;
        for &(name, definition) in PROFILE_COLUMNS {
            if !existing.contains(name) {
                tx.execute_batch(&format!(
                    "ALTER TABLE face_persons ADD COLUMN {name} {definition}"
                ))?;
            }
        }
        ensure_rating(tx, "face_persons")?;
        let mut assignments = Vec::new();
        let mut differences = Vec::new();
        for (index, (name, _)) in changes.iter().enumerate() {
            let param = index + 2;
            assignments.push(format!("{name}=?{param}"));
            differences.push(format!("{name} IS NOT ?{param}"));
        }
        let sql = format!(
            "UPDATE face_persons SET {} WHERE person_id=?1 AND merged_into IS NULL AND ({})",
            assignments.join(","),
            differences.join(" OR ")
        );
        let params = std::iter::once(Value::from(req.person_id))
            .chain(changes.into_iter().map(|(_, val)| val));
        let changed = tx.execute(&sql, params_from_iter(params))?;
        Ok(ChangeCount { changed })
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceSample {
    face_id: i64,
    content_key: String,
    full_path: String,
    name: String,
    frame_sec: f64,
    det_score: f64,
    quality: Option<f64>,
    gender: Option<i32>,
    thumb_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitResult {
    person_id: i64,
    moved_faces: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceHit {
    pub content_key: String,
    pub similarity: f64,
    frame_sec: f64,
    thumb_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceSearchMatch {
    item: MediaItem,
    similarity: f64,
    frame_sec: f64,
    thumb_path: String,
}

#[derive(Serialize)]
pub struct FaceSearchResult {
    pub ok: bool,
    pub matches: Vec<FaceSearchMatch>,
    pub error: Option<String>,
}

fn face_read(path: &str, roots: Vec<String>) -> Result<Option<Connection>, String> {
    if !Path::new(path).is_file() {
        return Ok(None);
    }
    let conn = read(path, roots).map_err(message)?;
    Ok((has(&conn, "face_persons").map_err(message)?
        && has(&conn, "face_embeddings").map_err(message)?)
    .then_some(conn))
}

fn face_order(columns: &HashSet<String>) -> &'static str {
    if columns.contains("quality") {
        "f.quality DESC, f.det_score DESC, f.face_id"
    } else {
        "f.det_score DESC, f.face_id"
    }
}

// Keep the wall and detail view on the same name set, including older indexes
// that have never merged a person and have no alias table.
fn person_names(conn: &Connection) -> rusqlite::Result<String> {
    let aliases = if has(conn, "face_person_aliases")? {
        "UNION ALL SELECT p.person_id,trim(a.alias) FROM face_persons p
         JOIN face_person_aliases a USING(person_id)
         WHERE p.merged_into IS NULL AND trim(p.name)<>'' AND trim(a.alias)<>''"
    } else {
        ""
    };
    Ok(format!(
        "SELECT person_id,trim(name) name FROM face_persons
         WHERE merged_into IS NULL AND trim(name)<>'' {aliases}"
    ))
}

// Check all in-scope copies before scoped_media picks a single display path.
// The outer queries restrict to real media and deduplicate by content_key.
const NAMED_WORKS: &str = "
    SELECT j.value AS person_id, p.content_key
    FROM scoped_paths p LEFT JOIN media_meta m USING(content_key)
    CROSS JOIN json_each(matching_people(p.path,m.actor)) j";

fn register_name_matches(conn: &Connection, person_id: Option<i64>) -> Result<(), String> {
    let names = person_names(conn).map_err(message)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT person_id,name FROM ({names}) WHERE ?1 IS NULL OR person_id=?1"
        ))
        .map_err(message)?;
    let mut rows = stmt.query([person_id]).map_err(message)?;
    let mut index = HashMap::<String, Vec<i64>>::new();
    while let Some(row) = rows.next().map_err(message)? {
        let name = fold_zh_name(&row.get::<_, String>(1).map_err(message)?);
        if !name.is_empty() {
            index
                .entry(name)
                .or_default()
                .push(row.get(0).map_err(message)?);
        }
    }
    // One pass over each filename, even on a wall with thousands of aliases.
    // Overlapping matches preserve both people when one name contains another.
    let filenames = AhoCorasick::new(index.keys().filter(|s| s.chars().nth(1).is_some()))
        .map_err(|e| format!("人物名匹配失败：{e}"))?;
    conn.create_scalar_function(
        "matching_people",
        2,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        move |ctx| {
            if index.is_empty() {
                return Ok(None);
            }
            let path = ctx.get::<String>(0)?;
            let credits = ctx.get::<Option<String>>(1)?.unwrap_or_default();
            let mut parts = path.rsplit(['/', '\\']);
            let filename = parts.next().unwrap_or_default();
            let stem = filename.rsplit_once('.').map_or(filename, |(s, _)| s);
            let stem = fold_zh_name(stem);
            let mut ids = HashSet::<i64>::new();
            for part in parts.chain(actors(&credits)) {
                if let Some(matches) = index.get(&fold_zh_name(part)) {
                    ids.extend(matches);
                }
            }
            for hit in filenames.find_overlapping_iter(&stem) {
                ids.extend(&index[&stem[hit.start()..hit.end()]]);
            }
            Ok((!ids.is_empty()).then(|| serde_json::json!(ids).to_string()))
        },
    )
    .map_err(message)
}

pub fn list_face_persons(
    path: &str,
    roots: Vec<String>,
    query: Option<String>,
) -> Result<Vec<FacePersonStat>, String> {
    let Some(conn) = face_read(path, roots)? else {
        return Ok(vec![]);
    };
    register_name_matches(&conn, None)?;
    conn.create_scalar_function(
        "fold_zh_name",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| Ok(fold_zh_name(&ctx.get::<String>(0)?)),
    )
    .map_err(message)?;
    let order = face_order(&columns(&conn, "face_embeddings").map_err(message)?);
    let available = columns(&conn, "face_persons").map_err(message)?;
    let fields = std::iter::once("rating")
        .chain(PROFILE_COLUMNS.iter().map(|(name, _)| *name))
        .map(|name| {
            if available.contains(name) {
                format!("p.{name}")
            } else {
                "NULL".into()
            }
        })
        .collect::<Vec<_>>()
        .join(",");
    let mut stmt = conn
        .prepare(&format!(
            "
        WITH people AS (
          SELECT * FROM face_persons
          WHERE merged_into IS NULL AND instr(fold_zh_name(coalesce(name,'')),?1)>0
        ), media AS MATERIALIZED (
          SELECT content_key FROM scoped_media WHERE kind IN ('image','video')
            AND content_key NOT GLOB 'web_avatar:*'
        ), visible AS (
          SELECT p.person_id,f.face_id,f.content_key,f.thumb_path,
                 row_number() OVER (PARTITION BY p.person_id ORDER BY
                     (p.cover_face_id=f.face_id) DESC, {order}) AS pos
          FROM people p JOIN face_embeddings f USING(person_id)
          JOIN media m USING(content_key)
        ), works AS (
          SELECT person_id,content_key FROM visible
          UNION
          SELECT n.person_id,n.content_key FROM ({NAMED_WORKS}) n JOIN media USING(content_key)
        ), files AS (
          SELECT person_id,count(*) AS total FROM works GROUP BY person_id
        ), samples AS (
          SELECT person_id,count(*) AS faces,
                 max(face_id) FILTER(WHERE pos=1) AS best_id, max(thumb_path) FILTER(WHERE pos=1) AS best_path
          FROM visible GROUP BY person_id
        )
        SELECT p.person_id,p.name,coalesce(w.total,0),coalesce(s.faces,0),
               coalesce(a.face_id,s.best_id),coalesce(a.thumb_path,s.best_path,''),{fields}
        FROM people p LEFT JOIN files w USING(person_id) LEFT JOIN samples s USING(person_id)
        LEFT JOIN face_embeddings a ON a.face_id=p.cover_face_id AND a.person_id=p.person_id
          AND a.content_key GLOB 'web_avatar:*' AND a.frame_sec=-1
        WHERE w.total IS NOT NULL OR (
          trim(p.name)<>'' AND p.cover_face_id IS NOT NULL AND (
            a.face_id IS NOT NULL OR NOT EXISTS (
              SELECT 1 FROM face_embeddings f WHERE f.person_id=p.person_id
                AND f.content_key NOT GLOB 'web_avatar:*'
            )
          )
        )
        ORDER BY 3 DESC,4 DESC,1"
        ))
        .map_err(message)?;
    let rows = stmt
        .query_map([fold_zh_name(&query.unwrap_or_default())], |r| {
            Ok(FacePersonStat {
                person_id: r.get(0)?,
                name: r.get(1)?,
                file_count: r.get(2)?,
                face_count: r.get(3)?,
                cover_face_id: r.get(4)?,
                cover_thumb_path: r.get(5)?,
                rating: r.get::<_, Option<i32>>(6)?.unwrap_or_default(),
                birth_year: r.get(7)?,
                height_cm: r.get(8)?,
                bust_cm: r.get(9)?,
                waist_cm: r.get(10)?,
                hip_cm: r.get(11)?,
                cup: r.get::<_, Option<String>>(12)?.unwrap_or_default(),
                profile_note: r.get::<_, Option<String>>(13)?.unwrap_or_default(),
                profile_locked: r.get::<_, Option<bool>>(14)?.unwrap_or_default(),
                weight_kg: r.get(15)?,
                profile_tags: profile_tags(&r.get::<_, Option<String>>(16)?.unwrap_or_default()),
            })
        })
        .map_err(message)?;
    rows.collect::<rusqlite::Result<_>>().map_err(message)
}

pub fn list_person_media(
    path: &str,
    person_id: i64,
    roots: Vec<String>,
    limit: Option<usize>,
    offset: Option<usize>,
) -> Result<MediaSearchResult, String> {
    let Some(conn) = face_read(path, roots)? else {
        return Ok(Default::default());
    };
    register_name_matches(&conn, Some(person_id))?;
    media_page(
        Query {
            conn,
            filter: format!(
                "l.kind IN ('image','video') AND l.content_key NOT GLOB 'web_avatar:*'
                AND l.content_key IN
                 (SELECT content_key FROM face_embeddings JOIN face_persons USING(person_id)
                  WHERE person_id=?1 AND merged_into IS NULL
                  UNION SELECT content_key FROM ({NAMED_WORKS}))"
            ),
            args: vec![person_id.to_string()],
            order: "l.path COLLATE NOCASE,l.content_key".into(),
        },
        limit.unwrap_or(i64::MAX as usize),
        offset.unwrap_or(0),
    )
}

pub fn list_person_faces(
    path: &str,
    person_id: i64,
    limit: Option<usize>,
) -> Result<Vec<FaceSample>, String> {
    let Some(conn) = face_read(path, vec![])? else {
        return Ok(vec![]);
    };
    let fields = columns(&conn, "face_embeddings").map_err(message)?;
    let order = face_order(&fields);
    let quality = if fields.contains("quality") {
        "f.quality"
    } else {
        "NULL"
    };
    let gender = if fields.contains("gender") {
        "f.gender"
    } else {
        "NULL"
    };
    let mut stmt = conn.prepare(&format!("
        SELECT f.face_id,f.content_key,m.path,basename(m.path),f.frame_sec,f.det_score,f.thumb_path,{quality},{gender}
        FROM face_embeddings f JOIN face_persons p USING(person_id) JOIN scoped_media m USING(content_key)
        WHERE p.person_id=?1 AND p.merged_into IS NULL AND m.kind IN ('image','video')
          AND f.content_key NOT GLOB 'web_avatar:*'
        ORDER BY {order} LIMIT ?2")).map_err(message)?;
    let rows = stmt
        .query_map(
            params![person_id, limit.unwrap_or(i64::MAX as usize)],
            |r| {
                Ok(FaceSample {
                    face_id: r.get(0)?,
                    content_key: r.get(1)?,
                    full_path: r.get(2)?,
                    name: r.get(3)?,
                    frame_sec: r.get(4)?,
                    det_score: r.get(5)?,
                    thumb_path: r.get(6)?,
                    quality: r.get(7)?,
                    gender: r.get(8)?,
                })
            },
        )
        .map_err(message)?;
    rows.collect::<rusqlite::Result<_>>().map_err(message)
}

pub fn searchable(path: &str) -> Result<bool, String> {
    if !Path::new(path).is_file() {
        return Ok(false);
    }
    let conn =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(message)?;
    Ok(has(&conn, "face_embeddings").map_err(message)?
        && conn
            .query_row("SELECT EXISTS(SELECT 1 FROM face_embeddings)", [], |r| {
                r.get(0)
            })
            .map_err(message)?)
}

pub fn hydrate(
    path: &str,
    roots: Vec<String>,
    mut hits: Vec<FaceHit>,
) -> Result<Vec<FaceSearchMatch>, String> {
    if hits.is_empty() || !Path::new(path).is_file() {
        return Ok(vec![]);
    }
    hits.sort_by(|a, b| b.similarity.total_cmp(&a.similarity));
    let mut q = query(path, SearchParams::for_roots(roots, false))?;
    // One parameter even for large result sets. Recheck the scope against the current snapshot.
    q.filter
        .push_str(" AND l.content_key IN (SELECT value FROM json_each(?))");
    q.args.push(
        serde_json::to_string(&hits.iter().map(|h| &h.content_key).collect::<Vec<_>>())
            .map_err(|e| e.to_string())?,
    );
    let mut items: HashMap<_, _> = media_page(q, hits.len(), 0)?
        .items
        .into_iter()
        .map(|item| (item.content_key.clone(), item))
        .collect();
    Ok(hits
        .into_iter()
        .filter_map(|h| {
            Some(FaceSearchMatch {
                item: items.remove(&h.content_key)?,
                similarity: h.similarity,
                frame_sec: h.frame_sec,
                thumb_path: h.thumb_path,
            })
        })
        .collect())
}

fn materialize_person_media(tx: &Connection, person_id: i64) -> rusqlite::Result<()> {
    // A scanned file may not have been tagged yet. Preserve all pre-existing metadata.
    tx.execute(
        "INSERT INTO media_meta(content_key,full_path,rel_path,file_type,updated_at)
         SELECT content_key,path,basename(path),CASE kind_of(path,NULL) WHEN 'image' THEN '图片' ELSE '视频' END,
                strftime('%Y-%m-%dT%H:%M:%S','now','localtime')
         FROM (SELECT content_key,min(path) path FROM content_files
               WHERE path<>'' AND content_key<>'' AND content_key IN
                 (SELECT content_key FROM face_embeddings WHERE person_id=?1 AND content_key NOT GLOB 'web_avatar:*')
               GROUP BY content_key)
         WHERE kind_of(path,NULL) IN ('image','video')
         ON CONFLICT(content_key) DO NOTHING",
        [person_id],
    )?;
    Ok(())
}

pub fn rename_face_person(
    path: &str,
    person_id: i64,
    name: String,
    sync: bool,
) -> Result<ChangeCount, String> {
    let name = name.trim();
    write(path, |tx| {
        let old: String = tx.query_row(
            "SELECT name FROM face_persons WHERE person_id=? AND merged_into IS NULL",
            [person_id],
            |r| r.get(0),
        )?;
        let changed = tx.execute(
            "UPDATE face_persons SET name=?1,updated_at=strftime('%Y-%m-%dT%H:%M:%S','now','localtime')
             WHERE person_id=?2 AND name<>?1",
            params![name,person_id],
        )?;
        if sync && !name.is_empty() {
            tx.execute_batch(include_str!("../schema.sql"))?;
            library_views(tx, vec![])?;
            materialize_person_media(tx, person_id)?;
            let mut stmt = tx.prepare(
                "UPDATE media_meta SET actor=?1,updated_at=strftime('%Y-%m-%dT%H:%M:%S','now','localtime')
                 WHERE content_key IN (SELECT content_key FROM face_embeddings WHERE person_id=?2)
                   AND (NOT present(actor) OR actor=?3) AND actor IS NOT ?1
                 RETURNING content_key",
            )?;
            let keys = stmt
                .query_map(params![name, person_id, old], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            refresh_keys(tx, keys)?;
        }
        Ok(ChangeCount { changed })
    })
}

pub fn clear_auto_tags(path: &str, roots: Vec<String>) -> Result<ChangeCount, String> {
    if roots.iter().any(|r| r.trim().is_empty()) {
        return Err("目录范围无效".into());
    }
    if !Path::new(path).is_file() {
        return Ok(ChangeCount { changed: 0 });
    }
    write(path, |tx| {
        if !has(tx, "media_tags")? {
            return Ok(ChangeCount { changed: 0 });
        }
        let scoped = !roots.is_empty();
        library_views(tx, roots)?;
        let mut sql = "DELETE FROM media_tags WHERE source='embed_auto'".to_string();
        if scoped {
            sql.push_str(" AND content_key IN (SELECT content_key FROM scoped_media)");
        }
        sql.push_str(" RETURNING content_key");
        let mut stmt = tx.prepare(&sql)?;
        let keys = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let changed = keys.len();
        if changed > 0 && has(tx, "media_fts")? {
            refresh_keys(tx, keys.into_iter().collect())?;
        }
        Ok(ChangeCount { changed })
    })
}

pub fn export_person_face_for_lookup(
    config: &crate::config::AppConfig,
    person_id: i64,
    temp: &Path,
) -> Result<std::path::PathBuf, String> {
    use std::{fs, io::Write};
    if person_id <= 0 {
        return Err("人物 ID 必须为正整数".into());
    }
    let db = Path::new(&config.db_path);
    let conn =
        Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(message)?;
    let raw: String = conn
        .query_row(
            "SELECT f.thumb_path FROM face_persons p JOIN face_embeddings f
         ON f.face_id=p.cover_face_id AND f.person_id=p.person_id
         WHERE p.person_id=?1 AND p.merged_into IS NULL",
            [person_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(message)?
        .ok_or("该人物没有可导出的封面")?;
    let source = Path::new(&raw);
    #[cfg(windows)]
    if !matches!(source.components().next(), Some(std::path::Component::Prefix(prefix))
        if matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    {
        return Err("封面必须位于本地磁盘".into());
    }
    let is_jpeg = |p: &Path| {
        p.extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("jpg") || ext.eq_ignore_ascii_case("jpeg"))
    };
    if !source.is_absolute()
        || !is_jpeg(source)
        || source.components().any(|c| {
            matches!(c, std::path::Component::ParentDir)
                || matches!(c, std::path::Component::Normal(s) if s.to_string_lossy().contains(':'))
        })
    {
        return Err("封面路径无效".into());
    }
    let roots = [
        db.parent().ok_or("索引路径无效")?.to_path_buf(),
        Path::new(&config.engine_dir).join("整理记录"),
    ];
    // Check the raw path before resolving it, then read only the validated canonical path.
    let source = roots
        .iter()
        .filter(|root| root.is_absolute())
        .find_map(|root| {
            if !source.starts_with(root.join("人脸头像")) {
                return None;
            }
            let base = root.canonicalize().ok()?.join("人脸头像");
            let file = source.canonicalize().ok()?;
            (file.starts_with(base) && is_jpeg(&file)).then_some(file)
        })
        .ok_or("找不到受控人脸头像目录中的封面")?;
    let io_error = |e: std::io::Error| e.to_string();
    let meta = fs::metadata(&source).map_err(io_error)?;
    if !meta.is_file() || meta.len() > 8 * 1024 * 1024 {
        return Err("封面文件无效或过大".into());
    }
    let data = fs::read(source).map_err(io_error)?;
    image::load_from_memory_with_format(&data, image::ImageFormat::Jpeg)
        .map_err(|_| "封面不是有效的 JPEG 图片")?;
    let dir = temp.join("czkawka_face_lookup");
    fs::create_dir_all(&dir).map_err(io_error)?;
    if dir.canonicalize().map_err(io_error)?
        != temp
            .canonicalize()
            .map_err(io_error)?
            .join("czkawka_face_lookup")
    {
        return Err("导出目录被重定向".into());
    }
    let target = dir.join(format!("person_{person_id}.jpg"));
    // Replace the directory entry atomically, without truncating a linked file.
    let mut staging = tempfile::NamedTempFile::new_in(&dir).map_err(io_error)?;
    staging.write_all(&data).map_err(io_error)?;
    staging.persist(&target).map_err(|e| e.error.to_string())?;
    Ok(target)
}

fn ensure_cover_lock(tx: &Connection) -> rusqlite::Result<()> {
    if !columns(tx, "face_persons")?.contains("cover_locked") {
        tx.execute_batch(
            "ALTER TABLE face_persons ADD COLUMN cover_locked INTEGER NOT NULL DEFAULT 0",
        )?;
    }
    Ok(())
}

pub fn set_face_person_cover(
    path: &str,
    person_id: i64,
    face_id: i64,
) -> Result<ChangeCount, String> {
    write(path, |tx| {
        ensure_cover_lock(tx)?;
        let changed = tx.execute(
            "UPDATE face_persons SET cover_face_id=?2,cover_locked=1,
                    updated_at=strftime('%Y-%m-%dT%H:%M:%S','now','localtime')
             WHERE person_id=?1 AND merged_into IS NULL
               AND EXISTS(SELECT 1 FROM face_embeddings WHERE person_id=?1 AND face_id=?2)",
            params![person_id, face_id],
        )?;
        if changed == 0 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        Ok(ChangeCount { changed })
    })
}

fn remove_person_actor(tx: &Connection, id: i64, name: &str) -> rusqlite::Result<usize> {
    tx.execute_batch(include_str!("../schema.sql"))?;
    ensure_edit_columns(tx)?;
    library_views(tx, vec![])?;
    let mut stmt = tx.prepare(
        "SELECT content_key,actor FROM media_meta
         WHERE coalesce(manual_locked,0)=0 AND has_actor(actor,?2)
           AND content_key IN (SELECT content_key FROM face_embeddings
               WHERE person_id=?1 AND content_key NOT GLOB 'web_avatar:*')",
    )?;
    let rows = stmt
        .query_map(params![id, name], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut update = tx.prepare(
        "UPDATE media_meta SET actor=?1,updated_at=strftime('%Y-%m-%dT%H:%M:%S','now','localtime')
         WHERE content_key=?2 AND coalesce(manual_locked,0)=0",
    )?;
    let mut changed = 0;
    for (key, raw) in rows {
        let remaining = actors(&raw).filter(|a| *a != name).collect::<Vec<_>>();
        changed += update.execute(params![remaining.join("、"), key])?;
        refresh_metadata_fts(tx, &key)?;
    }
    Ok(changed)
}

fn delete_person_row(tx: &Connection, id: i64) -> rusqlite::Result<usize> {
    let mut changed = 0;
    if has(tx, "face_person_aliases")? {
        changed += tx.execute("DELETE FROM face_person_aliases WHERE person_id=?", [id])?;
    }
    changed += tx.execute("DELETE FROM face_persons WHERE person_id=?", [id])?;
    Ok(changed)
}

pub fn delete_face_person(
    path: &str,
    person_id: i64,
    ignore_dir: Option<bool>,
) -> Result<ChangeCount, String> {
    write(path, |tx| {
        let name: String = tx.query_row(
            "SELECT coalesce(name,'') FROM face_persons WHERE person_id=? AND merged_into IS NULL",
            [person_id],
            |row| row.get(0),
        )?;
        let name = name.trim();
        let mut changed = 0;
        if !name.is_empty() {
            if ignore_dir.unwrap_or(false) {
                tx.execute_batch(
                    "CREATE TABLE IF NOT EXISTS face_ignored_dirs (
                        dir_name TEXT PRIMARY KEY, created_at REAL NOT NULL DEFAULT 0
                    )",
                )?;
                changed += tx.execute(
                    "INSERT INTO face_ignored_dirs(dir_name,created_at) VALUES(?,unixepoch('now'))
                     ON CONFLICT(dir_name) DO NOTHING",
                    [name],
                )?;
            }
            if has(tx, "media_meta")? {
                changed += remove_person_actor(tx, person_id, name)?;
            }
        }
        // Ownership follows person_id, including portraits transferred by a merge.
        changed += tx.execute("DELETE FROM face_embeddings WHERE person_id=?", [person_id])?;
        changed += delete_person_row(tx, person_id)?;
        Ok(ChangeCount { changed })
    })
}

pub fn delete_face_samples(path: &str, face_ids: Vec<i64>) -> Result<ChangeCount, String> {
    if face_ids.is_empty() {
        return Err("请先选择人脸".into());
    }
    let list = serde_json::to_string(&face_ids).map_err(|e| e.to_string())?;
    write(path, |tx| {
        let mut stmt = tx.prepare(
            "DELETE FROM face_embeddings WHERE face_id IN (SELECT value FROM json_each(?))
             AND content_key NOT GLOB 'web_avatar:*' RETURNING person_id,content_key",
        )?;
        let mut people = HashSet::new();
        let mut keys = HashSet::new();
        let mut changed = 0;
        for row in stmt.query_map([list], |row| {
            Ok((row.get::<_, Option<i64>>(0)?, row.get::<_, String>(1)?))
        })? {
            let (owner, key) = row?;
            keys.insert(key);
            if let Some(id) = owner {
                people.insert(id);
            }
            changed += 1;
        }
        // Unassigned samples also count. Reset only the last deletion for a
        // content key, in the same transaction as the cover repairs.
        let keys = serde_json::json!(keys).to_string();
        for table in ["face_scanned", "face_scanned_files"] {
            if columns(tx, table)?.contains("content_key") {
                tx.execute(
                    &format!(
                        "DELETE FROM {table} WHERE content_key IN (SELECT value FROM json_each(?))
                              AND NOT EXISTS(SELECT 1 FROM face_embeddings f
                                             WHERE f.content_key={table}.content_key)"
                    ),
                    [&keys],
                )?;
            }
        }
        if people.is_empty() {
            return Ok(ChangeCount { changed });
        }
        ensure_cover_lock(tx)?;
        let order = face_order(&columns(tx, "face_embeddings")?);
        let mut repair = tx.prepare(&cover_update(
            &format!("(f.content_key GLOB 'web_avatar:*'), {order}"),
            "person_id=?1 AND merged_into IS NULL",
        ))?;
        let mut empty_unnamed = tx.prepare(
            "SELECT EXISTS(SELECT 1 FROM face_persons WHERE person_id=?1
             AND merged_into IS NULL AND trim(coalesce(name,''))=''
             AND NOT EXISTS(SELECT 1 FROM face_embeddings WHERE person_id=?1
                            AND content_key NOT GLOB 'web_avatar:*'))",
        )?;
        for id in people {
            if empty_unnamed.query_row([id], |row| row.get::<_, bool>(0))? {
                // Keep the portrait row without a dangling owner after removing the empty group.
                tx.execute(
                    "UPDATE face_embeddings SET person_id=NULL
                     WHERE person_id=? AND content_key GLOB 'web_avatar:*'",
                    [id],
                )?;
                delete_person_row(tx, id)?;
            } else {
                repair.execute([id])?;
            }
        }
        Ok(ChangeCount { changed })
    })
}

pub fn clear_face_data(path: &str, mode: &str) -> Result<ChangeCount, String> {
    if !matches!(mode, "all" | "non_female") {
        return Err("无效的人脸清理模式".into());
    }
    if !Path::new(path).is_file() {
        return Ok(ChangeCount { changed: 0 });
    }
    write(path, |tx| {
        if mode == "all" {
            let mut changed = 0;
            if has(tx, "face_embeddings")? {
                changed = tx.execute("DELETE FROM face_embeddings", [])?;
            }
            // v1 stores the incremental scan markers in face_scanned.
            for table in ["face_persons", "face_scanned_files", "face_scanned"] {
                if has(tx, table)? {
                    tx.execute(&format!("DELETE FROM {table}"), [])?;
                }
            }
            return Ok(ChangeCount { changed });
        }
        let fields = columns(tx, "face_embeddings")?;
        if !fields.contains("gender") {
            return Ok(ChangeCount { changed: 0 });
        }
        // Restrict repairs to affected people. Keep unknown gender and unrelated manual covers.
        tx.execute_batch(
            "CREATE TEMP TABLE affected_faces AS
             SELECT DISTINCT person_id, content_key FROM face_embeddings WHERE gender=1;
             CREATE TEMP VIEW affected_people AS
             SELECT DISTINCT person_id FROM affected_faces WHERE person_id IS NOT NULL;",
        )?;
        let changed = tx.execute("DELETE FROM face_embeddings WHERE gender=1", [])?;
        tx.execute(
            "WITH RECURSIVE gone(person_id) AS (
                 SELECT p.person_id FROM face_persons p WHERE p.person_id IN affected_people
                   AND NOT EXISTS(SELECT 1 FROM face_embeddings f WHERE f.person_id=p.person_id)
                 UNION
                 SELECT p.person_id FROM face_persons p JOIN gone g ON p.merged_into=g.person_id
                   WHERE NOT EXISTS(SELECT 1 FROM face_embeddings f WHERE f.person_id=p.person_id)
             ) DELETE FROM face_persons WHERE person_id IN gone",
            [],
        )?;
        for table in ["face_scanned", "face_scanned_files"] {
            let scan = columns(tx, table)?;
            if scan.contains("face_count") && scan.contains("content_key") {
                tx.execute(
                    &format!(
                        "UPDATE {table} SET face_count=(SELECT count(*) FROM face_embeddings f
                     WHERE f.content_key={table}.content_key)
                     WHERE content_key IN (SELECT content_key FROM affected_faces)"
                    ),
                    [],
                )?;
            }
        }
        ensure_cover_lock(tx)?;
        tx.execute(
            &cover_update(face_order(&fields), "person_id IN affected_people"),
            [],
        )?;
        Ok(ChangeCount { changed })
    })
}

fn cover_update(order: &str, condition: &str) -> String {
    format!(
        "UPDATE face_persons SET cover_locked=0,cover_face_id=(
            SELECT f.face_id FROM face_embeddings f WHERE f.person_id=face_persons.person_id
            ORDER BY {order} LIMIT 1),
            updated_at=strftime('%Y-%m-%dT%H:%M:%S','now','localtime') WHERE {condition}
            AND (cover_locked=0 OR NOT EXISTS(
                SELECT 1 FROM face_embeddings f WHERE f.person_id=face_persons.person_id
                AND f.face_id=face_persons.cover_face_id))"
    )
}

fn repair_cover(tx: &Connection, person_id: i64) -> rusqlite::Result<()> {
    ensure_cover_lock(tx)?;
    let order = face_order(&columns(tx, "face_embeddings")?);
    tx.execute(&cover_update(order, "person_id=?1"), [person_id])?;
    Ok(())
}

fn merge_actors(
    tx: &Connection,
    id: i64,
    old: &str,
    target: &str,
    updated: &mut HashSet<String>,
) -> rusqlite::Result<()> {
    materialize_person_media(tx, id)?;
    let mut stmt = tx.prepare(
        "SELECT content_key,coalesce(actor,'') FROM media_meta
         WHERE coalesce(manual_locked,0)=0 AND content_key IN
         (SELECT content_key FROM face_embeddings WHERE person_id=? AND content_key NOT GLOB 'web_avatar:*')"
    )?;
    let rows = stmt
        .query_map([id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let old_names: HashSet<_> = actors(old).collect();
    let mut update = tx.prepare_cached(
        "UPDATE media_meta SET actor=?1,updated_at=strftime('%Y-%m-%dT%H:%M:%S','now','localtime')
         WHERE content_key=?2 AND coalesce(manual_locked,0)=0",
    )?;
    for (key, raw) in rows {
        let mut seen = HashSet::new();
        let mut replaced = false;
        let names: Vec<_> = actors(&raw)
            .map(|name| {
                if old_names.contains(name) {
                    replaced = true;
                    target
                } else {
                    name
                }
            })
            .filter(|name| seen.insert(*name))
            .collect();
        let actor = if names.is_empty() {
            target.to_owned()
        } else if replaced {
            names.join("、")
        } else {
            continue;
        };
        if actor != raw {
            update.execute(params![actor, key])?;
            updated.insert(key);
        }
    }
    Ok(())
}

pub fn merge_face_persons(
    path: &str,
    target: i64,
    mut sources: Vec<i64>,
) -> Result<ChangeCount, String> {
    sources.sort_unstable();
    sources.dedup();
    sources.retain(|id| *id != target);
    if sources.is_empty() {
        return Err("请选择需要合并的其他人物".into());
    }
    write(path, |tx| {
        let target_name: String = tx.query_row(
            "SELECT coalesce(name,'') FROM face_persons WHERE person_id=? AND merged_into IS NULL",
            [target],
            |row| row.get(0),
        )?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS face_person_aliases (
                alias TEXT PRIMARY KEY, person_id INTEGER NOT NULL, created_at REAL NOT NULL DEFAULT 0
            )",
        )?;
        let sync =
            !target_name.trim().is_empty() && (has(tx, "media_meta")? || has(tx, "content_files")?);
        let mut updated = HashSet::new();
        if sync {
            tx.execute_batch(include_str!("../schema.sql"))?;
            ensure_edit_columns(tx)?;
            library_views(tx, vec![])?;
        }
        let mut record_alias = tx.prepare(
            "INSERT OR REPLACE INTO face_person_aliases(alias,person_id,created_at)
             VALUES(?1,?2,unixepoch('now'))",
        )?;
        let mut changed = 0;
        for id in sources {
            let name: String = tx.query_row(
                "UPDATE face_persons SET merged_into=?1,cover_face_id=NULL,
                updated_at=strftime('%Y-%m-%dT%H:%M:%S','now','localtime')
                WHERE person_id=?2 AND merged_into IS NULL RETURNING coalesce(name,'')",
                params![target, id],
                |row| row.get(0),
            )?;
            tx.execute(
                "UPDATE face_person_aliases SET person_id=?1 WHERE person_id=?2",
                params![target, id],
            )?;
            let name = name.trim();
            if sync {
                // Capture each source's own works before moving its face rows.
                merge_actors(tx, id, name, target_name.trim(), &mut updated)?;
            }
            let parts = name
                .split(['-', '/', '、'])
                .map(str::trim)
                .filter(|s| *s != name);
            for alias in std::iter::once(name).chain(parts) {
                if !alias.is_empty() && alias != target_name.trim() {
                    record_alias.execute(params![alias, target])?;
                }
            }
            changed += tx.execute(
                "UPDATE face_embeddings SET person_id=?1,updated_at=strftime('%Y-%m-%dT%H:%M:%S','now','localtime')
                 WHERE person_id=?2",
                params![target,id],
            )?;
        }
        repair_cover(tx, target)?;
        for key in updated {
            refresh_metadata_fts(tx, &key)?;
        }
        Ok(ChangeCount { changed })
    })
}

pub fn split_faces_to_new_person(
    path: &str,
    ids: Vec<i64>,
    new_name: Option<String>,
) -> Result<SplitResult, String> {
    let ids: HashSet<_> = ids.into_iter().collect();
    if ids.is_empty() {
        return Err("请先选择人脸".into());
    }
    let list = serde_json::to_string(&ids).map_err(|e| e.to_string())?;
    write(path, |tx| {
        let mut stmt = tx.prepare(
            "SELECT DISTINCT person_id FROM face_embeddings
            WHERE face_id IN (SELECT value FROM json_each(?)) AND person_id IS NOT NULL",
        )?;
        let old = stmt
            .query_map([&list], |r| r.get::<_, i64>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let person_id = tx.query_row(
            "INSERT INTO face_persons(name,updated_at)
            VALUES(?,strftime('%Y-%m-%dT%H:%M:%S','now','localtime')) RETURNING person_id",
            [new_name.unwrap_or_default().trim()],
            |r| r.get(0),
        )?;
        let moved_faces = tx.execute(
            "UPDATE face_embeddings SET person_id=?1,updated_at=strftime('%Y-%m-%dT%H:%M:%S','now','localtime')
             WHERE face_id IN (SELECT value FROM json_each(?2)) AND content_key NOT GLOB 'web_avatar:*'",
            params![person_id,list],
        )?;
        if moved_faces != ids.len() {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        for id in old {
            repair_cover(tx, id)?;
        }
        repair_cover(tx, person_id)?;
        Ok(SplitResult {
            person_id,
            moved_faces,
        })
    })
}
