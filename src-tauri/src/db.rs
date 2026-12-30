use rusqlite::{
    functions::FunctionFlags, params, params_from_iter, Connection, OpenFlags, OptionalExtension,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    path::Path,
    time::Duration,
};

pub mod faces;
mod rename;
pub use rename::{rename_media_file, RenameMediaFileRequest, RenameMediaFileResult};
mod zh_name;
use zh_name::fold_zh_name;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStats {
    total_indexed: usize,
    total_tagged: usize,
    total_images: usize,
    total_videos: usize,
    total_tags: usize,
    untagged_count: usize,
    missing_plot_count: usize,
    code_missing_plot_count: usize,
    db_exists: bool,
    db_path: String,
}

#[derive(Serialize)]
pub struct TagStat {
    tag: String,
    count: usize,
    sources: Vec<String>,
}

#[derive(Serialize)]
pub struct ActorStat {
    actor: String,
    count: usize,
}

#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SearchParams {
    roots: Option<Vec<String>>,
    include_tags: Vec<String>,
    exclude_tags: Vec<String>,
    match_all_tags: bool,
    query: String,
    file_type: String,
    plot_status: Option<String>,
    tag_status: String,
    code_status: String,
    caption_status: String,
    actor_status: String,
    compilation_status: Option<String>,
    subtitle_status: Option<String>,
    mosaic_status: Option<String>,
    actor: Option<String>,
    min_rating: Option<i32>,
    sort_by: String,
    sort_dir: String,
    limit: Option<usize>,
    offset: Option<usize>,
}

impl Default for SearchParams {
    fn default() -> Self {
        Self {
            roots: None,
            include_tags: vec![],
            exclude_tags: vec![],
            match_all_tags: true,
            query: String::new(),
            file_type: "all".into(),
            plot_status: Some("all".into()),
            tag_status: "all".into(),
            code_status: "all".into(),
            caption_status: "all".into(),
            actor_status: "all".into(),
            compilation_status: None,
            subtitle_status: None,
            mosaic_status: None,
            actor: None,
            min_rating: None,
            sort_by: "path".into(),
            sort_dir: String::new(),
            limit: None,
            offset: None,
        }
    }
}

impl SearchParams {
    fn status_filters(&self) -> Result<[&'static str; 3], String> {
        let compilation = match self.compilation_status.as_deref() {
            None | Some("" | "all") => "",
            Some("only") => " AND l.is_compilation",
            Some("exclude") => " AND NOT l.is_compilation",
            Some(_) => {
                return Err(
                    "合集筛选条件 compilationStatus 无效，请使用 all、only 或 exclude".into(),
                )
            }
        };
        let subtitle = match self.subtitle_status.as_deref() {
            None | Some("" | "all") => "",
            Some("has") => {
                " AND l.kind='video' AND l.subtitle_status IN ('external','embedded','hardsub')"
            }
            Some("none") => " AND l.kind='video' AND l.subtitle_status IN ('none','')",
            Some(_) => return Err("字幕筛选条件 subtitleStatus 无效".into()),
        };
        let mosaic = match self.mosaic_status.as_deref() {
            None | Some("" | "all") => "",
            Some("censored") => " AND l.kind='video' AND l.mosaic_status='censored'",
            Some("uncensored") => " AND l.kind='video' AND l.mosaic_status='uncensored'",
            Some("unknown") => " AND l.kind='video' AND l.mosaic_status=''",
            Some(_) => return Err("有码/无码筛选条件 mosaicStatus 无效".into()),
        };
        Ok([compilation, subtitle, mosaic])
    }

    pub fn for_roots(roots: Vec<String>, videos_only: bool) -> Self {
        Self {
            roots: Some(roots),
            file_type: if videos_only { "video" } else { "all" }.into(),
            ..Self::default()
        }
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaSearchResult {
    total: usize,
    items: Vec<MediaItem>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MediaItem {
    content_key: String,
    full_path: String,
    name: String,
    file_type: String,
    code: String,
    actor: String,
    title: String,
    caption: String,
    plot_summary: String,
    plot_source: Option<String>,
    release_year: Option<i32>,
    web_status: String,
    subtitle_status: String,
    mosaic_status: String,
    pub manual_locked: bool,
    is_compilation: bool,
    rating: i32,
    size: Option<i64>,
    mtime: Option<f64>,
    duration: Option<f64>,
    width: Option<i64>,
    height: Option<i64>,
    tags: Vec<String>,
    tag_sources: BTreeMap<String, Vec<String>>,
}

#[derive(Serialize)]
pub struct ChangeCount {
    pub(crate) changed: usize,
}

pub fn media_kind(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" | "png" | "bmp" | "gif" | "webp" | "tif" | "tiff" | "heic" | "heif"
        | "avif" | "cr2" | "cr3" | "nef" | "arw" | "dng" | "raf" | "orf" | "rw2" | "pef"
        | "srw" | "raw" => "image",
        "mp4" | "mov" | "mkv" | "avi" | "webm" | "m4v" | "mts" | "m2ts" | "wmv" | "flv" | "ts"
        | "3gp" | "f4v" | "rmvb" | "rm" | "mpg" | "mpeg" | "vob" | "asf" | "divx" | "ogv"
        | "iso" => "video",
        _ => "other",
    }
}

fn basename(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or("")
}

fn actors(value: &str) -> impl Iterator<Item = &str> {
    value
        .split(['、', '，', ',', '/', '／'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn compilation_hint(path: &str, credits: &str) -> bool {
    let mut distinct = [""; 3];
    let mut count = 0;
    for name in actors(credits) {
        if !distinct[..count].contains(&name) {
            if count == distinct.len() {
                return true;
            }
            distinct[count] = name;
            count += 1;
        }
    }
    let name = basename(path);
    [
        "合集",
        "合輯",
        "精选",
        "精選",
        "総集編",
        "总集篇",
        "剪辑",
        "剪輯",
        "4時間",
        "8時間",
        "12時間",
        "全集",
    ]
    .iter()
    .any(|word| name.contains(word))
        || name
            .split(|c: char| !c.is_alphanumeric())
            .any(|word| word.eq_ignore_ascii_case("best"))
}

fn has(conn: &Connection, table: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM main.sqlite_master WHERE type='table' AND name=?1)",
        [table],
        |r| r.get(0),
    )
}

pub(crate) fn columns(conn: &Connection, table: &str) -> rusqlite::Result<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT name FROM pragma_table_info(?)")?;
    let rows = stmt.query_map([table], |r| r.get(0))?;
    rows.collect()
}

fn normalized(path: &str) -> String {
    path.replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
        + "\\"
}

// Older indexes may have only the path and content key. Project missing columns
// as NULL, and join file attributes to the chosen copy, never a different root.
fn metadata_views(conn: &Connection) -> rusqlite::Result<()> {
    let files = columns(conn, "content_files")?;
    let media = columns(conn, "content_media_meta")?;
    let size = if files.contains("size") {
        "size"
    } else {
        "NULL"
    };
    let mtime = if files.contains("mtime_ns") {
        "mtime_ns / 1000000000.0"
    } else if files.contains("mtime") {
        "mtime"
    } else {
        "NULL"
    };
    let field = |name: &'static str| if media.contains(name) { name } else { "NULL" };
    let details = if media.contains("content_key") {
        format!(
            "SELECT content_key, {} duration, {} width, {} height FROM content_media_meta",
            field("duration"),
            field("width"),
            field("height")
        )
    } else {
        "SELECT NULL content_key, NULL duration, NULL width, NULL height WHERE 0".into()
    };
    conn.execute_batch(&format!("
        CREATE TEMP VIEW file_attrs AS SELECT content_key,path,{size} size,{mtime} mtime FROM content_files;
        CREATE TEMP VIEW media_attrs AS {details};"))
}

fn read(path: &str, roots: Vec<String>) -> rusqlite::Result<Connection> {
    read_for_search(path, roots, "")
}

fn read_for_search(path: &str, roots: Vec<String>, keywords: &str) -> rusqlite::Result<Connection> {
    // Read the current WAL snapshot. Never change journal_mode or create tables on disk.
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.execute_batch("BEGIN")?;
    scoped_views(&conn, roots, keywords)?;
    conn.execute_batch("PRAGMA query_only=ON")?;
    Ok(conn)
}

// Validate before prepare_media can create tables in a user-selected SQLite file.
pub(crate) fn open_media_index(path: &str) -> Result<Connection, String> {
    if !Path::new(path).is_file() {
        return Err("找不到语义索引，请先配置已有数据库".into());
    }
    let conn =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(message)?;
    for (table, path_column) in [("content_files", "path"), ("media_meta", "full_path")] {
        if has(&conn, table).map_err(message)? {
            let cols = columns(&conn, table).map_err(message)?;
            if cols.contains("content_key") && cols.contains(path_column) {
                return Ok(conn);
            }
        }
    }
    Err("所选文件不是可识别的语义索引，缺少有效的 content_files 或 media_meta 表".into())
}

pub(crate) fn prepare_media(conn: &Connection, roots: Vec<String>) -> rusqlite::Result<()> {
    conn.execute_batch(include_str!("schema.sql"))?;
    let cols = columns(conn, "media_meta")?;
    for (name, definition) in [
        ("manual_locked", "INTEGER NOT NULL DEFAULT 0"),
        ("subtitle_status", "TEXT NOT NULL DEFAULT ''"),
        ("mosaic_status", "TEXT NOT NULL DEFAULT ''"),
    ] {
        if !cols.contains(name) {
            conn.execute_batch(&format!(
                "ALTER TABLE media_meta ADD COLUMN {name} {definition}"
            ))?;
        }
    }
    library_views(conn, roots)
}

fn library_views(conn: &Connection, roots: Vec<String>) -> rusqlite::Result<()> {
    scoped_views(conn, roots, "")
}

// Narrow both branches before grouping copies. The longest literal is a necessary
// condition; the original predicates still verify every word and the visible paths.
fn search_candidates(conn: &Connection, keywords: &str) -> rusqlite::Result<&'static str> {
    let Some(term) = keywords
        .split_whitespace()
        .filter(|s| !s.contains('\0') && s.chars().count() >= 3)
        .max_by_key(|s| s.chars().count())
    else {
        return Ok("");
    };
    // The engine also supports unicode61 and plain-table fallback indexes.
    let trigram: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM main.sqlite_master WHERE name='media_fts'
         AND lower(sql) LIKE '%using fts5%trigram%' AND lower(sql) NOT LIKE '%case_sensitive 1%')",
        [],
        |row| row.get(0),
    )?;
    if !trigram {
        return Ok("");
    }
    let phrase = format!("\"{}\"", term.replace('"', "\"\""));
    conn.execute_batch(
        "CREATE TEMP TABLE search_keys(content_key TEXT PRIMARY KEY) WITHOUT ROWID",
    )?;
    // Paths may have changed since tagging. Keep fresh paths, unindexed metadata
    // and orphan tags eligible even in a partially built index.
    conn.execute(
        "INSERT OR IGNORE INTO search_keys
         SELECT content_key FROM media_fts WHERE media_fts MATCH ?1
         UNION ALL SELECT content_key FROM media_meta
             WHERE content_key NOT IN (SELECT content_key FROM media_fts WHERE content_key IS NOT NULL)
         UNION ALL SELECT f.content_key FROM content_files f
             WHERE instr(lower(f.path),lower(?2))>0
                OR (NOT EXISTS(SELECT 1 FROM media_meta m WHERE m.content_key=f.content_key)
                    AND EXISTS(SELECT 1 FROM media_tags t WHERE t.content_key=f.content_key
                               AND instr(lower(t.tag),lower(?2))>0))",
        params![phrase, term],
    )?;
    Ok(" AND content_key IN (SELECT content_key FROM temp.search_keys)")
}

fn scoped_views(conn: &Connection, roots: Vec<String>, keywords: &str) -> rusqlite::Result<()> {
    if !has(conn, "content_files")? {
        conn.execute_batch(
            "CREATE TEMP VIEW content_files AS SELECT NULL content_key, NULL path WHERE 0",
        )?;
    }
    if !has(conn, "media_meta")? {
        conn.execute_batch("CREATE TEMP VIEW media_meta AS SELECT NULL content_key, NULL full_path,
            NULL file_type, NULL code, NULL actor, NULL title, NULL caption, NULL plot_summary WHERE 0")?;
    }
    if !has(conn, "media_tags")? {
        conn.execute_batch(
            "CREATE TEMP VIEW media_tags AS SELECT NULL content_key, NULL tag,
            NULL source, NULL score WHERE 0",
        )?;
    }
    metadata_views(conn)?;
    let restrict = search_candidates(conn, keywords)?;
    let roots: Vec<_> = roots
        .iter()
        .filter(|p| !p.trim().is_empty())
        .map(|p| normalized(p))
        .collect();
    let flags = FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC;
    conn.create_scalar_function("has_actor", 2, flags, |ctx| {
        let name = ctx.get::<String>(1)?;
        Ok(ctx
            .get::<Option<String>>(0)?
            .is_some_and(|raw| actors(&raw).any(|a| a == name)))
    })?;
    conn.create_scalar_function("basename", 1, flags, |ctx| {
        Ok(basename(&ctx.get::<String>(0)?).to_owned())
    })?;
    conn.create_scalar_function("compilation_hint", 2, flags, |ctx| {
        Ok(compilation_hint(
            &ctx.get::<String>(0)?,
            &ctx.get::<String>(1)?,
        ))
    })?;
    conn.create_scalar_function("present", 1, flags, |ctx| {
        Ok(ctx
            .get::<Option<String>>(0)?
            .is_some_and(|s| !s.trim().is_empty()))
    })?;
    conn.create_scalar_function("short_plot", 1, flags, |ctx| {
        Ok(ctx
            .get::<Option<String>>(0)?
            .is_some_and(|s| (1..60).contains(&s.trim().chars().take(60).count())))
    })?;
    conn.create_scalar_function("in_scope", 1, flags, move |ctx| {
        if roots.is_empty() {
            return Ok(true);
        }
        let p = normalized(&ctx.get::<String>(0)?);
        Ok(roots.iter().any(|root| p.starts_with(root)))
    })?;
    conn.create_scalar_function("kind_of", 2, flags, |ctx| {
        let kind = ctx.get::<Option<String>>(1)?;
        Ok(match kind.as_deref() {
            Some("图片" | "image") => "image",
            Some("视频" | "video") => "video",
            _ => media_kind(Path::new(&ctx.get::<String>(0)?)),
        })
    })?;
    // Prefer a scoped metadata path. Use an indexed copy for untagged or moved files.
    let meta = columns(conn, "media_meta")?;
    let year = if meta.contains("release_year") {
        "nullif(m.release_year,0)"
    } else {
        "NULL"
    };
    let source = if meta.contains("plot_source") {
        "nullif(m.plot_source,'')"
    } else {
        "NULL"
    };
    let status = |column: &str| {
        if meta.contains(column) {
            format!("coalesce(m.{column},'')")
        } else {
            "''".into()
        }
    };
    let web = status("web_status");
    let subtitle = status("subtitle_status");
    let mosaic = status("mosaic_status");
    let rating = if meta.contains("rating") {
        "coalesce(m.rating,0)"
    } else {
        "0"
    };
    let lock = if meta.contains("manual_locked") {
        "coalesce(m.manual_locked,0)"
    } else {
        "0"
    };
    conn.execute_batch(&format!(
        "
        CREATE TEMP VIEW scoped_paths AS
            SELECT content_key, full_path path, 1 preferred FROM media_meta
              WHERE coalesce(full_path,'')<>'' AND in_scope(coalesce(full_path,'')) {restrict}
            UNION ALL
            SELECT content_key, path, 0 FROM content_files
              WHERE coalesce(path,'')<>'' AND in_scope(coalesce(path,'')) {restrict};
        CREATE TEMP VIEW scoped_media AS
        WITH copies AS (
            SELECT content_key, coalesce(max(path) FILTER(WHERE preferred),min(path)) path
              FROM scoped_paths WHERE coalesce(content_key,'')<>'' GROUP BY content_key
        )
        SELECT c.content_key, c.path, kind_of(c.path,m.file_type) kind,
               m.code,m.actor,m.title,m.caption,m.plot_summary,{lock} manual_locked,{web} web_status,
               {source} plot_source,{rating} rating,{year} release_year,
               {subtitle} subtitle_status,{mosaic} mosaic_status
          FROM copies c LEFT JOIN media_meta m USING(content_key);
        CREATE TEMP VIEW library AS
        SELECT c.*, f.size,f.mtime,a.duration,a.width,a.height,
               (compilation_hint(c.path,coalesce(c.actor,'')) OR EXISTS(
                   SELECT 1 FROM media_tags t
                   WHERE t.content_key=c.content_key AND t.tag IN ('合集','精选')
               )) AS is_compilation
          FROM scoped_media c
          LEFT JOIN file_attrs f ON f.content_key=c.content_key AND f.path=c.path
          LEFT JOIN media_attrs a ON a.content_key=c.content_key;",
    ))
}

fn message(e: rusqlite::Error) -> String {
    format!("语义索引：{e}")
}

pub fn stats(db_path: String, roots: Vec<String>) -> Result<LibraryStats, String> {
    let db_exists = Path::new(&db_path).is_file();
    let mut out = LibraryStats {
        db_path,
        db_exists,
        ..Default::default()
    };
    if !db_exists {
        return Ok(out);
    }
    let unscoped = roots.iter().all(|s| s.trim().is_empty());
    let conn = read(&out.db_path, roots).map_err(message)?;
    let indexed = if has(&conn, "content_files").map_err(message)? {
        "SELECT COUNT(DISTINCT content_key) FROM content_files WHERE content_key<>'' AND in_scope(coalesce(path,''))"
    } else if unscoped && has(&conn, "content_features").map_err(message)? {
        "SELECT count(*) FROM content_features"
    } else {
        "SELECT count(*) FROM scoped_media"
    };
    out.total_indexed = conn.query_row(indexed, [], |r| r.get(0)).map_err(message)?;
    (
        out.total_images,
        out.total_videos,
        out.missing_plot_count,
        out.code_missing_plot_count,
    ) = conn
        .query_row(
            "SELECT count(*) FILTER (WHERE kind='image'),
             count(*) FILTER (WHERE kind='video'),
             count(*) FILTER (WHERE kind='video' AND NOT present(plot_summary)),
             count(*) FILTER (WHERE kind='video' AND NOT present(plot_summary) AND present(code))
             FROM scoped_media",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(message)?;
    (out.total_tagged, out.total_tags) = conn
        .query_row(
            "SELECT count(DISTINCT t.content_key), count(DISTINCT tag COLLATE NOCASE)
           FROM media_tags t JOIN scoped_media l USING(content_key) WHERE kind IN ('image','video')",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(message)?;
    out.untagged_count = out.total_images + out.total_videos - out.total_tagged;
    Ok(out)
}

pub fn list_actors(path: &str, roots: Vec<String>) -> Result<Vec<ActorStat>, String> {
    if !Path::new(path).is_file() {
        return Ok(vec![]);
    }
    let conn = read(path, roots).map_err(message)?;
    let mut stmt = conn
        .prepare(
            "SELECT actor FROM scoped_media WHERE kind IN ('image','video') AND actor IS NOT NULL",
        )
        .map_err(message)?;
    let mut counts = BTreeMap::new();
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(message)?;
    for row in rows {
        let raw = row.map_err(message)?;
        for actor in actors(&raw).collect::<HashSet<_>>() {
            *counts.entry(actor.to_owned()).or_default() += 1;
        }
    }
    let mut stats: Vec<_> = counts
        .into_iter()
        .map(|(actor, count)| ActorStat { actor, count })
        .collect();
    stats.sort_by_key(|s| std::cmp::Reverse(s.count));
    Ok(stats)
}

fn rank(s: &str) -> usize {
    ["manual", "vlm_caption", "plot_tag", "nfo", "embed_auto"]
        .iter()
        .position(|&v| v == s)
        .unwrap_or(5)
}

pub fn list_tags(path: &str, roots: Vec<String>) -> Result<Vec<TagStat>, String> {
    if !Path::new(path).is_file() {
        return Ok(vec![]);
    }
    let conn = read(path, roots).map_err(message)?;
    let mut stmt = conn
        .prepare(
            "SELECT min(t.tag),count(DISTINCT t.content_key),group_concat(DISTINCT t.source)
         FROM media_tags t JOIN scoped_media l USING(content_key) WHERE l.kind IN ('image','video')
         GROUP BY t.tag COLLATE NOCASE ORDER BY 2 DESC, 1 ASC",
        )
        .map_err(message)?;
    let rows = stmt
        .query_map([], |r| {
            let mut sources: Vec<String> = r
                .get::<_, String>(2)?
                .split(',')
                .map(String::from)
                .collect();
            sources.sort_by_key(|s| rank(s));
            Ok(TagStat {
                tag: r.get(0)?,
                count: r.get(1)?,
                sources,
            })
        })
        .map_err(message)?;
    rows.collect::<rusqlite::Result<_>>().map_err(message)
}

fn clean_tags(tags: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    tags.into_iter()
        .map(|tag| {
            tag.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .trim_start_matches(['#', '＃'])
                .trim_matches([' ', '。', '.', '"', '\'', '“', '”'])
                .to_string()
        })
        .filter(|s| !s.is_empty() && seen.insert(s.to_lowercase()))
        .collect()
}

struct Query {
    conn: Connection,
    filter: String,
    args: Vec<String>,
    order: String,
}

fn query(path: &str, p: SearchParams) -> Result<Query, String> {
    let statuses = p.status_filters()?;
    let conn = read_for_search(path, p.roots.unwrap_or_default(), &p.query).map_err(message)?;
    let mut filter = match p.file_type.as_str() {
        "image" | "video" => format!("l.kind='{}'", p.file_type),
        "all" => "l.kind IN ('image','video')".to_string(),
        _ => return Err("文件类型无效".into()),
    };
    for condition in statuses {
        filter.push_str(condition);
    }
    for (status, name, column) in [
        (
            p.plot_status.as_deref().unwrap_or("all"),
            "plot",
            "plot_summary",
        ),
        (p.code_status.as_str(), "code", "code"),
        (p.caption_status.as_str(), "caption", "caption"),
        (p.actor_status.as_str(), "actor", "actor"),
    ] {
        match status.trim() {
            "all" | "" => {}
            "short_plot" if name == "plot" => filter.push_str(" AND short_plot(l.plot_summary)"),
            "web_not_found" if name == "plot" => filter.push_str(
                " AND l.kind='video' AND l.web_status='not_found' AND NOT present(l.plot_summary)",
            ),
            v if v == format!("has_{name}") => {
                filter.push_str(&format!(" AND present(l.{column})"))
            }
            v if v == format!("no_{name}") => {
                filter.push_str(&format!(" AND NOT present(l.{column})"))
            }
            _ => return Err(format!("无效筛选条件：{name}")),
        }
    }
    let tagged = "EXISTS(SELECT 1 FROM media_tags t WHERE t.content_key=l.content_key)";
    let manual = "EXISTS(SELECT 1 FROM media_tags t WHERE t.content_key=l.content_key AND t.source='manual')";
    match p.tag_status.as_str() {
        "all" | "" => {}
        "untagged" => filter.push_str(&format!(" AND NOT {tagged}")),
        "auto_only" => filter.push_str(&format!(" AND {tagged} AND NOT {manual}")),
        "has_manual" => filter.push_str(&format!(" AND {manual}")),
        _ => return Err("标签状态无效".into()),
    }
    if let Some(minimum @ 1..=5) = p.min_rating {
        filter.push_str(&format!(" AND l.rating >= {minimum}"));
    }
    let sort = match p.sort_by.as_str() {
        "rating" => "l.rating",
        "release_year" => "l.release_year",
        "path" => "l.path COLLATE NOCASE",
        "name" => "basename(l.path) COLLATE NOCASE",
        "mtime" => "l.mtime",
        "size" => "l.size",
        "duration" => "l.duration",
        "tag_count" => "(SELECT count(DISTINCT t.tag COLLATE NOCASE) FROM media_tags t WHERE t.content_key=l.content_key)",
        _ => return Err("排序字段无效".into()),
    };
    let dir = match p.sort_dir.as_str() {
        "" if p.sort_by == "rating" => "DESC",
        "asc" | "" => "ASC",
        "desc" => "DESC",
        _ => return Err("排序方向无效".into()),
    };
    let order = format!("{sort} {dir} NULLS LAST, l.path COLLATE NOCASE, l.content_key");
    let mut args = vec![];
    if let Some(actor) = p.actor.filter(|s| !s.trim().is_empty()) {
        // Keep has_actor exact for destructive edits such as removing a credit.
        let name = fold_zh_name(&actor);
        conn.create_scalar_function(
            "matches_actor",
            1,
            FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
            move |ctx| {
                Ok(ctx
                    .get::<Option<String>>(0)?
                    .is_some_and(|raw| actors(&raw).any(|a| fold_zh_name(a) == name)))
            },
        )
        .map_err(message)?;
        filter.push_str(" AND matches_actor(l.actor)");
    }
    for (tags, include) in [
        (clean_tags(p.include_tags), true),
        (clean_tags(p.exclude_tags), false),
    ] {
        if tags.is_empty() {
            continue;
        }
        let marks = vec!["?"; tags.len()].join(",");
        let op = if include { "IN" } else { "NOT IN" };
        filter.push_str(&format!(
            " AND l.content_key {op} (SELECT content_key FROM media_tags
            WHERE tag COLLATE NOCASE IN ({marks})"
        ));
        if include && p.match_all_tags {
            filter.push_str(&format!(
                " GROUP BY content_key HAVING count(DISTINCT tag COLLATE NOCASE)={}",
                tags.len()
            ));
        }
        filter.push(')');
        args.extend(tags);
    }
    for term in p.query.split_whitespace() {
        args.push(term.to_owned());
        let i = args.len();
        filter.push_str(&format!(" AND (instr(lower(l.path),lower(?{i}))>0
          OR instr(lower(l.code),lower(?{i}))>0 OR instr(lower(l.actor),lower(?{i}))>0
          OR instr(lower(l.title),lower(?{i}))>0 OR instr(lower(l.caption),lower(?{i}))>0
          OR instr(lower(l.plot_summary),lower(?{i}))>0
          OR EXISTS(SELECT 1 FROM media_tags t WHERE t.content_key=l.content_key AND instr(lower(t.tag),lower(?{i}))>0)
          OR l.content_key IN (SELECT content_key FROM content_files WHERE instr(lower(path),lower(?{i}))>0 AND in_scope(coalesce(path,''))))"));
    }
    Ok(Query {
        conn,
        filter,
        args,
        order,
    })
}

pub fn matched_paths(path: &str, p: SearchParams) -> Result<Vec<String>, String> {
    task_paths(path, p, None)
}

pub fn task_paths(
    path: &str,
    p: SearchParams,
    video_limit: Option<usize>,
) -> Result<Vec<String>, String> {
    let Query {
        conn,
        filter,
        args,
        order,
    } = query(path, p)?;
    let videos = if video_limit.is_some() {
        " AND l.kind='video'"
    } else {
        ""
    };
    let sql = format!("SELECT l.path FROM library l WHERE {filter}{videos} ORDER BY {order}");
    let mut stmt = conn.prepare(&sql).map_err(message)?;
    let rows = stmt
        .query_map(params_from_iter(&args), |r| r.get::<_, String>(0))
        .map_err(message)?;
    let mut seen = HashSet::new();
    let mut paths = Vec::new();
    for row in rows {
        let path = row.map_err(message)?;
        if seen.insert(normalized(&path)) {
            paths.push(path);
            if video_limit.is_some_and(|max| paths.len() > max) {
                break;
            }
        }
    }
    Ok(paths)
}

pub fn search(path: &str, p: SearchParams) -> Result<MediaSearchResult, String> {
    if !Path::new(path).is_file() {
        p.status_filters()?;
        return Ok(Default::default());
    }
    let limit = p.limit.unwrap_or(i64::MAX as usize);
    let offset = p.offset.unwrap_or(0);
    media_page(query(path, p)?, limit, offset)
}

fn media_page(query: Query, limit: usize, offset: usize) -> Result<MediaSearchResult, String> {
    let Query {
        conn,
        filter,
        args,
        order,
    } = query;
    let sql = format!("SELECT content_key,path,kind,code,actor,title,caption,plot_summary,count(*) OVER(),
        size,mtime,duration,width,height,manual_locked,web_status,plot_source,rating,is_compilation,release_year,
        subtitle_status,mosaic_status
        FROM library l WHERE {filter} ORDER BY {order} LIMIT {limit} OFFSET {offset}");
    let mut stmt = conn.prepare(&sql).map_err(message)?;
    let mut rows = stmt.query(params_from_iter(&args)).map_err(message)?;
    let mut result = MediaSearchResult::default();
    while let Some(row) = rows.next().map_err(message)? {
        let field = |i: usize| {
            row.get::<_, Option<String>>(i)
                .map(Option::unwrap_or_default)
                .map_err(message)
        };
        let full_path = field(1)?;
        result.total = row.get(8).map_err(message)?;
        result.items.push(MediaItem {
            content_key: field(0)?,
            name: basename(&full_path).into(),
            full_path,
            file_type: field(2)?,
            code: field(3)?,
            actor: field(4)?,
            title: field(5)?,
            caption: field(6)?,
            plot_summary: field(7)?,
            size: row.get(9).map_err(message)?,
            mtime: row.get(10).map_err(message)?,
            duration: row.get(11).map_err(message)?,
            width: row.get(12).map_err(message)?,
            height: row.get(13).map_err(message)?,
            manual_locked: row.get(14).map_err(message)?,
            web_status: field(15)?,
            plot_source: row.get(16).map_err(message)?,
            rating: row.get(17).map_err(message)?,
            is_compilation: row.get(18).map_err(message)?,
            release_year: row.get(19).map_err(message)?,
            subtitle_status: field(20)?,
            mosaic_status: field(21)?,
            tags: vec![],
            tag_sources: BTreeMap::new(),
        });
    }
    if result.items.is_empty() && (offset > 0 || limit == 0) {
        result.total = conn
            .query_row(
                &format!("SELECT count(*) FROM library l WHERE {filter}"),
                params_from_iter(&args),
                |r| r.get(0),
            )
            .map_err(message)?;
    }
    if result.items.is_empty() {
        return Ok(result);
    }
    // json_each also accommodates unpaged face hits without exceeding SQLite's variable limit.
    let keys = serde_json::to_string(
        &result
            .items
            .iter()
            .map(|item| &item.content_key)
            .collect::<Vec<_>>(),
    )
    .map_err(|e| e.to_string())?;
    let mut tags = conn
        .prepare(
            "SELECT content_key,tag,source FROM media_tags
         WHERE content_key IN (SELECT value FROM json_each(?)) ORDER BY score DESC,tag",
        )
        .map_err(message)?;
    let mut rows = tags.query([keys]).map_err(message)?;
    let mut by_key = BTreeMap::<String, Vec<(String, String)>>::new();
    while let Some(row) = rows.next().map_err(message)? {
        by_key
            .entry(row.get(0).map_err(message)?)
            .or_default()
            .push((row.get(1).map_err(message)?, row.get(2).map_err(message)?));
    }
    for item in &mut result.items {
        let Some(mut pairs) = by_key.remove(&item.content_key) else {
            continue;
        };
        pairs.sort_by_key(|(_, src)| rank(src));
        for (tag, src) in pairs {
            let label = item
                .tags
                .iter()
                .find(|s| s.eq_ignore_ascii_case(&tag))
                .cloned()
                .unwrap_or_else(|| {
                    item.tags.push(tag.clone());
                    tag
                });
            let sources = item.tag_sources.entry(label).or_default();
            if !sources.contains(&src) {
                sources.push(src);
            }
        }
    }
    Ok(result)
}

// Same stable, positive 63-bit FTS rowid as media_tag_engine._rowid.
fn rowid(key: &str) -> i64 {
    (u64::from_be_bytes(Sha256::digest(key.as_bytes())[..8].try_into().unwrap()) >> 1) as i64
}

fn apply_edit(
    conn: &mut Connection,
    keys: Vec<String>,
    tags: Vec<String>,
    add: bool,
) -> rusqlite::Result<ChangeCount> {
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    tx.execute_batch(include_str!("schema.sql"))?;
    let indexed = has(&tx, "content_files")?;
    let mut changed = 0;
    for key in keys.into_iter().collect::<HashSet<_>>() {
        let meta: Option<String> = tx
            .query_row(
                "SELECT coalesce(full_path,'') FROM media_meta WHERE content_key=?",
                [&key],
                |r| r.get(0),
            )
            .optional()?;
        let mut paths = vec![];
        if let Some(ref p) = meta {
            if !p.is_empty() {
                paths.push(p.clone());
            }
        }
        if indexed {
            let mut stmt = tx.prepare_cached("SELECT path FROM content_files WHERE content_key=? AND path<>'' ORDER BY updated_at DESC,path")?;
            for path in stmt.query_map([&key], |r| r.get::<_, String>(0))? {
                let path = path?;
                if !paths.contains(&path) {
                    paths.push(path);
                }
            }
        }
        if meta.is_none() && paths.is_empty() {
            continue;
        }
        let before = changed;
        for tag in &tags {
            changed += if add {
                tx.execute("INSERT INTO media_tags(content_key,tag,source,score,updated_at)
                    SELECT ?1,?2,'manual',1.0,strftime('%Y-%m-%dT%H:%M:%S','now','localtime')
                    WHERE NOT EXISTS(SELECT 1 FROM media_tags WHERE content_key=?1 AND tag=?2 COLLATE NOCASE AND source='manual')",
                    params![key,tag])?
            } else {
                tx.execute("DELETE FROM media_tags WHERE content_key=? AND tag=? COLLATE NOCASE AND source='manual'",params![key,tag])?
            };
        }
        if before == changed {
            continue;
        }
        if let Some(path) = paths.first() {
            let kind = match media_kind(Path::new(path)) {
                "image" => "图片",
                "video" => "视频",
                _ => "其他",
            };
            tx.execute("INSERT INTO media_meta(content_key,full_path,rel_path,file_type,updated_at)
                VALUES(?1,?2,?3,?4,strftime('%Y-%m-%dT%H:%M:%S','now','localtime'))
                ON CONFLICT(content_key) DO UPDATE SET full_path=excluded.full_path,
                  rel_path=excluded.rel_path,file_type=excluded.file_type,updated_at=excluded.updated_at
                WHERE coalesce(media_meta.full_path,'')=''",params![key,path,basename(path),kind])?;
        }
        refresh_fts(&tx, &key, &paths.join("\n"))?;
    }
    tx.commit()?;
    Ok(ChangeCount { changed })
}

fn refresh_fts(conn: &Connection, key: &str, paths: &str) -> rusqlite::Result<()> {
    let inserted = conn.prepare_cached(
        "INSERT OR REPLACE INTO media_fts(rowid,content_key,full_path,code,actor,title,caption,plot_summary,tags_text)
            SELECT ?1,content_key,?2,coalesce(code,''),coalesce(actor,''),coalesce(title,''),coalesce(caption,''),coalesce(plot_summary,''),
                coalesce((SELECT group_concat(tag,' ') FROM (SELECT DISTINCT tag FROM media_tags WHERE content_key=?3)), '')
            FROM media_meta WHERE content_key=?3")?
        .execute(params![rowid(key), paths, key])?;
    // Match media_tag_engine._refresh_index for orphaned tag rows.
    if inserted == 0 {
        conn.prepare_cached("DELETE FROM media_fts WHERE rowid=?")?
            .execute([rowid(key)])?;
    }
    Ok(())
}

fn write<T>(
    path: &str,
    action: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> Result<T, String> {
    if !Path::new(path).is_file() {
        return Err("找不到语义索引".into());
    }
    let mut conn =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(message)?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(message)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(message)?;
    let result = action(&tx).map_err(message)?;
    tx.commit().map_err(message)?;
    Ok(result)
}

fn refresh_keys(conn: &Connection, keys: HashSet<String>) -> rusqlite::Result<()> {
    let mut paths = conn.prepare(
        "SELECT full_path FROM media_meta WHERE content_key=?1 AND full_path<>''
        UNION ALL SELECT path FROM content_files WHERE content_key=?1 AND path<>''",
    )?;
    for key in keys {
        let mut seen = HashSet::new();
        let mut names = vec![];
        for row in paths.query_map([&key], |r| r.get::<_, String>(0))? {
            let p = row?;
            if seen.insert(p.clone()) {
                names.push(p);
            }
        }
        refresh_fts(conn, &key, &names.join("\n"))?;
    }
    Ok(())
}

// FTS5 does not index content_key. Remove stale rows (including legacy rowids)
// in one pass per table instead of scanning the entire index for every key.
fn delete_index_rows(tx: &Connection, table: &str, keys: &HashSet<String>) -> rusqlite::Result<()> {
    if !keys.is_empty() && has(tx, table)? {
        let json = serde_json::to_string(keys)
            .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
        tx.execute(
            &format!("DELETE FROM {table} WHERE content_key IN (SELECT value FROM json_each(?1))"),
            [json],
        )?;
    }
    Ok(())
}

pub(crate) fn refresh_batch_fts(tx: &Connection, keys: HashSet<String>) -> rusqlite::Result<()> {
    if keys.is_empty() {
        return Ok(());
    }
    delete_index_rows(tx, "media_fts", &keys)?;
    if has(tx, "media_search_fts")? {
        delete_index_rows(tx, "media_search_fts", &keys)?;
        let ids: Vec<_> = keys.iter().map(|key| rowid(key)).collect();
        refresh_keys(tx, keys)?;
        mirror_fts(tx, ids)?;
    } else {
        refresh_keys(tx, keys)?;
    }
    Ok(())
}

const OFFLINE_DISK: &str = "该文件所在磁盘未连接，为防止误删已拒绝移除";

pub fn remove_missing_media_item(
    db_path: &str,
    content_key: &str,
    path: &str,
) -> Result<ChangeCount, String> {
    if content_key.trim().is_empty() || path.trim().is_empty() {
        return Err("缺少媒体内容标识或文件路径".into());
    }
    match file_state(path).map_err(message)? {
        FileState::Offline => return Err(OFFLINE_DISK.into()),
        FileState::Present => return Err("文件仍然存在，不可作为失效项移除".into()),
        FileState::Missing => {}
    }
    clean_missing(db_path, vec![], Some((content_key, normalized(path))))
}

pub fn purge_missing_media_items(db_path: &str, roots: Vec<String>) -> Result<ChangeCount, String> {
    if roots.iter().any(|root| root.trim().is_empty()) {
        return Err("目录范围无效".into());
    }
    clean_missing(db_path, roots, None)
}

enum FileState {
    Present,
    Missing,
    Offline,
}

fn file_state(path: &str) -> rusqlite::Result<FileState> {
    let file = Path::new(path);
    // On Windows the last ancestor includes the drive or UNC share.
    let online = || file.is_absolute() && file.ancestors().last().is_some_and(Path::is_dir);
    if !online() {
        return Ok(FileState::Offline);
    }
    match file.try_exists() {
        Ok(true) => Ok(FileState::Present),
        _ if !online() => Ok(FileState::Offline),
        Ok(false) => Ok(FileState::Missing),
        Err(e) => Err(rusqlite::Error::UserFunctionError(Box::new(e))),
    }
}

fn clean_missing(
    db_path: &str,
    roots: Vec<String>,
    target: Option<(&str, String)>,
) -> Result<ChangeCount, String> {
    write(db_path, |tx| {
        let single = target.is_some();
        let indexed = has(tx, "content_files")?;
        if !indexed && !has(tx, "media_meta")? {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        tx.execute_batch(include_str!("schema.sql"))?;
        library_views(tx, roots)?;
        let mut missing = BTreeMap::<String, HashSet<String>>::new();
        if let Some((key, path)) = target {
            missing.entry(key.to_owned()).or_default().insert(path);
        } else {
            let mut scan =
                tx.prepare("SELECT content_key,path FROM scoped_paths WHERE content_key<>''")?;
            let mut rows = scan.query([])?;
            while let Some(row) = rows.next()? {
                let path: String = row.get(1)?;
                if matches!(file_state(&path)?, FileState::Missing) {
                    missing
                        .entry(row.get(0)?)
                        .or_default()
                        .insert(normalized(&path));
                }
            }
        }

        // Recheck actual stored paths before writing. A surviving copy may be
        // outside the selected roots or recorded only in media_meta.
        let mut copies = tx.prepare(
            "SELECT full_path FROM media_meta WHERE content_key=?1 AND full_path<>''
             UNION ALL SELECT path FROM content_files WHERE content_key=?1 AND path<>''",
        )?;
        let mut removed = HashSet::new();
        let mut retained = HashSet::new();
        let mut changed = 0;
        for (key, targets) in missing {
            let mut live = None;
            let mut dead = HashSet::new();
            let mut seen = HashSet::new();
            for row in copies.query_map([&key], |r| r.get::<_, String>(0))? {
                let path = row?;
                match file_state(&path)? {
                    FileState::Offline if single && targets.contains(&normalized(&path)) => {
                        return Err(rusqlite::Error::UserFunctionError(OFFLINE_DISK.into()));
                    }
                    // Preserve metadata and tags when the only other copy is offline.
                    FileState::Present | FileState::Offline => {
                        live.get_or_insert(path);
                    }
                    FileState::Missing => {
                        let canonical = normalized(&path);
                        if targets.contains(&canonical) {
                            seen.insert(canonical);
                            dead.insert(path);
                        }
                    }
                }
            }
            if dead.is_empty() {
                continue;
            }
            changed += seen.len();
            if indexed {
                let mut delete = tx.prepare_cached(
                    "DELETE FROM content_files WHERE content_key=?1 AND path=?2 COLLATE BINARY",
                )?;
                for path in dead {
                    delete.execute(params![key, path])?;
                }
            }
            if let Some(path) = live {
                tx.execute(
                    "INSERT INTO media_meta(content_key,full_path,rel_path) VALUES(?1,?2,?3)
                     ON CONFLICT(content_key) DO UPDATE SET full_path=excluded.full_path,
                     rel_path=excluded.rel_path WHERE media_meta.full_path IS NOT excluded.full_path",
                    params![key, path, basename(&path)],
                )?;
                retained.insert(key);
            } else {
                removed.insert(key);
            }
        }
        for table in [
            "face_embeddings",
            "media_tags",
            "media_search_fts",
            "media_fts",
            "media_meta",
        ] {
            delete_index_rows(tx, table, &removed)?;
        }
        refresh_batch_fts(tx, retained)?;
        Ok(ChangeCount { changed })
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchAssignActorRequest {
    pub content_keys: Option<Vec<String>>,
    pub folder_path: Option<String>,
    pub actor: String,
    pub mode: Option<String>,
    pub lock_manual: Option<bool>,
}

pub fn batch_assign_actor(
    db_path: &str,
    req: BatchAssignActorRequest,
) -> Result<ChangeCount, String> {
    let actor = req.actor.trim();
    if actor.is_empty() {
        return Err("演员姓名不能为空".into());
    }
    let append = match req.mode.as_deref().unwrap_or("append") {
        "append" => true,
        "replace" => false,
        _ => return Err("标记模式仅允许 append 或 replace".into()),
    };
    let folder = req
        .folder_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let mut keys: HashSet<_> = req
        .content_keys
        .unwrap_or_default()
        .into_iter()
        .filter(|key| !key.trim().is_empty())
        .collect();
    if keys.is_empty() && folder.is_none() {
        return Err("请选择媒体或指定文件夹".into());
    }
    let locked = req.lock_manual.unwrap_or(true);
    let folded = fold_zh_name(actor);
    write(db_path, |tx| {
        if !has(tx, "content_files")? && !has(tx, "media_meta")? {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        tx.execute_batch(include_str!("schema.sql"))?;
        ensure_edit_columns(tx)?;
        library_views(tx, folder.into_iter().map(str::to_owned).collect())?;
        if folder.is_some() {
            let mut stmt =
                tx.prepare("SELECT content_key FROM scoped_media WHERE kind IN ('image','video')")?;
            for row in stmt.query_map([], |r| r.get(0))? {
                keys.insert(row?);
            }
        }

        let mut current =
            tx.prepare("SELECT coalesce(actor,'') FROM media_meta WHERE content_key=?1")?;
        let mut save = tx.prepare(
            "INSERT INTO media_meta(content_key,full_path,rel_path,file_type,actor,manual_locked,updated_at)
             SELECT ?1,path,basename(coalesce(path,'')),
                    CASE kind_of(coalesce(path,''),NULL) WHEN 'image' THEN '图片' WHEN 'video' THEN '视频' END,
                    ?2,?3,strftime('%Y-%m-%dT%H:%M:%S','now','localtime')
             FROM (SELECT min(path) path FROM content_files WHERE content_key=?1 AND path<>'')
             WHERE path IS NOT NULL OR EXISTS(SELECT 1 FROM media_meta WHERE content_key=?1)
             ON CONFLICT(content_key) DO UPDATE SET actor=excluded.actor,
                manual_locked=CASE WHEN ?3 THEN 1 ELSE media_meta.manual_locked END,
                updated_at=excluded.updated_at
             WHERE media_meta.actor IS NOT ?2 OR (?3 AND media_meta.manual_locked IS NOT 1)",
        )?;
        let mut edited = HashSet::new();
        for key in keys {
            let old: String = current
                .query_row([&key], |r| r.get(0))
                .optional()?
                .unwrap_or_default();
            let next = if !append {
                actor.to_owned()
            } else if actors(&old).any(|name| fold_zh_name(name) == folded) {
                old
            } else {
                actors(&old).chain([actor]).collect::<Vec<_>>().join("、")
            };
            if save.execute(params![key, next, locked])? > 0 {
                edited.insert(key);
            }
        }
        let changed = edited.len();
        refresh_batch_fts(tx, edited)?;
        Ok(ChangeCount { changed })
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyMediaIdentityRequest {
    content_key: String,
    code: Option<String>,
    actor: Option<String>,
    title: Option<String>,
    plot_summary: Option<String>,
    caption: Option<String>,
    force_overwrite_locked: Option<bool>,
}

fn validate_rating(rating: i32) -> Result<(), String> {
    if !(0..=5).contains(&rating) {
        return Err("评分必须是 0 到 5 的整数".into());
    }
    Ok(())
}

fn ensure_rating(tx: &Connection, table: &str) -> rusqlite::Result<()> {
    if !columns(tx, table)?.contains("rating") {
        tx.execute_batch(&format!(
            "ALTER TABLE {table} ADD COLUMN rating INTEGER NOT NULL DEFAULT 0"
        ))?;
    }
    Ok(())
}

pub fn set_media_rating(path: &str, content_key: &str, rating: i32) -> Result<ChangeCount, String> {
    validate_rating(rating)?;
    let key = content_key.trim();
    if key.is_empty() {
        return Err("缺少媒体内容标识".into());
    }
    write(path, |tx| {
        if !has(tx, "media_meta")? {
            if !has(tx, "content_files")? {
                return Err(rusqlite::Error::QueryReturnedNoRows);
            }
            tx.execute_batch(include_str!("schema.sql"))?;
        }
        ensure_rating(tx, "media_meta")?;
        let mut changed = tx.execute(
            "UPDATE media_meta SET rating=?2 WHERE content_key=?1 AND rating IS NOT ?2",
            params![key, rating],
        )?;
        if changed == 0 && rating != 0 && has(tx, "content_files")? {
            // Only materialize known indexed files. Never replace existing metadata.
            changed = tx.execute(
                "INSERT INTO media_meta(content_key,full_path,rating)
                 SELECT ?1,min(path),?2 FROM content_files WHERE content_key=?1 AND path<>''
                 HAVING min(path) IS NOT NULL ON CONFLICT(content_key) DO NOTHING",
                params![key, rating],
            )?;
        }
        Ok(ChangeCount { changed })
    })
}

fn ensure_edit_columns(tx: &Connection) -> rusqlite::Result<()> {
    let meta = columns(tx, "media_meta")?;
    if !meta.contains("manual_locked") {
        tx.execute_batch(
            "ALTER TABLE media_meta ADD COLUMN manual_locked INTEGER NOT NULL DEFAULT 0",
        )?;
    }
    if !meta.contains("plot_source") {
        tx.execute_batch("ALTER TABLE media_meta ADD COLUMN plot_source TEXT NOT NULL DEFAULT ''")?;
    }
    Ok(())
}

pub fn apply_media_identity(
    path: &str,
    req: ApplyMediaIdentityRequest,
) -> Result<ChangeCount, String> {
    let key = req.content_key.trim();
    if key.is_empty() {
        return Err("缺少媒体内容标识".into());
    }
    let [code, actor, title, plot, caption] = [
        &req.code,
        &req.actor,
        &req.title,
        &req.plot_summary,
        &req.caption,
    ]
    .map(|field| field.as_deref().map(str::trim).filter(|s| !s.is_empty()));
    if [code, actor, title, plot, caption]
        .iter()
        .all(Option::is_none)
    {
        return Ok(ChangeCount { changed: 0 });
    }
    let changed = write(path, |tx| {
        if !has(tx, "content_files")? && !has(tx, "media_meta")? {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        tx.execute_batch(include_str!("schema.sql"))?;
        ensure_edit_columns(tx)?;
        library_views(tx, vec![])?;
        // The engine can fingerprint a selected file before the host indexes it.
        let changed = tx.execute(
            "INSERT INTO media_meta(content_key,full_path,rel_path,file_type,code,actor,title,plot_summary,caption,plot_source,updated_at)
             SELECT ?1,path,basename(coalesce(path,'')),
                    CASE kind_of(coalesce(path,''),NULL) WHEN 'image' THEN '图片' WHEN 'video' THEN '视频' END,
                    ?2,?3,?4,?5,?6,CASE WHEN ?5 IS NULL THEN '' ELSE 'web' END,strftime('%Y-%m-%dT%H:%M:%S','now','localtime')
             FROM (SELECT min(path) path FROM content_files WHERE content_key=?1 AND path<>'')
             WHERE 1
             ON CONFLICT(content_key) DO UPDATE SET
                code=coalesce(excluded.code,media_meta.code),
                actor=coalesce(excluded.actor,media_meta.actor),
                title=coalesce(excluded.title,media_meta.title),
                plot_source=CASE WHEN excluded.plot_summary IS NULL THEN media_meta.plot_source ELSE excluded.plot_source END,
                plot_summary=coalesce(excluded.plot_summary,media_meta.plot_summary),
                caption=coalesce(excluded.caption,media_meta.caption),
                updated_at=excluded.updated_at
             WHERE ?7 OR NOT coalesce(media_meta.manual_locked,0) OR (
                (excluded.actor IS NULL OR NOT present(media_meta.actor) OR excluded.actor=media_meta.actor)
                AND (excluded.plot_summary IS NULL OR NOT present(media_meta.plot_summary) OR excluded.plot_summary=media_meta.plot_summary)
                AND (excluded.caption IS NULL OR NOT present(media_meta.caption) OR excluded.caption=media_meta.caption))",
            params![key,code,actor,title,plot,caption,req.force_overwrite_locked.unwrap_or(false)],
        )?;
        if changed > 0 {
            refresh_metadata_fts(tx, key)?;
        }
        Ok(changed)
    })?;
    if changed == 0 {
        return Err(
            "已人工锁定，本次未写入。覆盖已有演员、剧情或画面描述前，请先解锁或确认强制覆盖。"
                .into(),
        );
    }
    Ok(ChangeCount { changed })
}

fn mirror_fts(tx: &Connection, ids: impl IntoIterator<Item = i64>) -> rusqlite::Result<()> {
    let mut copy = tx.prepare_cached(
        "INSERT INTO media_search_fts(rowid,content_key,full_path,code,actor,title,caption,plot_summary,tags_text)
         SELECT rowid,content_key,full_path,code,actor,title,caption,plot_summary,tags_text
         FROM media_fts WHERE rowid=?1",
    )?;
    for id in ids {
        copy.execute([id])?;
    }
    Ok(())
}

pub(crate) fn refresh_metadata_fts(tx: &Connection, key: &str) -> rusqlite::Result<()> {
    refresh_keys(tx, HashSet::from([key.to_owned()]))?;
    // media_fts is the engine's canonical FTS5 table. Mirror the alternate name when present.
    if has(tx, "media_search_fts")? {
        tx.execute("DELETE FROM media_search_fts WHERE content_key=?1", [key])?;
        mirror_fts(tx, [rowid(key)])?;
    }
    Ok(())
}

// Missing fields stay untouched. Explicit null clears the stored value.
fn patch_field<'de, D, T>(de: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(de).map(Some)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMediaMetadataRequest {
    content_key: String,
    #[serde(default, deserialize_with = "patch_field")]
    release_year: Option<Option<i32>>,
    actor: Option<String>,
    plot_summary: Option<String>,
    caption: Option<String>,
    subtitle_status: Option<String>,
    mosaic_status: Option<String>,
    manual_locked: Option<bool>,
}

pub fn update_media_metadata(
    path: &str,
    req: UpdateMediaMetadataRequest,
) -> Result<ChangeCount, String> {
    let key = req.content_key.trim();
    if key.is_empty() {
        return Err("缺少媒体内容标识".into());
    }
    let year = req.release_year.flatten().filter(|&y| y != 0);
    if year.is_some_and(|y| !(1970..=2030).contains(&y)) {
        return Err("发行/拍摄年份必须在 1970 到 2030 之间".into());
    }
    if !matches!(
        req.subtitle_status.as_deref(),
        None | Some("" | "external" | "embedded" | "hardsub" | "none")
    ) {
        return Err("字幕状态 subtitleStatus 无效".into());
    }
    if !matches!(
        req.mosaic_status.as_deref(),
        None | Some("" | "censored" | "uncensored")
    ) {
        return Err("有码/无码状态 mosaicStatus 无效".into());
    }
    let editing = req.actor.is_some()
        || req.subtitle_status.is_some()
        || req.mosaic_status.is_some()
        || req.plot_summary.is_some()
        || req.caption.is_some()
        || req.release_year.is_some();
    if !editing && req.manual_locked.is_none() {
        return Ok(ChangeCount { changed: 0 });
    }
    let locked = req.manual_locked.unwrap_or(editing);
    write(path, |tx| {
        if !has(tx, "content_files")? && !has(tx, "media_meta")? {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        tx.execute_batch(include_str!("schema.sql"))?;
        ensure_edit_columns(tx)?;
        let meta = columns(tx, "media_meta")?;
        if !meta.contains("release_year") {
            tx.execute_batch("ALTER TABLE media_meta ADD COLUMN release_year INTEGER")?;
        }
        for column in ["subtitle_status", "mosaic_status"] {
            if !meta.contains(column) {
                tx.execute_batch(&format!(
                    "ALTER TABLE media_meta ADD COLUMN {column} TEXT NOT NULL DEFAULT ''"
                ))?;
            }
        }
        library_views(tx, vec![])?;
        // Materialize indexed files on first edit, but never invent a row for a stale key.
        let changed = tx.execute(
            "INSERT INTO media_meta(content_key,full_path,rel_path,file_type,actor,plot_summary,caption,manual_locked,plot_source,updated_at,release_year,subtitle_status,mosaic_status)
             SELECT ?1,path,basename(coalesce(path,'')),
                    CASE kind_of(coalesce(path,''),NULL) WHEN 'image' THEN '图片' WHEN 'video' THEN '视频' END,
                    ?2,?3,?4,?5,CASE WHEN present(?3) THEN 'manual' ELSE '' END,strftime('%Y-%m-%dT%H:%M:%S','now','localtime'),?6,
                    coalesce(?8,''),coalesce(?9,'')
             FROM (SELECT min(path) path FROM content_files WHERE content_key=?1 AND path<>'')
             WHERE path IS NOT NULL OR EXISTS(SELECT 1 FROM media_meta WHERE content_key=?1)
             ON CONFLICT(content_key) DO UPDATE SET
                actor=coalesce(excluded.actor,media_meta.actor),
                plot_source=CASE WHEN ?3 IS NULL OR media_meta.plot_summary IS ?3 THEN media_meta.plot_source ELSE excluded.plot_source END,
                plot_summary=coalesce(excluded.plot_summary,media_meta.plot_summary),
                caption=coalesce(excluded.caption,media_meta.caption),
                release_year=CASE WHEN ?7 THEN excluded.release_year ELSE media_meta.release_year END,
                subtitle_status=coalesce(?8,media_meta.subtitle_status),
                mosaic_status=coalesce(?9,media_meta.mosaic_status),
                manual_locked=excluded.manual_locked,updated_at=excluded.updated_at
             WHERE (?2 IS NOT NULL AND media_meta.actor IS NOT ?2)
                OR (?3 IS NOT NULL AND media_meta.plot_summary IS NOT ?3)
                OR (?4 IS NOT NULL AND media_meta.caption IS NOT ?4)
                OR (?7 AND media_meta.release_year IS NOT ?6)
                OR (?8 IS NOT NULL AND media_meta.subtitle_status IS NOT ?8)
                OR (?9 IS NOT NULL AND media_meta.mosaic_status IS NOT ?9)
                OR media_meta.manual_locked IS NOT ?5",
            params![key, req.actor, req.plot_summary, req.caption, locked, year, req.release_year.is_some(),
                    req.subtitle_status, req.mosaic_status],
        )?;
        if changed > 0 {
            refresh_metadata_fts(tx, key)?;
        }
        Ok(ChangeCount { changed })
    })
}

pub fn edit(
    path: &str,
    keys: Vec<String>,
    tags: Vec<String>,
    add: bool,
) -> Result<ChangeCount, String> {
    let tags = clean_tags(tags);
    if tags.iter().any(|t| t.chars().count() > 24) {
        return Err("每个标签不能超过 24 个字符".into());
    }
    if tags.is_empty() || keys.is_empty() {
        return Ok(ChangeCount { changed: 0 });
    }
    let mut conn =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(message)?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(message)?;
    if !has(&conn, "content_files").map_err(message)?
        && !has(&conn, "media_meta").map_err(message)?
    {
        return Err("所选文件不是可识别的语义索引".into());
    }
    apply_edit(&mut conn, keys, tags, add).map_err(message)
}

#[cfg(test)]
mod tests;
