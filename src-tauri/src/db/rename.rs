use super::*;
use std::{fs, io, path::PathBuf};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameMediaFileRequest {
    pub content_key: String,
    pub path: String,
    pub new_stem: String,
    pub rename_companions: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameMediaFileResult {
    pub ok: bool,
    pub old_path: String,
    pub new_path: String,
    pub new_name: String,
    pub renamed_companions: Vec<String>,
    pub summary: String,
}

fn validate_stem(stem: &str) -> Result<(), String> {
    let device = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if stem.trim().is_empty()
        || stem != stem.trim()
        || stem.starts_with('.')
        || stem.ends_with('.')
        || stem.contains("..")
        || stem.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || stem.chars().any(char::is_control)
        || matches!(
            device.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        || ["COM", "LPT"].iter().any(|prefix| {
            device.strip_prefix(prefix).is_some_and(|suffix| {
                matches!(
                    suffix,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        })
    {
        return Err("新文件名为空、含非法字符或使用了 Windows 保留名称".into());
    }
    Ok(())
}

struct Rename {
    from: PathBuf,
    to: PathBuf,
}

fn same_path(a: &Path, b: &Path) -> bool {
    a == b
        || (cfg!(windows)
            && normalized(&a.to_string_lossy()) == normalized(&b.to_string_lossy())
            && a.canonicalize()
                .is_ok_and(|p| b.canonicalize().is_ok_and(|q| p == q)))
}

impl Rename {
    fn prepare(from: PathBuf, stem: &str) -> Result<Self, String> {
        if !fs::symlink_metadata(&from).is_ok_and(|m| m.is_file()) {
            return Err(format!("原路径不是常规文件：{}", from.display()));
        }
        let ext = from
            .extension()
            .and_then(|e| e.to_str())
            .ok_or("无效扩展名")?;
        let to = from.with_file_name(format!("{stem}.{ext}"));
        if from.parent() != to.parent() {
            return Err("文件必须留在原目录".into());
        }
        match fs::symlink_metadata(&to) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("无法检查目标文件：{e}")),
            Ok(m) if m.is_file() && same_path(&from, &to) => {}
            Ok(_) => return Err(format!("目标已存在，不能覆盖：{}", to.display())),
        }
        Ok(Self { from, to })
    }
}

fn plan(req: &RenameMediaFileRequest) -> Result<Vec<Rename>, String> {
    validate_stem(&req.new_stem)?;
    let file = crate::media_path(req.path.clone())?;
    if req.content_key.trim().is_empty()
        || file.components().any(|c| match c {
            std::path::Component::ParentDir => true,
            std::path::Component::Normal(part) => part.to_string_lossy().contains(':'),
            _ => false,
        })
    {
        return Err("媒体标识或路径无效".into());
    }
    let mut moves = vec![Rename::prepare(file.clone(), &req.new_stem)?];
    if req.rename_companions.unwrap_or(true) {
        let stem = file.file_stem().unwrap().to_string_lossy().to_lowercase();
        let entries = fs::read_dir(file.parent().unwrap()).map_err(|e| e.to_string())?;
        for entry in entries {
            let path = entry.map_err(|e| e.to_string())?.path();
            let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
                continue;
            };
            if matches!(
                ext.to_ascii_lowercase().as_str(),
                "srt" | "ass" | "ssa" | "vtt" | "sub" | "idx" | "nfo"
            ) && path
                .file_stem()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s.to_lowercase() == stem)
            {
                moves.push(Rename::prepare(path, &req.new_stem)?);
            }
        }
        moves[1..].sort_by(|a, b| a.from.cmp(&b.from));
    }
    Ok(moves)
}

// The preflight alone cannot prevent a racing writer, including during rollback.
// Never use std::fs::rename here: it can replace an existing destination.
#[cfg(windows)]
fn move_new(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let (from, to) = (wide(from), wide(to));
    // SAFETY: Both buffers are NUL-terminated and live for the call. No replace flag.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn move_new(from: &Path, to: &Path) -> io::Result<()> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};
    Ok(renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE)?)
}

#[cfg(not(any(windows, target_os = "linux")))]
fn move_new(_: &Path, _: &Path) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "当前系统不支持安全重命名",
    ))
}

pub fn rename_media_file(
    db_path: &str,
    req: RenameMediaFileRequest,
) -> Result<RenameMediaFileResult, String> {
    let moves = plan(&req)?;
    let new_path = moves[0].to.to_str().ok_or("目标路径无效")?.to_owned();
    let new_name = basename(&new_path).to_owned();
    let key = &req.content_key;
    let mut done: Vec<&Rename> = Vec::new();
    let result = write(db_path, |tx| {
        let indexed = has(tx, "content_files")?;
        tx.execute_batch(include_str!("../schema.sql"))?;
        if !indexed {
            tx.execute_batch(
                "CREATE TEMP VIEW content_files AS SELECT NULL content_key, NULL path WHERE 0",
            )?;
        }
        // The two tables may use different separators or casing. Resolve aliases before
        // moving the file, then update only the exact spellings we verified.
        let indexed_path = |sql: &str| -> rusqlite::Result<Option<String>> {
            let mut stmt = tx.prepare(sql)?;
            for path in stmt.query_map([key], |row| row.get::<_, String>(0))? {
                let path = path?;
                if same_path(Path::new(&path), &moves[0].from) {
                    return Ok(Some(path));
                }
            }
            Ok(None)
        };
        let old_file =
            indexed_path("SELECT path FROM content_files WHERE content_key=?1 AND path<>''")?;
        let old_meta = indexed_path(
            "SELECT full_path FROM media_meta WHERE content_key=?1 AND full_path<>''",
        )?;
        if old_file.is_none() && old_meta.is_none() {
            return Err(rusqlite::Error::UserFunctionError(
                "内容标识与原路径不匹配，请刷新索引".into(),
            ));
        }
        for item in &moves {
            if item.from != item.to {
                move_new(&item.from, &item.to).map_err(|e| {
                    rusqlite::Error::UserFunctionError(
                        format!("重命名 {} 失败：{e}", item.from.display()).into(),
                    )
                })?;
                done.push(item);
            }
        }
        if let Some(old_file) = old_file {
            if columns(tx, "content_files")?.contains("path_key") {
                let path_key = if cfg!(windows) {
                    new_path.replace('/', "\\").to_lowercase()
                } else {
                    new_path.to_lowercase()
                };
                tx.execute("UPDATE content_files SET path=?3,path_key=?4 WHERE content_key=?1 AND path=?2 COLLATE BINARY",
                    params![key, old_file, new_path, path_key])?;
            } else {
                tx.execute("UPDATE content_files SET path=?3 WHERE content_key=?1 AND path=?2 COLLATE BINARY",
                    params![key, old_file, new_path])?;
            }
        }
        tx.execute("INSERT INTO media_meta(content_key,full_path,rel_path,file_type) VALUES(?1,?3,?4,?5)
                    ON CONFLICT(content_key) DO UPDATE SET full_path=excluded.full_path,rel_path=excluded.rel_path
                    WHERE media_meta.full_path=?2 COLLATE BINARY",
            params![key, old_meta, new_path, new_name, media_kind(&moves[0].to)])?;
        refresh_batch_fts(tx, HashSet::from([key.clone()]))
    });
    // write() includes COMMIT, so a deferred constraint or a failed commit also unwinds disk changes.
    if let Err(mut error) = result {
        for item in done.iter().rev() {
            if let Err(e) = move_new(&item.to, &item.from) {
                error.push_str(&format!(
                    "；回滚失败 {} → {}：{e}",
                    item.to.display(),
                    item.from.display()
                ));
            }
        }
        return Err(error);
    }
    let renamed_companions: Vec<_> = moves[1..]
        .iter()
        .filter(|m| m.from != m.to)
        .map(|m| m.to.to_string_lossy().into_owned())
        .collect();
    let summary = format!(
        "已同步索引，重命名 {} 个文件（含 {} 个伴随文件）",
        done.len(),
        renamed_companions.len()
    );
    Ok(RenameMediaFileResult {
        ok: true,
        old_path: req.path,
        new_path,
        new_name,
        renamed_companions,
        summary,
    })
}
