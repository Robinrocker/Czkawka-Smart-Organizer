use super::*;

#[test]
fn actor_blacklist_preserves_first_spelling_and_real_names() {
    assert_eq!(clean_actor("潘金莲、張大戶/武大郎|西門慶,M男，Ｓ女甲;小惡魔們；男主角、女主角A、同学1、他的妹妹、某人、123、???、高清合集、素人、櫻花、樱花、苍井老师、Alice、ＡＬＩＣＥ").unwrap(),"櫻花、苍井老师、Alice");
    assert_eq!(clean_actor("Alice, Bob"), None);
    assert_eq!(
        clean_actor("男主女主、老师甲、演员123").as_deref(),
        Some("")
    );
}

#[test]
fn canonical_labels_and_fluff() {
    for (raw, expected) in [
        ("＃黑色絲襪", "黑丝"),
        ("office_lady", "OL"),
        ("単体作品", "单人作品"),
        ("パンスト", "丝袜"),
        ("室內互動", ""),
        ("n/a", ""),
        ("這是一個超過十個字的描述", ""),
        ("櫻花", "樱花"),
        ("新しい語", "新しい語"),
    ] {
        assert_eq!(normalize_tag(raw), expected, "{raw}");
    }
}

fn fixture() -> (tempfile::TempDir, String, Connection) {
    let temp = tempfile::tempdir().unwrap();
    let path = temp
        .path()
        .join("tags.sqlite")
        .to_string_lossy()
        .into_owned();
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(include_str!("../schema.sql")).unwrap();
    conn.execute_batch("CREATE TABLE content_files(content_key TEXT,path TEXT);
    INSERT INTO content_files VALUES ('a','D:/in/copy.mkv');
    CREATE VIRTUAL TABLE media_search_fts USING fts5(content_key UNINDEXED,full_path,code,actor,title,caption,plot_summary,tags_text);
    INSERT INTO media_meta(content_key,actor,full_path,manual_locked) VALUES
    ('a','演员、Alicia、潘金莲','C:/away/movie.mkv',0),('b','张大户','D:/in/b.mp4',1),('c','男主角','D:/inside/c.mp4',0);
    INSERT INTO media_tags(content_key,tag,source) VALUES ('a','黑色絲襪','plot_tag'),('a','黑丝','plot_tag'),
    ('a','室内互动','vlm_caption'),('a','高清','manual'),('a','未知','embed_auto'),('a','校服','nfo'),('a','影像','vlm_tag'),
    ('b','室内互动','vlm_tag'),('c','高清','nfo');
    INSERT INTO media_fts(content_key,actor) VALUES ('a','旧值');
    INSERT INTO media_search_fts(content_key,actor) VALUES ('a','旧值');").unwrap();
    (temp, path, conn)
}

#[test]
fn scoped_unlocked_rows_refresh_both_indexes() {
    let (_temp, path, conn) = fixture();
    let run = || normalize(&path, vec!["d:/IN".into()], &AtomicBool::new(false), |_| {}).unwrap();
    let result = run();
    assert_eq!(result["scanned"], 5);
    assert_eq!(result["renamed"], 2);
    assert_eq!(result["removed"], 2);
    assert_eq!(result["filesUpdated"], 1);
    for sql in [
        "SELECT updated_at FROM media_meta WHERE content_key='a'",
        "SELECT updated_at FROM media_tags WHERE content_key='a' AND tag='制服'",
    ] {
        let stamp: String = conn.query_row(sql, [], |r| r.get(0)).unwrap();
        assert_eq!(stamp.len(), 19);
        assert_eq!(&stamp[10..11], "T");
    }
    for table in ["media_fts", "media_search_fts"] {
        let sql =
            format!("SELECT actor,tags_text,full_path,count(*) FROM {table} WHERE content_key='a'");
        let (actor, tags, paths, count) = conn
            .query_row(&sql, [], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, usize>(3)?,
                ))
            })
            .unwrap();
        assert_eq!(actor, "Alicia");
        assert_eq!(
            tags.split_whitespace().collect::<HashSet<_>>(),
            HashSet::from(["黑丝", "制服", "高清", "未知"])
        );
        assert!(paths.contains("copy.mkv") && paths.contains("movie.mkv"));
        assert_eq!(count, 1);
    }
    assert_eq!(conn.query_row("SELECT count(*) FROM media_tags JOIN media_meta USING(content_key) WHERE (content_key='b' AND actor='张大户') OR (content_key='c' AND actor='男主角')",[],|r|r.get::<_,usize>(0)).unwrap(),2);
    assert_eq!(run()["filesUpdated"], 0);
}

#[test]
fn cancelled_cleanup_rolls_back_all_changes() {
    let (_temp, path, conn) = fixture();
    let cancel = AtomicBool::new(false);
    let result = normalize(&path, vec![], &cancel, |m| {
        if m.contains("更新检索索引") {
            cancel.store(true, Ordering::Relaxed)
        }
    })
    .unwrap();
    assert_eq!(result["cancelled"], true);
    assert_eq!(result["filesUpdated"], 0);
    assert_eq!(
        conn.query_row("SELECT count(*) FROM media_tags", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        9
    );
    assert_eq!(
        conn.query_row(
            "SELECT actor FROM media_meta WHERE content_key='a'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "演员、Alicia、潘金莲"
    );
}

#[test]
fn missing_database_is_not_created() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("missing.sqlite");
    assert!(normalize(
        path.to_str().unwrap(),
        vec![],
        &AtomicBool::new(false),
        |_| {}
    )
    .unwrap_err()
    .contains("找不到语义索引"));
    assert!(!path.exists());
}

#[test]
fn unrelated_database_is_rejected_before_schema_creation() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("other.sqlite");
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch("CREATE TABLE unrelated(id INTEGER)")
        .unwrap();
    let error = normalize(
        path.to_str().unwrap(),
        vec![],
        &AtomicBool::new(false),
        |_| {},
    )
    .unwrap_err();
    assert!(error.contains("不是可识别的语义索引"));
    assert_eq!(
        conn.query_row("SELECT count(*) FROM sqlite_master", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn mirror_failure_rolls_back_canonical_index_and_metadata() {
    let (_temp, path, conn) = fixture();
    conn.execute_batch("DROP TABLE media_search_fts;
    CREATE TABLE media_search_fts(content_key TEXT,full_path TEXT,code TEXT,actor TEXT,title TEXT,caption TEXT,plot_summary TEXT,tags_text TEXT);
    CREATE TRIGGER fail_mirror BEFORE INSERT ON media_search_fts BEGIN SELECT RAISE(ABORT,'test mirror failure'); END;").unwrap();
    assert!(normalize(&path, vec![], &AtomicBool::new(false), |_| {})
        .unwrap_err()
        .contains("test mirror failure"));
    assert_eq!(
        conn.query_row(
            "SELECT actor FROM media_fts WHERE content_key='a'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "旧值"
    );
    assert_eq!(
        conn.query_row("SELECT count(*) FROM media_tags", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        9
    );
    assert_eq!(
        conn.query_row(
            "SELECT actor FROM media_meta WHERE content_key='a'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "演员、Alicia、潘金莲"
    );
}
