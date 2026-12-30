use crate::db;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom},
    path::Path,
    time::UNIX_EPOCH,
};

pub(super) struct Index {
    validated: bool,
    path_key: bool,
}

impl Index {
    pub(super) fn prepare(conn: &mut Connection) -> rusqlite::Result<Self> {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        db::prepare_media(&tx, vec![])?;
        let cols = db::columns(&tx, "content_files")?;
        tx.commit()?;
        Ok(Self {
            validated: cols.contains("size") && cols.contains("mtime_ns"),
            path_key: cols.contains("path_key"),
        })
    }

    pub(super) fn resolve(&self, conn: &Connection, path: &Path) -> Result<String, String> {
        let metadata = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
        if !path.is_absolute() || !metadata.is_file() {
            return Err("不是可直接读取的普通文件".into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if metadata.file_attributes()
                & (0x400 | 0x1000 | 0x4000 | 0x40000 | 0x100000 | 0x400000)
                != 0
            {
                return Err("跳过链接、加密或离线文件".into());
            }
        }
        let mtime = metadata
            .modified()
            .map_err(|e| e.to_string())?
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos() as i64;
        let raw = path.to_string_lossy();
        let name = raw.to_lowercase();
        let column = if self.path_key {
            "path_key=?1"
        } else {
            "path=?1 COLLATE NOCASE"
        };
        let check = if self.validated {
            "AND size=?2 AND mtime_ns=?3"
        } else {
            ""
        };
        let sql = format!("SELECT content_key FROM content_files WHERE {column} AND content_key<>'' {check} LIMIT 1");
        let lookup = || -> rusqlite::Result<Option<String>> {
            let mut q = conn.prepare_cached(&sql)?;
            if self.validated {
                q.query_row(params![name, metadata.len(), mtime], |r| r.get(0))
                    .optional()
            } else {
                let key = q.query_row([&name], |r| r.get(0)).optional()?;
                if key.is_some() {
                    return Ok(key);
                }
                conn.prepare_cached(
                    "SELECT content_key FROM media_meta WHERE full_path=? COLLATE NOCASE LIMIT 1",
                )?
                .query_row([&raw], |r| r.get(0))
                .optional()
            }
        };
        if let Some(key) = lookup().map_err(|e| e.to_string())? {
            return Ok(key);
        }
        fingerprint(path, metadata.len(), mtime, &name).map_err(|e| e.to_string())
    }
}

// Match SemanticCache.content_key for a selected file not yet in content_files.
// Never identify a large file from the three sample blocks alone.
fn fingerprint(path: &Path, size: u64, mtime: i64, name: &str) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    const BLOCK: u64 = 512 * 1024;
    if size <= 4 * BLOCK {
        io::copy(&mut file, &mut hash)?;
        return Ok(format!("v2:video:f:{size}:{:x}", hash.finalize()));
    }
    let mut bytes = vec![0u8; BLOCK as usize];
    for pos in [0, size / 2 - BLOCK / 2, size - BLOCK] {
        file.seek(SeekFrom::Start(pos))?;
        file.read_exact(&mut bytes)?;
        hash.update(&bytes);
    }
    let (dev, ino) = file_id(&file)?;
    let quote = if name.contains('\'') && !name.contains('"') {
        '"'
    } else {
        '\''
    };
    let name = name
        .replace('\\', "\\\\")
        .replace(quote, &format!("\\{quote}"));
    let identity = format!("({dev}, {ino}, {mtime}, {quote}{name}{quote})");
    Ok(format!(
        "v2:video:s:{size}:{:x}|{:x}",
        hash.finalize(),
        Sha256::digest(identity)
    ))
}

#[cfg(windows)]
fn file_id(file: &File) -> io::Result<(u64, u64)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns a live handle and info is writable until the synchronous call returns.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((
        info.dwVolumeSerialNumber as u64,
        (info.nFileIndexHigh as u64) << 32 | info.nFileIndexLow as u64,
    ))
}

#[cfg(unix)]
fn file_id(file: &File) -> io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let stat = file.metadata()?;
    Ok((stat.dev(), stat.ino()))
}
