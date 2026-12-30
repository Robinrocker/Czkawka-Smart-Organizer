use super::*;

fn sample() -> (tempfile::TempDir, String) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir
        .path()
        .join("临时.sqlite")
        .to_string_lossy()
        .into_owned();
    let conn = Connection::open(&db).unwrap();
    conn.execute_batch(r"
        PRAGMA journal_mode=WAL;
        CREATE TABLE content_files(path_key TEXT PRIMARY KEY,path TEXT,content_key TEXT,updated_at TEXT);
        CREATE INDEX idx_cf_ckey ON content_files(content_key);
        CREATE TABLE content_features(content_key TEXT PRIMARY KEY,kind TEXT);
        INSERT INTO content_files VALUES('1','D:\图\猫_1.jpg','key-a','2'),
        ('2','E:\副本\猫.jpg','key-a','1'),('3','D:\图库\猫.mp4','key-b','1'),
        ('4','D:\图\notes.txt','key-c','1');
        INSERT INTO content_features VALUES('key-a','image'),('key-b','video'),('key-c','doc');
    ").unwrap();
    (dir, db)
}

#[test]
fn video_attributes_migrate_only_on_valid_edits_and_preserve_other_fields() {
    use serde_json::json;
    let (_tmp, path) = sample();
    let db = Connection::open(&path).unwrap();
    db.execute_batch(include_str!("../schema.sql")).unwrap();
    db.execute_batch(
        "ALTER TABLE media_meta DROP COLUMN subtitle_status;
                      ALTER TABLE media_meta DROP COLUMN mosaic_status;",
    )
    .unwrap();
    let page = |input| search(&path, serde_json::from_value(input).unwrap()).unwrap();
    let save = |input| update_media_metadata(&path, serde_json::from_value(input).unwrap());
    let video = || json!(page(json!({"fileType":"video"})).items[0]);
    assert_eq!(video()["subtitleStatus"], "");
    assert_eq!(video()["mosaicStatus"], "");
    assert_eq!(page(json!({"subtitleStatus":"has"})).total, 0);
    assert_eq!(
        page(json!({"subtitleStatus":"none","mosaicStatus":"unknown"})).total,
        1
    );
    for bad in [
        json!({"contentKey":"key-b","subtitleStatus":"has","actor":"bad"}),
        json!({"contentKey":"key-b","mosaicStatus":"unknown","subtitleStatus":"external"}),
    ] {
        assert!(save(bad).is_err());
    }
    let edit = json!({"contentKey":"key-b","subtitleStatus":"external","mosaicStatus":"censored"});
    db.execute_batch("CREATE TABLE media_search_fts(broken TEXT)")
        .unwrap();
    assert!(save(edit.clone()).is_err());
    let fields = columns(&db, "media_meta").unwrap();
    assert!(!fields.contains("subtitle_status") && !fields.contains("mosaic_status"));
    db.execute_batch("DROP TABLE media_search_fts").unwrap();
    assert_eq!(save(edit.clone()).unwrap().changed, 1);
    assert_eq!(save(edit).unwrap().changed, 0);
    assert_eq!(video()["manualLocked"], true);
    for status in ["embedded", "hardsub", "none", ""] {
        assert_eq!(
            save(json!({"contentKey":"key-b","subtitleStatus":status}))
                .unwrap()
                .changed,
            1
        );
        assert_eq!(video()["subtitleStatus"], status);
        assert_eq!(video()["mosaicStatus"], "censored");
    }
    for status in ["uncensored", ""] {
        save(json!({"contentKey":"key-b","mosaicStatus":status,"manualLocked":false})).unwrap();
        assert_eq!(video()["mosaicStatus"], status);
        assert_eq!(video()["manualLocked"], false);
    }
}

#[test]
fn video_status_filters_match_fts_paging_counts_and_task_paths() {
    use serde_json::json;
    let (_tmp, path) = sample();
    let db = Connection::open(&path).unwrap();
    db.execute_batch(include_str!("../schema.sql")).unwrap();
    db.execute_batch(
        "INSERT INTO media_meta(content_key,full_path,title,subtitle_status,mosaic_status) VALUES
          ('a','C:/a.mp4','样本影片','external','censored'),
          ('b','C:/b.mp4','样本影片','embedded','uncensored'),
          ('c','C:/c.mp4','样本影片','hardsub',''),
          ('d','C:/d.mp4','样本影片','none','censored'),
          ('e','C:/e.mp4','样本影片','',''),
          ('f','C:/f.jpg','样本影片','external','uncensored'),
          ('g','C:/g.jpg','样本影片','','');",
    )
    .unwrap();
    for key in ["a", "b", "c", "d", "e", "f", "g"] {
        refresh_metadata_fts(&db, key).unwrap();
    }
    let params = |v| serde_json::from_value::<SearchParams>(v).unwrap();
    for query in ["样本影片", "样本"] {
        for (mut input, keys) in [
            (json!({"subtitleStatus":"has"}), "abc"),
            (json!({"subtitleStatus":"none"}), "de"),
            (json!({"mosaicStatus":"censored"}), "ad"),
            (json!({"mosaicStatus":"uncensored"}), "b"),
            (json!({"mosaicStatus":"unknown"}), "ce"),
            (
                json!({"subtitleStatus":"has","mosaicStatus":"unknown"}),
                "c",
            ),
            (json!({"subtitleStatus":"all","mosaicStatus":""}), "abcdefg"),
            (json!({"fileType":"image","subtitleStatus":"none"}), ""),
        ] {
            input["query"] = json!(query);
            let all = search(&path, params(input.clone())).unwrap();
            assert_eq!(
                all.items
                    .iter()
                    .map(|i| i.content_key.as_str())
                    .collect::<String>(),
                keys
            );
            input["limit"] = json!(1);
            input["offset"] = json!(99);
            let empty = search(&path, params(input.clone())).unwrap();
            assert!(empty.items.is_empty());
            assert_eq!(empty.total, keys.len());
            assert_eq!(all.total, keys.len());
            assert_eq!(
                matched_paths(&path, params(input)).unwrap(),
                all.items
                    .into_iter()
                    .map(|i| i.full_path)
                    .collect::<Vec<_>>()
            );
        }
    }
    for invalid in [
        json!({"subtitleStatus":"external"}),
        json!({"mosaicStatus":"bad"}),
    ] {
        assert!(search(&path, params(invalid.clone())).is_err());
        assert!(matched_paths(&path, params(invalid)).is_err());
    }
}

#[test]
fn compilation_hints_match_only_distinct_actors_or_filename_markers() {
    for word in [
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
        "BeSt",
        "(BEST)",
        "a-Best-b",
        "a best b",
    ] {
        assert!(
            compilation_hint(&format!("D:/video/{word}.mp4"), ""),
            "{word}"
        );
    }
    for name in ["bestie", "mybest", "BEST2", "plain"] {
        assert!(!compilation_hint(
            &format!(r"D:\合集\{name}.mp4"),
            "甲,乙、甲， 乙 //"
        ));
    }
    for separator in ['、', '，', ',', '/', '／'] {
        assert!(!compilation_hint(
            "plain.mp4",
            &format!("甲、甲、乙、 乙 {separator}丙")
        ));
        assert!(compilation_hint(
            "plain.mp4",
            &format!("甲、甲、乙、丙 {separator}丁")
        ));
    }
}

#[test]
fn compilation_status_filters_before_paging_and_matches_task_paths() {
    use serde_json::json;
    let (_tmp, path) = sample();
    let db = Connection::open(&path).unwrap();
    let params = |input| serde_json::from_value::<SearchParams>(input).unwrap();
    let page = |input| search(&path, params(input)).unwrap();
    db.execute_batch(
        "INSERT INTO content_files VALUES
        ('5','D:/1.mp4','tag1','1'),('6','D:/2.mp4','tag2','1'),
        ('7','D:/3.mp4','credits','1'),('8','D:/4-BEST.mp4','name','1')",
    )
    .unwrap();
    assert_eq!(page(json!({"compilationStatus":"only"})).total, 1);
    assert!(!has(&db, "media_meta").unwrap() && !has(&db, "media_tags").unwrap());
    db.execute_batch(include_str!("../schema.sql")).unwrap();
    db.execute_batch(
        "INSERT INTO media_tags(content_key,tag,source) VALUES
        ('tag1','合集','manual'),('tag2','精选','nfo'),('key-b','非合集','manual');
        INSERT INTO media_meta(content_key,actor) VALUES
        ('credits','甲、乙/乙／丙、丁'),('key-b','甲、乙,甲、丙')",
    )
    .unwrap();
    for input in [
        json!({}),
        json!({"compilationStatus":null}),
        json!({"compilationStatus":""}),
        json!({"compilationStatus":"all"}),
    ] {
        let all = page(input);
        assert_eq!(all.total, 6);
        for item in all.items {
            let expected = matches!(
                item.content_key.as_str(),
                "tag1" | "tag2" | "credits" | "name"
            );
            assert_eq!(
                json!(item)["isCompilation"],
                expected,
                "{}",
                item.content_key
            );
        }
    }
    for (status, expected, count) in [("only", true, 4), ("exclude", false, 2)] {
        let input = json!({"compilationStatus":status});
        let result = page(input.clone());
        assert_eq!(result.total, count);
        assert!(result.items.iter().all(|i| i.is_compilation == expected));
        assert_eq!(
            matched_paths(&path, params(input)).unwrap(),
            result
                .items
                .iter()
                .map(|i| i.full_path.clone())
                .collect::<Vec<_>>()
        );
        let paged = page(json!({"compilationStatus":status,"limit":1,"offset":1}));
        assert_eq!(paged.total, count);
        assert_eq!(paged.items[0].content_key, result.items[1].content_key);
        assert_eq!(
            page(json!({"compilationStatus":status,"offset":99})).total,
            count
        );
    }
    let err = search(&path, params(json!({"compilationStatus":"unknown"})))
        .err()
        .unwrap();
    assert!(err.contains("compilationStatus"));
}

fn rename_sample() -> (tempfile::TempDir, String, RenameMediaFileRequest) {
    let (tmp, db) = sample();
    let conn = Connection::open(&db).unwrap();
    conn.execute_batch(include_str!("../schema.sql")).unwrap();
    conn.execute_batch(
        "DELETE FROM content_files;
         CREATE VIRTUAL TABLE media_search_fts USING fts5(content_key UNINDEXED,full_path,code,actor,title,caption,plot_summary,tags_text,tokenize='trigram');"
    ).unwrap();
    for ext in ["MP4", "srt", "NFO", "txt", "en.srt"] {
        std::fs::write(tmp.path().join(format!("OldClip.{ext}")), ext).unwrap();
    }
    let path = tmp.path().join("OldClip.MP4").to_str().unwrap().to_owned();
    conn.execute("INSERT INTO content_files VALUES('old',?1,'k','')", [&path])
        .unwrap();
    conn.execute("INSERT INTO media_meta(content_key,full_path,code,actor) VALUES('k',?1,'ABC-123','演员甲')", [&path]).unwrap();
    refresh_metadata_fts(&conn, "k").unwrap();
    let req = serde_json::from_value(serde_json::json!({
        "path": path, "contentKey": "k", "newStem": "ABC-123 新影片"
    }))
    .unwrap();
    (tmp, db, req)
}

#[test]
fn rename_media_file_syncs_companions_paths_and_both_fts() {
    let (tmp, db, req) = rename_sample();
    let result = rename_media_file(&db, req).unwrap();
    assert!(result.ok && !Path::new(&result.old_path).exists());
    assert_eq!(result.new_name, "ABC-123 新影片.MP4");
    assert_eq!(result.renamed_companions.len(), 2);
    for ext in ["MP4", "srt", "NFO"] {
        let file = tmp.path().join(format!("ABC-123 新影片.{ext}"));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), ext);
        assert!(!tmp.path().join(format!("OldClip.{ext}")).exists());
        if ext != "MP4" {
            assert!(result
                .renamed_companions
                .contains(&file.to_str().unwrap().to_owned()));
        }
    }
    for ext in ["txt", "en.srt"] {
        assert!(tmp.path().join(format!("OldClip.{ext}")).is_file());
    }
    let conn = Connection::open(&db).unwrap();
    let (path, path_key): (String, String) = conn
        .query_row("SELECT path,path_key FROM content_files", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(path, result.new_path);
    assert_eq!(path_key, path.to_lowercase());
    assert_eq!(
        conn.query_row(
            "SELECT full_path FROM media_meta WHERE code='ABC-123' AND actor='演员甲'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        path
    );
    for table in ["media_fts", "media_search_fts"] {
        let count = |term| {
            conn.query_row(
                &format!("SELECT count(*) FROM {table} WHERE {table} MATCH ?1"),
                [term],
                |r| r.get::<_, i64>(0),
            )
            .unwrap()
        };
        assert_eq!(count("新影片"), 1);
        assert_eq!(count("OldClip"), 0);
    }
}

#[test]
fn rename_media_file_case_only_can_leave_companions_and_preferred_copy_alone() {
    let (tmp, db, mut req) = rename_sample();
    let conn = Connection::open(&db).unwrap();
    conn.execute("UPDATE media_meta SET full_path='preferred.mp4'", [])
        .unwrap();
    req.new_stem = "oldCLIP".into();
    req.rename_companions = Some(false);
    let result = rename_media_file(&db, req).unwrap();
    assert!(result.renamed_companions.is_empty());
    let names: HashSet<_> = tmp
        .path()
        .read_dir()
        .unwrap()
        .map(|f| f.unwrap().file_name().into_string().unwrap())
        .collect();
    assert!(names.contains("oldCLIP.MP4") && names.contains("OldClip.NFO"));
    assert_eq!(
        conn.query_row("SELECT full_path FROM media_meta", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "preferred.mp4"
    );
    assert!(conn
        .query_row("SELECT full_path FROM media_fts", [], |r| r
            .get::<_, String>(0))
        .unwrap()
        .contains(&result.new_path));
}

#[test]
fn rename_media_file_rejects_unsafe_names_unindexed_files_and_collisions() {
    let (tmp, db, req) = rename_sample();
    for stem in [
        "", "  ", " a", "a ", ".a", "a.", "a..b", "../out", r"..\out", "a/b", r"a\b", "a:b", "a*",
        "a?", "a\"", "a<", "a>", "a|", "a\nb", "a\0b", "con", "PrN.foo", "AUX", "nul", "com1",
        "com9.x", "lpt1", "LPT9", "COM¹",
    ] {
        let attempt = RenameMediaFileRequest {
            content_key: "k".into(),
            path: req.path.clone(),
            new_stem: stem.into(),
            rename_companions: None,
        };
        assert!(
            rename_media_file(&db, attempt)
                .unwrap_err()
                .contains("新文件名"),
            "{stem:?}"
        );
    }
    for stem in ["safe", "target", "file", "subtitle"] {
        let mut attempt = RenameMediaFileRequest {
            content_key: "k".into(),
            path: req.path.clone(),
            new_stem: stem.into(),
            rename_companions: None,
        };
        match stem {
            "safe" => attempt.content_key = "wrong".into(),
            "target" => std::fs::write(tmp.path().join("target.MP4"), "keep").unwrap(),
            "file" => attempt.path = tmp.path().join("OldClip.txt").to_str().unwrap().into(),
            _ => std::fs::write(tmp.path().join("subtitle.srt"), "keep").unwrap(),
        }
        assert!(rename_media_file(&db, attempt).is_err());
        assert!(Path::new(&req.path).exists());
    }
    for name in ["target.MP4", "subtitle.srt"] {
        assert_eq!(
            std::fs::read_to_string(tmp.path().join(name)).unwrap(),
            "keep"
        );
    }
    assert!(!tmp.path().join("subtitle.MP4").exists());
}

#[test]
fn rename_media_file_rolls_back_disk_and_index_on_fts_failure() {
    let (tmp, db, req) = rename_sample();
    let conn = Connection::open(&db).unwrap();
    conn.execute_batch("DROP TABLE media_search_fts; CREATE TABLE media_search_fts(broken TEXT)")
        .unwrap();
    let old = req.path.clone();
    assert!(rename_media_file(&db, req)
        .unwrap_err()
        .contains("content_key"));
    for ext in ["MP4", "NFO", "srt"] {
        assert_eq!(
            std::fs::read_to_string(tmp.path().join(format!("OldClip.{ext}"))).unwrap(),
            ext
        );
        assert!(!tmp.path().join(format!("ABC-123 新影片.{ext}")).exists());
    }
    for sql in [
        "SELECT path FROM content_files WHERE path_key='old'",
        "SELECT full_path FROM media_meta",
        "SELECT full_path FROM media_fts",
    ] {
        assert_eq!(
            conn.query_row(sql, [], |r| r.get::<_, String>(0)).unwrap(),
            old
        );
    }
}

#[cfg(windows)]
#[test]
fn rename_media_file_resolves_windows_metadata_path_spelling() {
    let (_tmp, db, req) = rename_sample();
    let conn = Connection::open(&db).unwrap();
    conn.execute(
        "UPDATE media_meta SET full_path=?1",
        [req.path.to_uppercase().replace('\\', "/")],
    )
    .unwrap();
    let result = rename_media_file(&db, req).unwrap();
    assert_eq!(
        conn.query_row("SELECT full_path FROM media_meta", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        result.new_path
    );
}

#[cfg(windows)]
#[test]
fn rename_media_file_restores_earlier_moves_when_last_companion_is_locked() {
    use std::os::windows::fs::OpenOptionsExt;
    let (tmp, db, req) = rename_sample();
    let _lock = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(tmp.path().join("OldClip.srt"))
        .unwrap();
    assert!(rename_media_file(&db, req)
        .unwrap_err()
        .contains("OldClip.srt"));
    for ext in ["MP4", "NFO", "srt"] {
        assert!(tmp.path().join(format!("OldClip.{ext}")).is_file());
        assert!(!tmp.path().join(format!("ABC-123 新影片.{ext}")).exists());
    }
}

#[test]
fn purge_missing_skips_offline_roots_and_preserves_shared_metadata() {
    let (tmp, db) = sample();
    let conn = Connection::open(&db).unwrap();
    conn.execute_batch(include_str!("../schema.sql")).unwrap();
    conn.execute_batch("DELETE FROM content_files").unwrap();
    let offline = ('A'..='Z')
        .rev()
        .map(|d| format!("{d}:\\"))
        .find(|p| !Path::new(p).exists())
        .unwrap();
    let missing = tmp.path().join("gone.mp4").to_str().unwrap().to_owned();
    let detached = format!("{offline}offline.mp4");
    conn.execute(
        "INSERT INTO content_files VALUES('1',?1,'k',''),('2',?2,'k','')",
        [&detached, &missing],
    )
    .unwrap();
    conn.execute("INSERT INTO media_meta(content_key,full_path,actor) VALUES('k',?1,'kept'),('meta',?2,'offline')", [&missing,&format!("{offline}meta.mp4")]).unwrap();
    assert_eq!(
        remove_missing_media_item(&db, "k", &detached)
            .err()
            .unwrap(),
        OFFLINE_DISK
    );
    assert_eq!(purge_missing_media_items(&db, vec![]).unwrap().changed, 1);
    assert_eq!(purge_missing_media_items(&db, vec![]).unwrap().changed, 0);
    assert_eq!(
        conn.query_row("SELECT path FROM content_files", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        detached
    );
    assert_eq!(
        conn.query_row(
            "SELECT full_path FROM media_meta WHERE actor='kept'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        detached
    );
    assert_eq!(
        conn.query_row("SELECT count(*) FROM media_meta", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
}

#[test]
fn remove_missing_checks_the_exact_indexed_copy_and_preserves_live_files() {
    let (tmp, db) = sample();
    let conn = Connection::open(&db).unwrap();
    conn.execute_batch(include_str!("../schema.sql")).unwrap();
    conn.execute_batch(
        "DELETE FROM content_files;
         CREATE TABLE face_embeddings(content_key TEXT);
         CREATE VIRTUAL TABLE media_search_fts USING fts5(content_key UNINDEXED,full_path,code,actor,title,caption,plot_summary,tags_text,tokenize='trigram');",
    ).unwrap();
    let path = |name: &str| tmp.path().join(name).to_string_lossy().into_owned();
    let live = path("live.mp4");
    let missing = path("Missing.mp4");
    std::fs::write(&live, b"keep me").unwrap();
    for key in ["keep", "gone"] {
        let file = if key == "keep" {
            &missing
        } else {
            &path("gone.mp4")
        };
        conn.execute("INSERT INTO content_files VALUES(?1,?2,?1,'')", [key, file])
            .unwrap();
        conn.execute(
            "INSERT INTO media_meta(content_key,full_path,actor) VALUES(?1,?2,'演员甲')",
            [key, file],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_tags(content_key,tag,source) VALUES(?1,'测试','manual')",
            [key],
        )
        .unwrap();
        conn.execute("INSERT INTO face_embeddings VALUES(?1)", [key])
            .unwrap();
        refresh_metadata_fts(&conn, key).unwrap();
    }
    conn.execute(
        "INSERT INTO content_files VALUES('copy',?1,'keep','')",
        [&live],
    )
    .unwrap();
    let remove =
        |key: &str, path: &str| remove_missing_media_item(&db, key, path).map(|r| r.changed);
    assert_eq!(
        remove("keep", &live).unwrap_err(),
        "文件仍然存在，不可作为失效项移除"
    );
    assert_eq!(remove("gone", &missing).unwrap(), 0);
    assert_eq!(remove("keep", &path("missing.MP4")).unwrap(), 1);
    assert_eq!(remove("keep", &missing).unwrap(), 0);
    assert_eq!(remove("gone", &path("gone.mp4")).unwrap(), 1);
    for table in [
        "content_files",
        "media_meta",
        "media_tags",
        "media_fts",
        "media_search_fts",
        "face_embeddings",
    ] {
        let sql = format!("SELECT content_key FROM {table}");
        let mut stmt = conn.prepare(&sql).unwrap();
        let keys = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(keys, ["keep"], "{table}");
    }
    for table in ["media_meta", "media_fts", "media_search_fts"] {
        let sql = format!("SELECT full_path FROM {table} WHERE actor='演员甲'");
        assert_eq!(
            conn.query_row(&sql, [], |r| r.get::<_, String>(0)).unwrap(),
            live
        );
    }
    let rollback = path("rollback.mp4");
    conn.execute(
        "INSERT INTO content_files VALUES('rollback',?1,'keep','')",
        [&rollback],
    )
    .unwrap();
    conn.execute_batch("DROP TABLE media_search_fts; CREATE TABLE media_search_fts(broken TEXT)")
        .unwrap();
    assert!(remove("keep", &rollback)
        .unwrap_err()
        .contains("content_key"));
    assert_eq!(
        conn.query_row(
            "SELECT path FROM content_files WHERE path_key='rollback'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        rollback
    );
    assert_eq!(std::fs::read(&live).unwrap(), b"keep me");
}

#[test]
fn purge_scopes_both_sources_and_counts_unique_missing_paths() {
    let (tmp, db) = sample();
    let conn = Connection::open(&db).unwrap();
    conn.execute_batch(include_str!("../schema.sql")).unwrap();
    conn.execute_batch("DELETE FROM content_files").unwrap();
    let path = |name: &str| tmp.path().join(name).to_string_lossy().into_owned();
    let live = path("live.mp4");
    std::fs::write(&live, b"safe").unwrap();
    for (key, name) in [
        ("copy", "A/sub/first.mp4"),
        ("copy", "A/second.mp4"),
        ("copy", "live.mp4"),
        ("other", "AB/other.mp4"),
    ] {
        conn.execute(
            "INSERT INTO content_files VALUES(?1,?2,?3,'')",
            [name, &path(name), key],
        )
        .unwrap();
    }
    for (key, name) in [
        ("copy", "A/sub/first.mp4"),
        ("only", "A/meta.mp4"),
        ("outside", "AB/meta.mp4"),
    ] {
        conn.execute(
            "INSERT INTO media_meta(content_key,full_path) VALUES(?1,?2)",
            [key, &path(name)],
        )
        .unwrap();
    }
    let root = path("a/").replace('\\', "/");
    let purge = |roots| purge_missing_media_items(&db, roots).map(|r| r.changed);
    assert!(purge(vec!["  ".into()]).is_err());
    assert_eq!(purge(vec![root.clone()]).unwrap(), 3);
    assert_eq!(purge(vec![root]).unwrap(), 0);
    assert_eq!(
        conn.query_row(
            "SELECT full_path FROM media_meta WHERE content_key='copy'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        live
    );
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM media_meta WHERE content_key='outside'",
            [],
            |r| r.get::<_, usize>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(purge(vec![]).unwrap(), 2);
    assert_eq!(purge(vec![]).unwrap(), 0);
    assert_eq!(std::fs::read(live).unwrap(), b"safe");
}

#[test]
fn batch_actor_merges_selection_and_folder_and_refreshes_both_indexes() {
    use serde_json::json;
    let (_tmp, db) = sample();
    let conn = Connection::open(&db).unwrap();
    conn.execute_batch(include_str!("../schema.sql")).unwrap();
    conn.execute_batch(r"
        ALTER TABLE media_meta DROP COLUMN manual_locked;
        INSERT INTO content_files VALUES ('5','C:\A\sub\new.mp4','new','1'),
            ('6','C:\AB\other.mp4','other','1'),('7','C:\A\readme.txt','notes','1');
        INSERT INTO media_meta(content_key,full_path,actor,title) VALUES
            ('key-a','D:\图\猫_1.jpg',' 甲 /乙，丙, 丁／戊','保留标题'),
            ('meta','C:\A\only.mp4','舊名',NULL);
        CREATE VIRTUAL TABLE media_search_fts USING fts5(content_key UNINDEXED,full_path,code,actor,title,caption,plot_summary,tags_text,tokenize='trigram');
    ").unwrap();
    let apply =
        |value| batch_assign_actor(&db, serde_json::from_value(value).unwrap()).map(|r| r.changed);
    for invalid in [
        json!({"actor":"  ","contentKeys":["key-a"]}),
        json!({"actor":"甲","folderPath":"  ","contentKeys":[]}),
        json!({"actor":"甲","mode":"bad","contentKeys":["key-a"]}),
    ] {
        assert!(apply(invalid).is_err());
    }
    let selection = json!({"actor":"  櫻愛華 ","contentKeys":["key-a","key-a","unknown"]});
    assert_eq!(apply(selection.clone()).unwrap(), 1);
    assert_eq!(
        apply(json!({"actor":"樱爱华","contentKeys":["key-a"]})).unwrap(),
        0
    );
    let read = |key| {
        conn.query_row(
            "SELECT actor,manual_locked FROM media_meta WHERE content_key=?1",
            [key],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
        )
        .unwrap()
    };
    assert_eq!(read("key-a"), ("甲、乙、丙、丁、戊、櫻愛華".into(), true));
    assert_eq!(apply(json!({"actor":"新演员","folderPath":"c:/a/","contentKeys":["key-a","meta"],"mode":"replace","lockManual":false})).unwrap(), 3);
    assert_eq!(read("key-a"), ("新演员".into(), true));
    assert_eq!(read("meta"), ("新演员".into(), false));
    assert_eq!(read("new"), ("新演员".into(), false));
    assert_eq!(
        conn.query_row(
            "SELECT full_path FROM media_meta WHERE content_key='new'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        r"C:\A\sub\new.mp4"
    );
    assert_eq!(
        conn.query_row("SELECT count(*) FROM media_meta", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        3
    );
    assert_eq!(
        apply(json!({"actor":"新演员","folderPath":"C:/A"})).unwrap(),
        2
    );
    assert!(read("meta").1 && read("new").1);
    for table in ["media_fts", "media_search_fts"] {
        let count = |query| {
            conn.query_row(
                &format!("SELECT count(*) FROM {table} WHERE {table} MATCH ?1"),
                [query],
                |r| r.get::<_, usize>(0),
            )
            .unwrap()
        };
        assert_eq!(count("新演员"), 3);
        assert_eq!(count("櫻愛華"), 0);
        assert_eq!(count("保留标题"), 1);
    }
    conn.execute_batch("DROP TABLE media_search_fts; CREATE TABLE media_search_fts(broken TEXT)")
        .unwrap();
    assert!(apply(selection).is_err());
    assert_eq!(read("key-a"), ("新演员".into(), true));
}

#[test]
fn ratings_migrate_on_write_and_filter_before_paging() {
    use serde_json::json;
    let (_tmp, path) = sample();
    let db = Connection::open(&path).unwrap();
    let page = |input| search(&path, serde_json::from_value(input).unwrap()).unwrap();
    let rate = |key, stars| set_media_rating(&path, key, stars);
    assert!(page(json!({"sortBy":"rating"}))
        .items
        .iter()
        .all(|i| i.rating == 0));
    assert_eq!(page(json!({"minRating":1})).total, 0);
    assert!(!has(&db, "media_meta").unwrap());
    db.execute_batch(include_str!("../schema.sql")).unwrap();
    db.execute_batch("INSERT INTO media_meta(content_key,title) VALUES('key-a','保留标题')")
        .unwrap();
    for invalid in [-1, 6] {
        assert!(rate("key-a", invalid).is_err());
    }
    assert!(rate("  ", 2).is_err());
    assert_eq!(page(json!({"minRating":5})).total, 0);
    assert!(!columns(&db, "media_meta").unwrap().contains("rating"));
    assert_eq!(rate("key-a", 2).unwrap().changed, 1);
    assert_eq!(rate("key-b", 5).unwrap().changed, 1);
    assert_eq!(rate("key-b", 5).unwrap().changed, 0);
    assert_eq!(rate("gone", 3).unwrap().changed, 0);
    let high = page(json!({"sortBy":"rating","limit":1}));
    assert_eq!(high.total, 2);
    assert_eq!(high.items[0].content_key, "key-b");
    assert_eq!(high.items[0].rating, 5);
    let low = page(json!({"sortBy":"rating","sortDir":"asc"}));
    assert_eq!(low.items[0].title, "保留标题");
    assert_eq!(low.items[0].rating, 2);
    assert_eq!(page(json!({"minRating":5})).total, 1);
    assert_eq!(page(json!({"minRating":2})).total, 2);
    assert_eq!(page(json!({"minRating":6})).total, 2);
    assert_eq!(rate("key-b", 0).unwrap().changed, 1);
    assert_eq!(page(json!({"minRating":1,"fileType":"video"})).total, 0);
}

#[test]
fn rating_creates_metadata_only_for_indexed_files() {
    let (_tmp, path) = sample();
    assert_eq!(set_media_rating(&path, "key-b", 4).unwrap().changed, 1);
    let rated = search(
        &path,
        SearchParams {
            min_rating: Some(4),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(rated.total, 1);
    assert_eq!(rated.items[0].content_key, "key-b");
}

#[test]
fn release_year_patch_migrates_atomically_and_sorts_missing_last() {
    use serde_json::json;
    let (_tmp, path) = rich_sample();
    let db = Connection::open(&path).unwrap();
    db.execute_batch("ALTER TABLE media_meta DROP COLUMN release_year")
        .unwrap();
    let has_year = || columns(&db, "media_meta").unwrap().contains("release_year");
    let save = |data| update_media_metadata(&path, serde_json::from_value(data).unwrap());
    let page = |dir: &str| {
        search(
            &path,
            SearchParams {
                sort_by: "release_year".into(),
                sort_dir: dir.into(),
                ..Default::default()
            },
        )
        .unwrap()
        .items
    };
    let old = page("desc");
    assert_eq!(old.len(), 4);
    assert!(old
        .iter()
        .all(|i| json!(i).get("releaseYear") == Some(&json!(null))));
    for year in [1969, 2031, -1] {
        assert!(save(json!({"contentKey":"key-a","releaseYear":year}))
            .err()
            .unwrap()
            .contains("1970"));
    }
    assert!(!has_year());
    db.execute_batch("CREATE TABLE media_search_fts(broken TEXT)")
        .unwrap();
    assert!(save(json!({"contentKey":"key-b","releaseYear":2001,"actor":"rollback"})).is_err());
    assert!(!has_year());
    db.execute_batch("DROP TABLE media_search_fts").unwrap();
    for (key, year) in [("key-e", 1970), ("key-b", 2030)] {
        let data = json!({"contentKey":key,"releaseYear":year});
        assert_eq!(save(data.clone()).unwrap().changed, 1);
        assert_eq!(save(data).unwrap().changed, 0);
    }
    assert!(has_year());
    save(json!({"contentKey":"key-b","caption":"保留年份"})).unwrap();
    let desc = page("desc");
    assert_eq!(desc[0].actor, "Al");
    assert_eq!(json!(desc[0])["releaseYear"], 2030);
    for (dir, first, second) in [("asc", 1970, 2030), ("desc", 2030, 1970)] {
        let years: Vec<_> = page(dir).iter().map(|i| i.release_year).collect();
        assert_eq!(years, [Some(first), Some(second), None, None]);
    }
    for (key, clear) in [("key-e", json!(0)), ("key-b", json!(null))] {
        assert_eq!(
            save(json!({"contentKey":key,"releaseYear":clear}))
                .unwrap()
                .changed,
            1
        );
    }
    assert_eq!(
        db.query_row("SELECT count(release_year) FROM media_meta", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn inline_metadata_edits_migrate_only_on_write_and_sync_both_indexes() {
    let (_tmp, path) = sample();
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(include_str!("../schema.sql")).unwrap();
    conn.execute_batch("ALTER TABLE media_meta DROP COLUMN manual_locked;
        INSERT INTO media_meta(content_key,caption,actor,plot_summary,title)
            VALUES ('key-a','旧描述','旧演员','旧剧情','原有标题');
        INSERT INTO media_tags(content_key,tag,source) VALUES ('key-a','手工标签','manual');
        CREATE VIRTUAL TABLE media_search_fts USING fts5(content_key UNINDEXED,full_path,code,actor,title,caption,plot_summary,tags_text,tokenize='trigram');").unwrap();
    let item = || {
        search(&path, SearchParams::default())
            .unwrap()
            .items
            .into_iter()
            .find(|item| item.content_key == "key-a")
            .unwrap()
    };
    let save = |value| update_media_metadata(&path, serde_json::from_value(value).unwrap());
    assert!(!item().manual_locked);
    assert!(!columns(&conn, "media_meta")
        .unwrap()
        .contains("manual_locked"));
    assert!(save(serde_json::json!({"contentKey":"  ","actor":"x"})).is_err());
    assert_eq!(
        save(serde_json::json!({"contentKey":"key-a"}))
            .unwrap()
            .changed,
        0
    );
    assert_eq!(
        save(serde_json::json!({"contentKey":"key-a","actor":"","plotSummary":"新剧情"}))
            .unwrap()
            .changed,
        1
    );
    let edited = serde_json::to_value(item()).unwrap();
    assert_eq!(edited["manualLocked"], true);
    assert_eq!(edited["actor"], "");
    assert_eq!(edited["caption"], "旧描述");
    assert_eq!(edited["plotSummary"], "新剧情");
    for table in ["media_fts", "media_search_fts"] {
        let sql = format!(
            "SELECT count(*) FROM {table} WHERE {table} MATCH '新剧情'
            AND actor='' AND title='原有标题' AND caption='旧描述' AND tags_text='手工标签'
            AND full_path LIKE '%猫_1.jpg%' AND full_path LIKE '%副本%'"
        );
        assert_eq!(
            conn.query_row(&sql, [], |r| r.get::<_, usize>(0)).unwrap(),
            1
        );
    }
    assert_eq!(
        save(serde_json::json!({"contentKey":"key-a","manualLocked":false}))
            .unwrap()
            .changed,
        1
    );
    assert!(!item().manual_locked);
    assert_eq!(
        save(serde_json::json!({"contentKey":"key-a","manualLocked":false}))
            .unwrap()
            .changed,
        0
    );
    save(serde_json::json!({"contentKey":"key-a","manualLocked":true})).unwrap();
    assert!(item().manual_locked);
    save(serde_json::json!({"contentKey":"key-a","plotSummary":"","caption":"","manualLocked":false})).unwrap();
    let cleared = item();
    assert!(
        !cleared.manual_locked && cleared.caption.is_empty() && cleared.plot_summary.is_empty()
    );
    for table in ["media_fts", "media_search_fts"] {
        let sql = format!("SELECT count(*) FROM {table} WHERE {table} MATCH '新剧情 OR 旧描述'");
        assert_eq!(
            conn.query_row(&sql, [], |r| r.get::<_, usize>(0)).unwrap(),
            0
        );
    }
    assert_eq!(
        save(serde_json::json!({"contentKey":"key-b","caption":"首次编辑"}))
            .unwrap()
            .changed,
        1
    );
    assert_eq!(
        save(serde_json::json!({"contentKey":"unknown","actor":"x"}))
            .unwrap()
            .changed,
        0
    );
    conn.execute_batch("DROP TABLE media_search_fts; CREATE TABLE media_search_fts(broken TEXT)")
        .unwrap();
    assert!(save(serde_json::json!({"contentKey":"key-a","caption":"应当回滚"})).is_err());
    assert!(!item().manual_locked && item().caption.is_empty());
}

#[test]
fn identity_upsert_preserves_metadata_and_refreshes_fts_atomically() {
    let (_tmp, path) = sample();
    let conn = Connection::open(&path).unwrap();
    let apply = |value| apply_media_identity(&path, serde_json::from_value(value).unwrap());
    assert_eq!(
        apply(serde_json::json!({"contentKey":"key-b","code":"  "}))
            .unwrap()
            .changed,
        0
    );
    assert!(apply(serde_json::json!({"contentKey":" ","code":"bad"})).is_err());
    assert!(!has(&conn, "media_meta").unwrap());
    assert_eq!(
        apply(serde_json::json!({"contentKey":"fresh-fingerprint","code":"DEF-123"}))
            .unwrap()
            .changed,
        1
    );
    assert_eq!(apply(serde_json::json!({"contentKey":"key-b","actor":" 演员甲 ","title":"旧标题","code":"ABC-123"})).unwrap().changed,1);
    conn.execute_batch("UPDATE media_meta SET caption='手写描述';
        INSERT INTO media_tags(content_key,tag,source) VALUES ('key-b','手工标签','manual');
        INSERT INTO content_files VALUES ('5','copy.mp4','key-b','3');
        CREATE VIRTUAL TABLE media_search_fts USING fts5(content_key UNINDEXED,full_path,code,actor,title,caption,plot_summary,tags_text,tokenize='trigram');").unwrap();
    assert_eq!(apply(serde_json::json!({"contentKey":"key-b","actor":"  ","title":"新标题","plotSummary":"补充剧情"})).unwrap().changed,1);
    for table in ["media_fts", "media_search_fts"] {
        let sql = format!("SELECT count(*) FROM {table} WHERE {table} MATCH '新标题'
            AND actor='演员甲' AND code='ABC-123' AND caption='手写描述' AND tags_text='手工标签'
            AND plot_summary='补充剧情' AND full_path LIKE '%copy.mp4%' AND full_path LIKE '%猫.mp4%'");
        assert_eq!(
            conn.query_row(&sql, [], |r| r.get::<_, usize>(0)).unwrap(),
            1
        );
    }
    conn.execute_batch(
        "INSERT INTO media_meta(content_key,title) VALUES ('metadata-only','保留标题')",
    )
    .unwrap();
    assert_eq!(
        apply(serde_json::json!({"contentKey":"metadata-only","code":"CDE-456"}))
            .unwrap()
            .changed,
        1
    );
    assert_eq!(
        conn.query_row(
            "SELECT title FROM media_fts WHERE code='CDE-456'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "保留标题"
    );
    conn.execute_batch("DROP TABLE media_search_fts; CREATE TABLE media_search_fts(broken TEXT)")
        .unwrap();
    assert!(apply(serde_json::json!({"contentKey":"key-b","title":"应当回滚"})).is_err());
    for table in ["media_meta", "media_fts"] {
        let sql = format!("SELECT title FROM {table} WHERE content_key='key-b'");
        assert_eq!(
            conn.query_row(&sql, [], |r| r.get::<_, String>(0)).unwrap(),
            "新标题"
        );
    }
}

#[test]
fn bare_index_is_read_only_and_scoped() {
    let (_dir, path) = sample();
    let stats = stats(path.clone(), vec![]).unwrap();
    assert_eq!(
        (
            stats.total_indexed,
            stats.total_images,
            stats.total_videos,
            stats.total_tags
        ),
        (3, 1, 1, 0)
    );
    assert!(list_tags(&path, vec![]).unwrap().is_empty());
    let result = search(&path, SearchParams::default()).unwrap();
    assert_eq!(result.total, 2);
    let scoped = search(
        &path,
        SearchParams {
            roots: Some(vec!["d:/图/".into()]),
            query: "猫 _1".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(scoped.total, 1);
    assert_eq!(scoped.items[0].name, "猫_1.jpg");
    assert_eq!(scoped.items[0].file_type, "image");
    let conn = Connection::open(&path).unwrap();
    assert!(!has(&conn, "media_tags").unwrap());
    assert_eq!(
        conn.query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "wal"
    );
}

#[test]
fn identity_caption_and_lock_are_atomic() {
    let (_dir, path) = sample();
    let c = Connection::open(&path).unwrap();
    c.execute_batch(include_str!("../schema.sql")).unwrap();
    c.execute_batch(
        "INSERT INTO media_meta(content_key,actor,plot_summary,manual_locked)
                     VALUES('key-b','演员甲','原剧情',1)",
    )
    .unwrap();
    let apply = |value| apply_media_identity(&path, serde_json::from_value(value).unwrap());
    apply(serde_json::json!({"contentKey":"key-b","caption":"  海边场景  "})).unwrap();
    for field in ["actor", "plotSummary", "caption"] {
        let err = apply(serde_json::json!({"contentKey":"key-b",field:"覆盖","title":"不应写入"}))
            .err()
            .unwrap();
        assert!(err.contains("人工锁定"));
    }
    assert_eq!(
        c.query_row(
            "SELECT count(*) FROM media_fts WHERE media_fts MATCH '海边场景'
        AND plot_summary='原剧情' AND actor='演员甲' AND title=''",
            [],
            |r| r.get::<_, usize>(0)
        )
        .unwrap(),
        1
    );
    apply(
        serde_json::json!({"contentKey":"key-b","forceOverwriteLocked":true,"caption":"夜景画面"}),
    )
    .unwrap();
    assert_eq!(
        c.query_row(
            "SELECT caption FROM media_meta WHERE manual_locked=1",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "夜景画面"
    );
}

#[test]
fn web_not_found_is_video_only_and_read_compatible() {
    let (_dir, path) = sample();
    let c = Connection::open(&path).unwrap();
    c.execute_batch(include_str!("../schema.sql")).unwrap();
    let missing = || {
        search(
            &path,
            serde_json::from_str(r#"{"plotStatus":"web_not_found"}"#).unwrap(),
        )
        .unwrap()
    };
    assert_eq!(missing().total, 0);
    assert!(search(&path, SearchParams::default())
        .unwrap()
        .items
        .iter()
        .all(|item| item.web_status.is_empty()));
    c.execute_batch(
        "ALTER TABLE media_meta ADD COLUMN web_status TEXT;
        INSERT INTO media_meta(content_key,web_status,plot_summary,full_path) VALUES
        ('key-a','not_found',NULL,NULL),('key-b','not_found','  ',NULL),
        ('filled','not_found','剧情','filled.mp4'),('pending',NULL,NULL,'pending.mp4')",
    )
    .unwrap();
    let page = missing();
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].content_key, "key-b");
    assert_eq!(
        serde_json::to_value(&page.items[0]).unwrap()["webStatus"],
        "not_found"
    );
}

#[test]
fn plot_status_includes_files_without_metadata() {
    let (_dir, path) = sample();
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(include_str!("../schema.sql")).unwrap();
    conn.execute_batch(
        "INSERT INTO media_meta(content_key,plot_summary) VALUES
            ('key-a',' 剧情 '),('key-b',''),('key-d','   '),('key-e',NULL);
         INSERT INTO content_files VALUES
            ('5','spaces.jpg','key-d','1'),('6','null.jpg','key-e','1'),
            ('7','new.mp4','key-f','1');",
    )
    .unwrap();

    let check = |json: &str, expected: &[&str]| {
        let params = serde_json::from_str(json).unwrap();
        let result = search(&path, params).unwrap();
        assert_eq!(result.total, expected.len(), "{json}");
        let mut keys: Vec<_> = result
            .items
            .iter()
            .map(|i| i.content_key.as_str())
            .collect();
        keys.sort_unstable();
        assert_eq!(keys, expected, "{json}");
    };
    check(r#"{"plotStatus":"has_plot"}"#, &["key-a"]);
    check(r#"{"plotStatus":"short_plot"}"#, &["key-a"]);
    check(
        r#"{"plotStatus":"no_plot"}"#,
        &["key-b", "key-d", "key-e", "key-f"],
    );
    for json in [
        r#"{"plotStatus":"all"}"#,
        r#"{"plotStatus":""}"#,
        r#"{"plotStatus":null}"#,
        "{}",
    ] {
        check(json, &["key-a", "key-b", "key-d", "key-e", "key-f"]);
    }
}

#[test]
fn short_plot_counts_trimmed_unicode_characters() {
    let (_dir, path) = sample();
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(include_str!("../schema.sql")).unwrap();
    conn.execute(
        "INSERT INTO media_meta(content_key,plot_summary) VALUES ('key-a',?1),('key-b',?2)",
        [format!(" \r\n{}\t　", "剧".repeat(59)), "剧".repeat(60)],
    )
    .unwrap();
    let params = serde_json::from_str(r#"{"plotStatus":"short_plot"}"#).unwrap();
    let result = search(&path, params).unwrap();
    assert_eq!(result.total, 1);
    assert_eq!(result.items[0].content_key, "key-a");
}

#[test]
fn manual_tags_preserve_other_sources_and_fts() {
    let (_dir, path) = sample();
    let keys = vec!["key-a".into(), "missing".into()];
    let tags = vec!["#猫".into(), "BLUE".into(), "blue".into()];
    assert_eq!(
        edit(&path, keys.clone(), tags.clone(), true)
            .unwrap()
            .changed,
        2
    );
    assert_eq!(
        edit(&path, keys.clone(), tags.clone(), true)
            .unwrap()
            .changed,
        0
    );
    let conn = Connection::open(&path).unwrap();
    assert_eq!(rowid("key-a"), 8685117153800688179);
    let paths: String = conn
        .query_row(
            "SELECT full_path FROM media_fts WHERE rowid=?",
            [rowid("key-a")],
            |r| r.get(0),
        )
        .unwrap();
    assert!(paths.contains("副本") && paths.contains("猫_1"));
    conn.execute_batch(
        "INSERT INTO media_tags(content_key,tag,source) VALUES('key-a','猫','embed_auto');
        UPDATE media_meta SET actor='示例',plot_summary='剧情' WHERE content_key='key-a'",
    )
    .unwrap();
    let all = search(
        &path,
        SearchParams {
            include_tags: vec!["猫".into(), "blue".into()],
            query: "示例 剧情".into(),
            roots: Some(vec!["E:/副本".into()]),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(all.total, 1);
    assert_eq!(all.items[0].tag_sources["猫"], ["manual", "embed_auto"]);
    assert_eq!(all.items[0].full_path, r"E:\副本\猫.jpg");
    assert_eq!(edit(&path, keys, tags, false).unwrap().changed, 2);
    let after = list_tags(&path, vec![]).unwrap();
    assert_eq!(after.len(), 1);
    assert_eq!(after[0].sources, ["embed_auto"]);
    let fts: String = conn
        .query_row(
            "SELECT tags_text FROM media_fts WHERE content_key='key-a'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(fts, "猫");
    assert_eq!(
        conn.query_row("SELECT count(*) FROM content_files", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        4
    );
}

#[test]
fn union_and_paging() {
    let (_dir, path) = sample();
    edit(&path, vec!["key-a".into()], vec!["收藏".into()], true).unwrap();
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(r"INSERT INTO media_meta(content_key,full_path,file_type) VALUES('meta','F:\独立.jpg','图片');
        INSERT INTO media_tags(content_key,tag,source) VALUES('meta','风景','vlm_caption')").unwrap();
    let page = search(
        &path,
        SearchParams {
            limit: Some(1),
            offset: Some(1),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!((page.total, page.items.len()), (3, 1));
    let empty = search(
        &path,
        SearchParams {
            offset: Some(6),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!((empty.total, empty.items.len()), (3, 0));
    let any = search(
        &path,
        SearchParams {
            include_tags: vec!["收藏".into(), "风景".into()],
            exclude_tags: vec!["收藏".into()],
            match_all_tags: false,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(any.total, 1);
    assert_eq!(any.items[0].content_key, "meta");
    let video = search(
        &path,
        SearchParams {
            file_type: "video".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(video.total, 1);
    assert!(video.items[0].tags.is_empty());
}

#[test]
fn failed_fts_write_rolls_back_tags_and_metadata() {
    let (_dir, path) = sample();
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch("CREATE TABLE media_fts(wrong_column TEXT)")
        .unwrap();
    assert!(edit(&path, vec!["key-a".into()], vec!["测试".into()], true).is_err());
    assert!(!has(&conn, "media_tags").unwrap());
    assert!(!has(&conn, "media_meta").unwrap());
}

#[test]
fn missing_db_is_never_created() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("absent.db");
    let path = file.to_str().unwrap();
    assert!(!stats(path.into(), vec![]).unwrap().db_exists);
    assert_eq!(search(path, Default::default()).unwrap().total, 0);
    assert!(edit(path, vec!["key".into()], vec!["测试".into()], true).is_err());
    assert!(!file.exists());
}

fn rich_sample() -> (tempfile::TempDir, String) {
    let (dir, path) = sample();
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(include_str!("../schema.sql")).unwrap();
    conn.execute_batch(r"
        ALTER TABLE content_files ADD COLUMN size INTEGER;
        ALTER TABLE content_files ADD COLUMN mtime_ns INTEGER;
        UPDATE content_files SET size=10,mtime_ns=1500000000 WHERE path_key='1';
        UPDATE content_files SET size=20,mtime_ns=500000000 WHERE path_key='2';
        UPDATE content_files SET size=30,mtime_ns=3000000000 WHERE path_key='3';
        INSERT INTO content_files VALUES('5','D:\图\a.mp4','key-d','2',40,2000000000),
            ('6','D:\图\z.mp4','key-e','3',60,4000000000);
        CREATE TABLE content_media_meta(content_key TEXT PRIMARY KEY,width INTEGER,height INTEGER,duration REAL);
        INSERT INTO content_media_meta VALUES ('key-d',1920,1080,70.5),('key-b',1280,720,10.0);
        INSERT INTO media_meta(content_key,actor,code,caption,plot_summary) VALUES
            ('key-a','Alan',' ','猫咪',NULL),('key-b','Al','B-21',NULL,'完整'),
            ('key-d','Al','D-17',' ',char(9));
        INSERT INTO media_tags(content_key,tag,source) VALUES
            ('key-a','宠物','manual'),('key-a','宠物','embed_auto'),
            ('key-d','夏天','embed_auto'),('key-d','街景','vlm_caption'),
            ('key-b','室内','manual');
    ").unwrap();
    (dir, path)
}

#[test]
fn actors_are_exact_trimmed_and_counted_once_per_work() {
    let (_tmp, path) = rich_sample();
    let c = Connection::open(&path).unwrap();
    c.execute_batch(
        "UPDATE media_meta SET actor=CASE content_key
        WHEN 'key-a' THEN ' 甲、乙， 甲 / 乙／ , ' WHEN 'key-b' THEN '丙, 甲' ELSE '乙／甲' END;
        INSERT INTO media_meta(content_key,actor) VALUES('key-e','甲乙');",
    )
    .unwrap();
    let counts = list_actors(&path, vec![])
        .unwrap()
        .into_iter()
        .map(|a| (a.actor, a.count))
        .collect::<BTreeMap<_, _>>();
    assert_eq!(
        counts,
        BTreeMap::from([
            ("甲".into(), 3),
            ("乙".into(), 2),
            ("丙".into(), 1),
            ("甲乙".into(), 1)
        ])
    );
    let p = SearchParams {
        actor: Some(" 甲 ".into()),
        ..Default::default()
    };
    let page = search(&path, p).unwrap();
    assert_eq!(page.total, 3);
    assert!(page.items.iter().all(|i| i.content_key != "key-e"));
    let p = SearchParams {
        actor: Some("乙".into()),
        roots: Some(vec!["E:/副本".into()]),
        ..Default::default()
    };
    assert_eq!(matched_paths(&path, p).unwrap(), [r"E:\副本\猫.jpg"]);
}

#[test]
fn trigram_candidates_keep_partial_indexes_quotes_short_terms_and_scoped_paths() {
    let (_tmp, path) = rich_sample();
    let c = Connection::open(&path).unwrap();
    c.execute_batch(
        r#"UPDATE media_meta SET title='蓝色星球 A"B' WHERE content_key IN ('key-a','key-b');
        INSERT INTO media_tags(content_key,tag,source) VALUES ('key-e','蓝色星球','manual');
        UPDATE content_files SET path='E:\副本目录\猫.jpg' WHERE path_key='2';"#,
    )
    .unwrap();
    refresh_keys(&c, HashSet::from(["key-a".into(), "key-d".into()])).unwrap();
    let terms = |query: &str| SearchParams {
        query: query.into(),
        ..Default::default()
    };
    let q = query(&path, terms("蓝色星")).unwrap();
    let mut candidates = q
        .conn
        .prepare("SELECT content_key FROM temp.search_keys ORDER BY content_key")
        .unwrap();
    assert_eq!(
        candidates
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap(),
        ["key-a", "key-b", "key-e"]
    );
    let count = |s: &str| search(&path, terms(s)).unwrap().total;
    assert_eq!(count("  蓝色星 "), 3);
    assert_eq!(count("星球"), 3);
    assert_eq!(count("蓝色星 宠物"), 1);
    assert_eq!(count("a\"b"), 2);
    assert_eq!(count("D-17"), 1);
    assert_eq!(count("副本目录"), 1);
    assert_eq!(
        search(
            &path,
            SearchParams {
                roots: Some(vec!["D:/图".into()]),
                ..terms("副本目录")
            }
        )
        .unwrap()
        .total,
        0
    );
    c.execute_batch(r"INSERT INTO content_files(path_key,path,content_key) VALUES ('new','Z:\新增副本.jpg','key-a');").unwrap();
    assert_eq!(count("新增副本"), 1);
    c.execute_batch("DROP TABLE media_fts; CREATE VIRTUAL TABLE media_fts USING fts5(content_key UNINDEXED,title);
        INSERT INTO media_fts VALUES('key-a','蓝色星球');").unwrap();
    assert_eq!(count("蓝色星"), 3);
    c.execute_batch("DROP TABLE media_fts; CREATE TABLE media_fts(content_key TEXT);")
        .unwrap();
    assert_eq!(count("蓝色星"), 3);
}

#[test]
fn indexed_page_with_120_tag_sets_matches_a_full_scan() {
    let (_tmp, path) = sample();
    let c = Connection::open(&path).unwrap();
    c.execute_batch(include_str!("../schema.sql")).unwrap();
    c.execute_batch(r"
        BEGIN;
        WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<5000)
        INSERT INTO content_files SELECT 'id'||i,printf('Z:\test\item%05d.mp4',i),'movie'||i,'1' FROM n;
        INSERT INTO media_meta(content_key,full_path,title,plot_summary)
            SELECT content_key,path,CASE WHEN rowid%25=0 THEN '特别专辑' ELSE '普通作品' END,
                   printf('%0600d',rowid) FROM content_files WHERE path_key LIKE 'id%';
        INSERT INTO media_tags(content_key,tag,source)
            SELECT content_key,content_key,'manual' FROM media_meta;
        INSERT INTO media_tags(content_key,tag,source)
            SELECT content_key,upper(content_key),'embed_auto' FROM media_meta;
        INSERT INTO media_fts(content_key,full_path,title,plot_summary,tags_text)
            SELECT content_key,full_path,title,plot_summary,content_key FROM media_meta;
        COMMIT;").unwrap();
    let page = || {
        let started = std::time::Instant::now();
        let result = search(
            &path,
            SearchParams {
                query: "特别专辑".into(),
                limit: Some(120),
                offset: Some(40),
                ..Default::default()
            },
        )
        .unwrap();
        let elapsed = started.elapsed();
        assert_eq!((result.total, result.items.len()), (200, 120));
        for item in &result.items {
            assert_eq!(item.tags, [item.content_key.as_str()]);
            assert_eq!(
                item.tag_sources[&item.content_key],
                ["manual", "embed_auto"]
            );
        }
        (serde_json::to_value(result).unwrap(), elapsed)
    };
    let (indexed, fast) = page();
    c.execute_batch("DROP TABLE media_fts").unwrap();
    let (scan, slow) = page();
    assert_eq!(indexed, scan);
    eprintln!("5000 works, 120 visible: trigram={fast:?}, full scan={slow:?}");
}

#[test]
fn plot_source_migrates_on_write_and_tracks_only_plot_changes() {
    use serde_json::json;
    let (_tmp, path) = rich_sample();
    let c = Connection::open(&path).unwrap();
    let source = || {
        let page = search(&path, SearchParams::default()).unwrap();
        let item = page
            .items
            .iter()
            .find(|i| i.content_key == "key-b")
            .unwrap();
        json!(item).get("plotSource").unwrap().clone()
    };
    let edit =
        |value| update_media_metadata(&path, serde_json::from_value(value).unwrap()).unwrap();
    let apply =
        |value| apply_media_identity(&path, serde_json::from_value(value).unwrap()).unwrap();
    assert_eq!(source(), json!(null));
    assert!(!columns(&c, "media_meta").unwrap().contains("plot_source"));
    apply(json!({"contentKey":"key-b","plotSummary":"外部剧情"}));
    assert_eq!(source(), "web");
    edit(json!({"contentKey":"key-b","actor":"甲","plotSummary":"外部剧情"}));
    assert_eq!(source(), "web");
    edit(json!({"contentKey":"key-b","plotSummary":"手写剧情"}));
    assert_eq!(source(), "manual");
    apply(json!({"contentKey":"key-b","title":"标题"}));
    assert_eq!(source(), "manual");
    edit(json!({"contentKey":"key-b","plotSummary":"  "}));
    assert_eq!(source(), json!(null));
}

#[test]
fn gap_filters_and_exact_actor() {
    let (_tmp, path) = rich_sample();
    let check = |input: &str, expected: &[&str]| {
        let result = search(&path, serde_json::from_str(input).unwrap()).unwrap();
        let mut keys: Vec<_> = result
            .items
            .iter()
            .map(|item| item.content_key.as_str())
            .collect();
        keys.sort_unstable();
        assert_eq!(keys, expected, "{input}");
    };
    check(r#"{"tagStatus":"untagged"}"#, &["key-e"]);
    check(r#"{"tagStatus":"auto_only"}"#, &["key-d"]);
    check(r#"{"tagStatus":"has_manual"}"#, &["key-a", "key-b"]);
    check(r#"{"codeStatus":"has_code"}"#, &["key-b", "key-d"]);
    check(r#"{"codeStatus":"no_code"}"#, &["key-a", "key-e"]);
    check(r#"{"actor":"Al"}"#, &["key-b", "key-d"]);
    check(r#"{"actor":"a l"}"#, &["key-b", "key-d"]);
    check(r#"{"actor":"al"}"#, &["key-b", "key-d"]);
    check(r#"{"actor":"a"}"#, &[]);
    check(r#"{"actorStatus":"no_actor"}"#, &["key-e"]);
    check(
        r#"{"actorStatus":"has_actor","captionStatus":"no_caption"}"#,
        &["key-b", "key-d"],
    );
    check(r#"{"captionStatus":"has_caption"}"#, &["key-a"]);
    check(
        r#"{"actor":"Al","includeTags":["夏天"],"query":"D-17","plotStatus":"no_plot"}"#,
        &["key-d"],
    );
}

#[test]
fn scoped_copy_keywords_and_attributes() {
    let (_tmp, path) = rich_sample();
    let outside = SearchParams {
        roots: Some(vec!["D:/图".into()]),
        query: "副本".into(),
        ..Default::default()
    };
    assert_eq!(search(&path, outside).unwrap().total, 0);
    let all = search(
        &path,
        SearchParams {
            query: "副本".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(all.total, 1);
    assert_eq!(
        (all.items[0].size, all.items[0].mtime),
        (Some(10), Some(1.5))
    );
    let copy = search(
        &path,
        SearchParams::for_roots(vec!["E:/副本".into()], false),
    )
    .unwrap();
    assert_eq!(
        (copy.items[0].size, copy.items[0].mtime),
        (Some(20), Some(0.5))
    );
}

#[test]
fn order_and_optional_metadata() {
    let (_tmp, path) = rich_sample();
    for (by, dir, expected) in [
        ("size", "desc", "key-e"),
        ("mtime", "asc", "key-a"),
        ("mtime", "desc", "key-e"),
        ("name", "asc", "key-d"),
        ("tag_count", "desc", "key-d"),
        ("duration", "asc", "key-b"),
        ("duration", "desc", "key-d"),
        ("path", "desc", "key-b"),
    ] {
        let p = SearchParams {
            sort_by: by.into(),
            sort_dir: dir.into(),
            ..Default::default()
        };
        let result = search(&path, p).unwrap();
        let item = &result.items[0];
        assert_eq!(item.content_key, expected, "{by} {dir}");
        if expected == "key-d" {
            assert_eq!(
                (item.duration, item.width, item.height),
                (Some(70.5), Some(1920), Some(1080))
            );
        }
    }
    assert!(search(
        &path,
        SearchParams {
            sort_by: "invalid".into(),
            ..Default::default()
        }
    )
    .is_err());
    let (_tmp, path) = sample();
    let items = search(&path, SearchParams::default()).unwrap().items;
    assert!(items
        .iter()
        .all(|i| i.duration.is_none() && i.size.is_none() && i.mtime.is_none()));
}

#[test]
fn stats_and_actors_follow_roots() {
    let (_tmp, path) = rich_sample();
    let roots = vec!["D:/图".into()];
    let s = stats(path.clone(), roots.clone()).unwrap();
    assert_eq!((s.total_indexed, s.total_images, s.total_videos), (4, 1, 2));
    assert_eq!((s.total_tags, s.total_tagged, s.untagged_count), (3, 2, 1));
    assert_eq!((s.missing_plot_count, s.code_missing_plot_count), (2, 1));
    let actors = |roots| {
        list_actors(&path, roots)
            .unwrap()
            .into_iter()
            .map(|a| (a.actor, a.count))
            .collect::<Vec<_>>()
    };
    assert_eq!(actors(roots), vec![("Al".into(), 1), ("Alan".into(), 1)]);
    assert_eq!(actors(vec![]), vec![("Al".into(), 2), ("Alan".into(), 1)]);
    let s = stats(path.clone(), vec!["E:/副本".into()]).unwrap();
    assert_eq!(
        (
            s.total_indexed,
            s.total_tags,
            s.total_tagged,
            s.missing_plot_count
        ),
        (1, 1, 1, 0)
    );
}

#[test]
fn snapshot_ignores_pagination_and_deduplicates_paths() {
    let (_tmp, path) = sample();
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(
        r"
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<257)
        INSERT INTO content_files SELECT 'p'||i,printf('C:\in\item%03d.mp4',i),'k'||i,'1' FROM n;
        INSERT INTO content_files VALUES ('extra','C:\in\item258.mp4','k1','1'),
          ('stale','c:/in/ITEM002.mp4','old','1'),('outside','C:\out\item003.mp4','out','1');",
    )
    .unwrap();
    let p=serde_json::from_str(r#"{"query":"item","roots":["C:/in"],"fileType":"video","sortDir":"desc","limit":120,"offset":120}"#).unwrap();
    let paths = matched_paths(&path, p).unwrap();
    assert_eq!(paths.len(), 257);
    assert_eq!(paths.first().unwrap(), r"C:\in\item257.mp4");
    assert_eq!(paths.last().unwrap(), r"C:\in\item001.mp4");
}

#[test]
fn metadata_only_index_and_partial_media_columns() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("partial.sqlite");
    let conn = Connection::open(&db).unwrap();
    conn.execute_batch(include_str!("../schema.sql")).unwrap();
    conn.execute_batch(
        r"
        INSERT INTO media_meta(content_key,full_path) VALUES ('k','C:\v\movie.mp4');
        CREATE TABLE content_media_meta(content_key TEXT PRIMARY KEY,duration REAL);
        INSERT INTO content_media_meta VALUES('k',21.5);
    ",
    )
    .unwrap();
    let page = search(db.to_str().unwrap(), SearchParams::default()).unwrap();
    assert_eq!(page.total, 1);
    let i = &page.items[0];
    assert_eq!(
        (i.size, i.mtime, i.width, i.height, i.duration),
        (None, None, None, None, Some(21.5))
    );
    assert!(!has(&conn, "content_files").unwrap());
}
