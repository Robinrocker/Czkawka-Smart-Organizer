use super::*;

#[test]
fn mosaic_priority_and_exclusions() {
    for file in [
        r"D:\无\movie.mp4",
        r"D:\骑\SSIS-123-UC.mkv",
        "FC2-PPV-12.mp4",
        "FC2_1234567.mp4",
        "heyzo HD 1234.avi",
        "CARIB-123.mp4",
        "caribbeancom.mp4",
        "一本道.mp4",
        "123456_789.mp4",
        "n1234.mp4",
        "K9876.avi",
        "東京熱.mp4",
        "SSIS-123流出.mp4",
        "有码/abc-U.mp4",
        "破解.mkv",
        "无码.mp4",
        "1pondo.mp4",
    ] {
        assert_eq!(mosaic::detect(file, "", &[], ""), "uncensored", "{file}");
    }
    for file in [
        r"D:\骑\movie.mp4",
        "騎/xyz.mp4",
        "有碼.mp4",
        "SSIS-123.mp4",
        "xN1234.mp4",
        "259LUXU-1234.mkv",
        "ａｂｐ００１２３.mp4",
        "hhd800.com@ABP-123.mkv",
    ] {
        assert_eq!(mosaic::detect(file, "", &[], ""), "censored", "{file}");
    }
    for file in [
        "加勒比海.mp4",
        "Caribbean.mp4",
        "Movie-2019.mp4",
        "clip-01.mp4",
        "MD-123.mp4",
        "91ABC-123.mp4",
        "AAA-1999.mkv",
        "HD-1080.mp4",
        "N12345.mp4",
        "xyz-UCX.mp4",
        "123456-7890.mp4",
    ] {
        assert_eq!(
            mosaic::detect(file, "", &["非无码".into()], "没有无码"),
            "",
            "{file}"
        );
    }
    assert_eq!(
        mosaic::detect("骑/test.mp4", "", &["無碼".into()], ""),
        "uncensored"
    );
    assert_eq!(
        mosaic::detect("test.mp4", "SSIS-123", &["流出".into()], ""),
        "uncensored"
    );
    assert_eq!(mosaic::detect("test.mp4", "SSIS-123", &[], ""), "censored");
    assert_eq!(mosaic::extract("118abp00123"), "ABP-123");
    assert_eq!(mosaic::extract("010120-001-1pondo"), "1PONDO-010120-001");
}

#[test]
fn external_tracks_include_subdirs_and_exclude_neighbors() {
    let dir = tempfile::tempdir().unwrap();
    let subs = dir.path().join("Subs");
    fs::create_dir(&subs).unwrap();
    for name in [
        "test.zh.srt",
        "TEST.ass",
        "test.简体中文字幕.vtt",
        "test[中字].sub",
        "test.chs&eng.idx",
        "test.cht.forced.sup",
        "test2.srt",
        "test.trailer.ass",
        "test.2.srt",
        "test.txt",
    ] {
        fs::write(subs.join(name), []).unwrap();
    }
    fs::write(dir.path().join("test.srt"), []).unwrap();
    assert_eq!(external_subtitles(&dir.path().join("Test.mkv")).len(), 7);
}

#[test]
fn embedded_chinese_and_unlabelled_tracks() {
    for tags in [
        json!({}),
        json!({"LANGUAGE":"zho"}),
        json!({"language":"eng","title":"繁體中文"}),
        json!({"title":"zh-Hans"}),
        json!({"language":"und"}),
    ] {
        assert!(has_embedded(&json!({"streams":[{"tags":tags}]})));
    }
    for tags in [
        json!({"language":"eng"}),
        json!({"title":"日本語"}),
        json!({"language":"und","title":"English"}),
    ] {
        assert!(!has_embedded(&json!({"streams":[{"tags":tags}]})));
    }
    assert!(!has_embedded(&json!({"streams":[]})));
}

fn fixture() -> (tempfile::TempDir, String, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir
        .path()
        .join("media.sqlite")
        .to_string_lossy()
        .into_owned();
    let conn = Connection::open(&db).unwrap();
    conn.execute_batch(include_str!("../schema.sql")).unwrap();
    (dir, db, conn)
}

#[test]
fn changed_mtime_adopts_locked_metadata_tags_and_indexes() {
    let (dir, db, conn) = fixture();
    let path = dir.path().join("SSIS-123.mp4");
    let raw = path.to_string_lossy();
    // A sampled key includes the mtime. Small files use a full hash instead.
    let file = fs::File::create(&path).unwrap();
    file.set_len(3 * 1024 * 1024).unwrap();
    drop(file);
    let modified = path.metadata().unwrap().modified().unwrap();
    conn.execute_batch("CREATE TABLE content_files(path TEXT,path_key TEXT PRIMARY KEY,content_key TEXT,size INTEGER,mtime_ns INTEGER);
        ALTER TABLE media_meta ADD COLUMN rating INTEGER DEFAULT 0;
        CREATE VIRTUAL TABLE media_search_fts USING fts5(content_key UNINDEXED,full_path,code,actor,title,caption,plot_summary,tags_text);").unwrap();
    let run = || {
        scan(
            &db,
            vec![raw.to_string()],
            false,
            true,
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap()
    };
    let current = || {
        conn.query_row(
            "SELECT content_key FROM media_meta WHERE full_path=?",
            [&raw],
            |r| r.get::<_, String>(0),
        )
        .unwrap()
    };
    assert_eq!(run()["updated"], 1);
    let old = current();
    assert!(old.starts_with("v2:video:s:"));
    conn.execute(
        "INSERT INTO content_files VALUES (?,?,?,?,?)",
        params![
            raw,
            raw.to_lowercase(),
            old,
            path.metadata().unwrap().len(),
            modified
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos() as i64
        ],
    )
    .unwrap();
    conn.execute_batch("UPDATE media_meta SET manual_locked=1,subtitle_status='hardsub',mosaic_status='censored',
         actor='甲',title='片名',plot_summary='剧情',caption='说明',release_year=2020,rating=5;
         INSERT INTO media_tags(content_key,tag,source,score) SELECT content_key,'无码','manual',0.75 FROM media_meta;").unwrap();
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(modified - Duration::from_secs(60))
        .unwrap();
    let result = run();
    assert_eq!(result["updated"], 1);
    assert_eq!(result["hasSubtitle"], 1);
    assert_eq!(result["censored"], 1);
    let new = current();
    assert_ne!(new, old);
    assert_eq!(
        conn.query_row("SELECT count(*) FROM media_meta", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert!(conn.query_row("SELECT manual_locked=1 AND subtitle_status='hardsub' AND mosaic_status='censored'
        AND actor='甲' AND title='片名' AND plot_summary='剧情' AND caption='说明' AND release_year=2020 AND rating=5
        AND code='SSIS-123' AND updated_at GLOB '????-??-??T??:??:??' FROM media_meta WHERE content_key=?",
        [&new], |r| r.get::<_,bool>(0)).unwrap());
    assert!(conn.query_row("SELECT count(*)=1 AND content_key=? AND tag='无码' AND source='manual' AND score=0.75 FROM media_tags",
        [&new], |r| r.get::<_,bool>(0)).unwrap());
    for table in ["media_fts", "media_search_fts"] {
        assert!(conn.query_row(&format!("SELECT count(*)=1 AND content_key=? AND tags_text='无码' AND actor='甲' FROM {table}"),
            [&new], |r| r.get::<_,bool>(0)).unwrap());
    }
    assert_eq!(run()["updated"], 0);
}

#[test]
fn failed_attribute_update_rolls_back_rekey_tags_and_fts() {
    let (dir, _, mut conn) = fixture();
    let path = dir.path().join("SSIS-123.mp4");
    let cancel = AtomicBool::new(false);
    identity::Index::prepare(&mut conn).unwrap();
    save(&mut conn, "old", &path, Some("none"), false, &cancel).unwrap();
    conn.execute_batch(
        "INSERT INTO media_tags(content_key,tag,source) VALUES ('old','手动','manual');
        CREATE TRIGGER reject_status BEFORE UPDATE OF subtitle_status ON media_meta
        BEGIN SELECT RAISE(ABORT,'test status failure'); END;",
    )
    .unwrap();
    let error = save(&mut conn, "new", &path, Some("external"), true, &cancel).unwrap_err();
    assert!(error.to_string().contains("test status failure"));
    for table in ["media_meta", "media_tags", "media_fts"] {
        let sql = format!("SELECT count(*)=1 AND content_key='old' FROM {table}");
        assert!(conn.query_row(&sql, [], |r| r.get::<_, bool>(0)).unwrap());
    }
}

#[test]
fn mosaic_scan_ignores_plot_hints_even_on_overwrite() {
    let (dir, db, conn) = fixture();
    let path = dir.path().join("SSIS-123.mp4");
    fs::write(&path, []).unwrap();
    let raw = path.to_string_lossy();
    conn.execute(
        "INSERT INTO media_meta(content_key,full_path,code,plot_summary,mosaic_status)
        VALUES ('existing',?,'SSIS-123','泉水从山间流出','censored')",
        [&raw],
    )
    .unwrap();
    let result = scan(
        &db,
        vec![raw.to_string()],
        false,
        true,
        &AtomicBool::new(false),
        |_| {},
    )
    .unwrap();
    assert_eq!(result["censored"], 1);
    assert_eq!(result["uncensored"], 0);
    assert!(conn
        .query_row(
            "SELECT mosaic_status='censored' AND plot_summary='泉水从山间流出'
        AND updated_at GLOB '????-??-??T??:??:??' FROM media_meta WHERE content_key='existing'",
            [],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
}

#[test]
fn failed_probe_leaves_unknown_subtitles_unset() {
    let (dir, db, conn) = fixture();
    let path = dir.path().join("invalid.mp4");
    fs::write(&path, []).unwrap();
    let cancel = AtomicBool::new(false);
    assert_eq!(probe(&dir.path().join("missing.exe"), &path, &cancel), None);
    let result = scan(
        &db,
        vec![path.to_string_lossy().into_owned()],
        true,
        false,
        &cancel,
        |_| {},
    )
    .unwrap();
    assert_eq!(result["unknownSubtitle"], 1);
    assert_eq!(result["hasSubtitle"], 0);
    assert_eq!(result["noSubtitle"], 0);
    assert_eq!(
        conn.query_row("SELECT subtitle_status FROM media_meta", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        ""
    );
}

#[test]
fn missing_or_unrelated_database_is_never_initialized() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("missing.sqlite");
    let run = || {
        scan(
            path.to_str().unwrap(),
            vec![],
            false,
            false,
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap_err()
    };
    assert!(run().contains("找不到语义索引"));
    assert!(!path.exists());
    let conn = Connection::open(&path).unwrap();
    assert!(run().contains("不是可识别的语义索引"));
    conn.execute_batch("CREATE TABLE files(name TEXT)").unwrap();
    assert!(run().contains("不是可识别的语义索引"));
    assert_eq!(
        conn.query_row("SELECT count(*) FROM sqlite_master", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn preserves_positive_status_and_locks_and_counts_failures() {
    let (dir, db, conn) = fixture();
    let mut paths = Vec::new();
    for (i, sub) in ["external", "hardsub", "embedded", "none"]
        .into_iter()
        .enumerate()
    {
        let p = dir.path().join(format!("SSIS-12{i}.mp4"));
        fs::write(&p, [i as u8]).unwrap();
        let raw = p.to_string_lossy().into_owned();
        conn.execute("INSERT INTO media_meta(content_key,full_path,subtitle_status,mosaic_status,manual_locked) VALUES (?,?,?,'uncensored',?)",
            params![i.to_string(),raw,sub,i==3]).unwrap();
        paths.push(raw);
    }
    paths.push(paths[0].clone());
    paths.push(
        dir.path()
            .join("offline.mp4")
            .to_string_lossy()
            .into_owned(),
    );
    fs::write(dir.path().join("SSIS-123.cht.srt"), []).unwrap();
    let run = |overwrite| {
        scan(
            &db,
            paths.clone(),
            false,
            overwrite,
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap()
    };
    let first = run(false);
    assert_eq!(first["updated"], 1);
    assert_eq!(first["uncensored"], 4);
    let result = run(true);
    assert_eq!(result["total"], 5);
    assert_eq!(result["hasSubtitle"], 4);
    assert_eq!(result["noSubtitle"], 0);
    assert_eq!(result["failed"], 1);
    assert_eq!(result["updated"], 3);
    assert_eq!(result["skipped"], 1);
    assert_eq!(result["censored"], 3);
    assert_eq!(result["uncensored"], 1);
    assert_eq!(run(true)["updated"], 0);
}

#[test]
fn cancellation_retains_first_commit_and_skips_next() {
    let (dir, db, conn) = fixture();
    let paths = (0..2)
        .map(|i| {
            let p = dir.path().join(format!("movie-{i}.mp4"));
            fs::write(&p, [i]).unwrap();
            p.to_string_lossy().into_owned()
        })
        .collect();
    let cancel = AtomicBool::new(false);
    let result = scan(&db, paths, false, false, &cancel, |msg| {
        assert!(msg.starts_with("1/2 "));
        cancel.store(true, Ordering::Relaxed);
    })
    .unwrap();
    assert_eq!(result["cancelled"], true);
    assert_eq!(result["updated"], 1);
    let keys = conn
        .prepare("SELECT content_key FROM media_fts")
        .unwrap()
        .query_map([], |r| r.get::<_, String>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert_eq!(
        keys,
        ["v2:video:f:1:6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d"]
    );
}

#[test]
fn unchanged_index_key_is_reused_and_missing_meta_added() {
    let (dir, db, conn) = fixture();
    let path = dir.path().join("test.mp4");
    fs::write(&path, b"video").unwrap();
    let name = path.to_string_lossy().into_owned();
    let modified = path
        .metadata()
        .unwrap()
        .modified()
        .unwrap()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos() as i64;
    conn.execute_batch("CREATE TABLE content_files(path TEXT,path_key TEXT PRIMARY KEY,content_key TEXT,size INTEGER,mtime_ns INTEGER);
        INSERT INTO media_tags(content_key,tag,source) VALUES ('existing','无码','manual');").unwrap();
    conn.execute(
        "INSERT INTO content_files VALUES (?,?,'existing',5,?)",
        params![name, name.to_lowercase(), modified],
    )
    .unwrap();
    let result = scan(
        &db,
        vec![name],
        false,
        false,
        &AtomicBool::new(false),
        |_| {},
    )
    .unwrap();
    assert_eq!(result["uncensored"], 1);
    assert_eq!(
        conn.query_row("SELECT content_key FROM media_meta", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "existing"
    );
}
