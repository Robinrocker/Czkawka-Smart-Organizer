use super::*;

fn fixture() -> (tempfile::TempDir, String, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir
        .path()
        .join("人物.sqlite")
        .to_string_lossy()
        .into_owned();
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(include_str!("../../schema.sql"))
        .unwrap();
    conn.execute_batch(r"
        CREATE TABLE content_files(content_key TEXT,path TEXT,size INTEGER);
        INSERT INTO content_files VALUES('a','D:\图\a.mp4',10),('a','F:\副本\a.mp4',11),
            ('b','D:\图库\b.jpg',20),('c','E:\c.png',30),('d','E:\d.jpg',40);
        INSERT INTO media_meta(content_key,full_path,actor,title) VALUES
            ('a','D:\图\a.mp4','Alice','标题'),('b','D:\图库\b.jpg','  ',NULL),('c','E:\c.png','手工',NULL);
        INSERT INTO media_tags(content_key,tag,source) VALUES
            ('a','自动','embed_auto'),('a','手动','manual'),('a','剧情','plot_tag'),
            ('a','视觉','vlm_caption'),('a','导入','nfo'),('b','自动','embed_auto');
        CREATE TABLE face_persons(person_id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL DEFAULT '',
            cover_face_id INTEGER,merged_into INTEGER,updated_at TEXT NOT NULL);
        CREATE TABLE face_embeddings(face_id INTEGER PRIMARY KEY AUTOINCREMENT,content_key TEXT NOT NULL,
            frame_sec REAL NOT NULL DEFAULT 0.0,bbox_x1 REAL,bbox_y1 REAL,bbox_x2 REAL,bbox_y2 REAL,
            det_score REAL NOT NULL,dim INTEGER NOT NULL DEFAULT 512,vec BLOB NOT NULL,
            thumb_path TEXT NOT NULL DEFAULT '',person_id INTEGER,model TEXT NOT NULL DEFAULT 'buffalo_l',
            updated_at TEXT NOT NULL);
        INSERT INTO face_persons VALUES(1,'Alice',3,NULL,''),(2,'Bob',5,NULL,''),(3,'空',NULL,NULL,''),(4,'已合并',NULL,1,'');
        INSERT INTO face_embeddings(face_id,content_key,frame_sec,det_score,vec,thumb_path,person_id,updated_at)
            VALUES(1,'a',2,.8,x'','1.jpg',1,''),(2,'a',6,.9,x'','2.jpg',1,''),
            (3,'b',0,.95,x'','3.jpg',1,''),(4,'c',0,.65,x'','4.jpg',1,''),
            (5,'a',3,.99,x'','5.jpg',2,''),(6,'a',4,.93,x'','6.jpg',4,''),
            (7,'gone',0,.99,x'','7.jpg',3,''),(8,'d',0,.70,x'','8.jpg',1,'');
    ").unwrap();
    (dir, path, conn)
}

fn value<T: rusqlite::types::FromSql>(conn: &Connection, sql: &str) -> T {
    conn.query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn person_ratings_and_profile_patches_maintain_old_indexes_and_explicit_unlocks() {
    use serde_json::json;
    let (_tmp, path, db) = fixture();
    let person = || {
        json!(list_face_persons(&path, vec![], Some("Alice".into()))
            .unwrap()
            .remove(0))
    };
    let save = |data| {
        update_person_profile(&path, serde_json::from_value(data).unwrap())
            .unwrap()
            .changed
    };
    let old = person();
    for key in ["birthYear", "heightCm", "bustCm", "waistCm", "hipCm"] {
        assert!(old.get(key).unwrap().is_null());
    }
    assert_eq!(old["rating"], 0);
    assert_eq!(old["cup"], "");
    assert_eq!(old["profileNote"], "");
    assert_eq!(old["profileLocked"], false);
    assert_eq!(save(json!({"personId":1})), 0);
    for invalid in [-1, 6] {
        assert!(set_person_rating(&path, 1, invalid).is_err());
    }
    let cols = columns(&db, "face_persons").unwrap();
    assert!(!cols.contains("rating") && !cols.contains("profile_locked"));
    assert_eq!(set_person_rating(&path, 1, 5).unwrap().changed, 1);
    assert_eq!(set_person_rating(&path, 1, 5).unwrap().changed, 0);
    assert_eq!(set_person_rating(&path, 4, 4).unwrap().changed, 0);
    assert_eq!(person()["rating"], 5);
    assert!(!columns(&db, "face_persons")
        .unwrap()
        .contains("profile_locked"));
    let fields = json!({"personId":1,"birthYear":1990,"heightCm":166,"bustCm":90,"waistCm":62,"hipCm":92,
                       "cup":"D","profileNote":"手工记录"});
    assert_eq!(save(fields.clone()), 1);
    assert_eq!(save(fields.clone()), 0);
    let current = person();
    for (name, expected) in fields.as_object().unwrap() {
        assert_eq!(&current[name], expected);
    }
    assert_eq!(current["rating"], 5);
    assert_eq!(current["profileLocked"], true);
    assert_eq!(save(json!({"personId":1,"profileLocked":false})), 1);
    assert_eq!(person()["profileLocked"], false);
    assert_eq!(
        save(json!({"personId":1,"heightCm":null,"cup":null,"profileLocked":false})),
        1
    );
    let cleared = person();
    assert_eq!(cleared["heightCm"], json!(null));
    assert_eq!(cleared["cup"], "");
    assert_eq!(cleared["profileLocked"], false);
    assert_eq!(cleared["birthYear"], 1990);
    assert_eq!(save(json!({"personId":1,"profileNote":""})), 1);
    assert_eq!(person()["profileLocked"], true);
    assert_eq!(person()["profileNote"], "");
    assert_eq!(set_person_rating(&path, 1, 0).unwrap().changed, 1);
    assert_eq!(person()["rating"], 0);
    assert_eq!(save(json!({"personId":4,"heightCm":165})), 0);
}

#[test]
fn weight_and_profile_tags_support_legacy_reads_and_partial_updates() {
    use serde_json::json;
    let (_tmp, path, db) = fixture();
    let person = || {
        json!(list_face_persons(&path, vec![], Some("Alice".into()))
            .unwrap()
            .remove(0))
    };
    let save = |data| update_person_profile(&path, serde_json::from_value(data).unwrap());
    let old = person();
    assert_eq!(old.get("weightKg"), Some(&json!(null)));
    assert_eq!(old["profileTags"], json!([]));
    for kg in [34, 121] {
        let err = save(json!({"personId":1,"weightKg":kg,"profileTags":["无效"]}))
            .err()
            .unwrap();
        assert!(err.contains("35") && err.contains("120"));
    }
    let cols = columns(&db, "face_persons").unwrap();
    assert!(!cols.contains("weight_kg") && !cols.contains("profile_tags"));

    let patch = json!({"personId":1,"weightKg":35,
        "profileTags":[" #短发 ","短发","  ","运动、自然，运动","A","a","B,C","D","E","F","G","H"]});
    assert_eq!(save(patch.clone()).unwrap().changed, 1);
    assert_eq!(save(patch).unwrap().changed, 0);
    assert_eq!(person()["weightKg"], 35);
    assert_eq!(
        value::<String>(
            &db,
            "SELECT profile_tags FROM face_persons WHERE person_id=1"
        ),
        "短发,运动,自然,A,B,C,D,E,F,G"
    );
    assert_eq!(
        value::<String>(
            &db,
            "SELECT profile_tags FROM face_persons WHERE person_id=2"
        ),
        ""
    );
    save(json!({"personId":1,"weightKg":120})).unwrap();
    assert_eq!(
        person()["profileTags"],
        json!(["短发", "运动", "自然", "A", "B", "C", "D", "E", "F", "G"])
    );
    db.execute_batch(
        "UPDATE face_persons SET profile_tags=' 自然、运动，短发,自然、' WHERE person_id=1",
    )
    .unwrap();
    assert_eq!(person()["profileTags"], json!(["自然", "运动", "短发"]));
    save(json!({"personId":1,"profileTags":[]})).unwrap();
    assert_eq!(person()["weightKg"], 120);
    assert_eq!(person()["profileTags"], json!([]));
    save(json!({"personId":1,"weightKg":null})).unwrap();
    assert_eq!(person()["weightKg"], json!(null));
}

#[test]
fn failed_profile_update_rolls_back_column_migrations() {
    let (_tmp, path, db) = fixture();
    db.execute_batch("CREATE TRIGGER fail BEFORE UPDATE ON face_persons BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
    let req = serde_json::from_str(r#"{"personId":1,"heightCm":166}"#).unwrap();
    assert!(update_person_profile(&path, req).is_err());
    let cols = columns(&db, "face_persons").unwrap();
    assert!(!cols.contains("height_cm") && !cols.contains("rating"));
    assert!(!cols.contains("weight_kg") && !cols.contains("profile_tags"));
}

#[test]
fn export_uses_only_current_owned_jpeg_and_replaces_temp_copy() {
    use std::fs;
    let (tmp, path, db) = fixture();
    let root = tmp.path();
    let config = crate::config::AppConfig {
        engine_dir: root.to_string_lossy().into_owned(),
        db_path: path,
        python_exe: String::new(),
        roots: vec![],
        theme: String::new(),
    };
    let dir = root.join("人脸头像");
    fs::create_dir(&dir).unwrap();
    let source = dir.join("头像.JPEG");
    let image = image::RgbImage::new(8, 8);
    image.save(&source).unwrap();
    let export = |id| export_person_face_for_lookup(&config, id, root);
    let cover = |p: &Path| {
        db.execute(
            "UPDATE face_embeddings SET thumb_path=? WHERE face_id=3",
            [p.to_str().unwrap()],
        )
        .unwrap();
    };
    assert!(export(1).is_err());
    assert!(export(3).is_err());
    assert!(export(0).is_err());
    cover(&source);
    let output = export(1).unwrap();
    assert_eq!(output, root.join("czkawka_face_lookup/person_1.jpg"));
    assert_eq!(fs::read(&output).unwrap(), fs::read(&source).unwrap());
    fs::write(&output, "outdated").unwrap();
    let linked = root.join("linked.jpg");
    fs::hard_link(&output, &linked).unwrap();
    export(1).unwrap();
    assert_eq!(fs::read(&linked).unwrap(), b"outdated");
    assert_eq!(fs::read(&output).unwrap(), fs::read(&source).unwrap());
    image.save(root.join("outside.jpg")).unwrap();
    image.save(dir.join("bad.png")).unwrap();
    fs::copy(dir.join("bad.png"), dir.join("fake.jpg")).unwrap();
    for invalid in [
        root.join("outside.jpg"),
        dir.join("../outside.jpg"),
        dir.join("bad.png"),
        dir.join("fake.jpg"),
        dir.join("missing.jpg"),
    ] {
        cover(&invalid);
        assert!(export(1).is_err());
    }
    cover(&source);
    db.execute_batch("UPDATE face_persons SET cover_face_id=3 WHERE person_id=2")
        .unwrap();
    assert!(export(2).is_err());
}

#[test]
fn list_face_persons_scopes_counts_and_covers() {
    let (_tmp, path, _conn) = fixture();
    let all = list_face_persons(&path, vec![], None).unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(
        (all[0].person_id, all[0].file_count, all[0].face_count),
        (1, 4, 5)
    );
    assert_eq!(all[0].cover_face_id, Some(3));
    let found = list_face_persons(&path, vec!["d:/图/".into()], Some("LIc".into())).unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!((found[0].file_count, found[0].face_count), (1, 2));
    assert_eq!(found[0].cover_thumb_path, "2.jpg");
}

#[test]
fn web_cover_loads_without_counting_as_a_work_or_sample() {
    let (tmp, path, conn) = fixture();
    let dir = tmp.path().join("人脸头像");
    std::fs::create_dir(&dir).unwrap();
    let thumb = dir.join("alice.jpg");
    image::RgbImage::new(128, 128).save(&thumb).unwrap();
    conn.execute(
        "INSERT INTO face_embeddings(face_id,content_key,frame_sec,det_score,vec,thumb_path,person_id,updated_at)
         VALUES(9,'web_avatar:1',-1,1,x'',?1,1,'')",
        [thumb.to_str().unwrap()],
    ).unwrap();
    set_face_person_cover(&path, 1, 9).unwrap();
    let config = crate::config::AppConfig {
        engine_dir: tmp.path().to_string_lossy().into_owned(),
        db_path: path.clone(),
        python_exe: String::new(),
        roots: vec![],
        theme: String::new(),
    };
    let scoped = list_face_persons(&path, vec!["D:/图".into()], Some("Alice".into())).unwrap();
    assert_eq!((scoped[0].file_count, scoped[0].face_count), (1, 2));
    assert_eq!(scoped[0].cover_face_id, Some(9));
    assert!(crate::thumbs::face(&config, &scoped[0].cover_thumb_path)
        .unwrap()
        .starts_with("data:image/jpeg;base64,/9j/"));
    // Even if the avatar file itself is later indexed, it cannot become a work.
    conn.execute(
        "INSERT INTO content_files VALUES('web_avatar:1',?1,10)",
        [thumb.to_str().unwrap()],
    )
    .unwrap();
    let all = list_face_persons(&path, vec![], None).unwrap();
    assert_eq!((all[0].file_count, all[0].face_count), (4, 5));
    assert_eq!(all[0].cover_face_id, Some(9));
    let page = list_person_media(&path, 1, vec![], None, None).unwrap();
    assert_eq!(page.total, 4);
    assert!(page
        .items
        .iter()
        .all(|item| item.content_key != "web_avatar:1"));
    let faces = list_person_faces(&path, 1, None).unwrap();
    assert_eq!(faces.len(), 5);
    assert!(faces.iter().all(|face| face.face_id != 9));
    assert!(split_faces_to_new_person(&path, vec![1, 9], None).is_err());
    assert_eq!(list_person_faces(&path, 1, None).unwrap().len(), 5);
}

#[test]
fn list_person_media_paged_and_deduplicated() {
    let (_tmp, path, conn) = fixture();
    conn.execute(
        "UPDATE media_meta SET release_year=2008,subtitle_status='embedded',
         mosaic_status='uncensored' WHERE content_key='a'",
        [],
    )
    .unwrap();
    let page = list_person_media(&path, 1, vec![], Some(1), Some(1)).unwrap();
    assert_eq!((page.total, page.items.len()), (4, 1));
    assert_eq!(
        list_person_media(&path, 1, vec![], None, Some(100))
            .unwrap()
            .total,
        4
    );
    let scoped = list_person_media(&path, 1, vec!["F:/".into()], None, None).unwrap();
    assert_eq!(scoped.total, 1);
    assert_eq!(scoped.items[0].size, Some(11));
    assert_eq!(serde_json::json!(scoped.items[0])["releaseYear"], 2008);
    assert_eq!(
        serde_json::json!(scoped.items[0])["subtitleStatus"],
        "embedded"
    );
    assert_eq!(
        serde_json::json!(scoped.items[0])["mosaicStatus"],
        "uncensored"
    );
    assert_eq!(scoped.items[0].tags.len(), 5);
}

#[test]
fn credits_and_samples_form_one_scoped_paginated_library() {
    let (_tmp, path, c) = fixture();
    c.execute_batch(
        r"
        CREATE TABLE face_person_aliases(alias TEXT PRIMARY KEY, person_id INTEGER);
        INSERT INTO face_person_aliases VALUES(' 旧名 ',2),('无名别名',5),('已并别名',4);
        INSERT INTO face_persons VALUES(5,' ',NULL,NULL,'');
        INSERT INTO face_embeddings(content_key,det_score,vec,person_id,updated_at)
          VALUES('a',1,x'',5,'');
        INSERT INTO media_meta(content_key,full_path,actor) VALUES
          ('e','D:\图\e.mp4','甲、 Bob ，旧名,Bob/丙／丁'),
          ('f','D:\图\f.mp4','甲／旧名'),
          ('g','D:\图\g.mp4','Bobby、旧名字、无名别名、已并别名'),
          ('h','D:\图\h.mp4','Bob'),
          ('i','D:\图库\i.mp4','Bob'),
          ('web_avatar:2','D:\图\avatar.jpg','Bob');
        INSERT INTO content_files VALUES('e','D:\图\副本.mp4',1);
    ",
    )
    .unwrap();
    let roots = vec!["D:/图".to_string()];
    let wall = list_face_persons(&path, roots.clone(), None).unwrap();
    let bob = wall.iter().find(|p| p.person_id == 2).unwrap();
    assert_eq!((bob.file_count, bob.face_count), (4, 1));
    assert_eq!(
        wall.iter().find(|p| p.person_id == 5).unwrap().file_count,
        1
    );
    assert!(!wall.iter().any(|p| p.person_id == 4));
    let page =
        |id, offset| list_person_media(&path, id, roots.clone(), Some(2), Some(offset)).unwrap();
    let keys = |page: MediaSearchResult| {
        page.items
            .into_iter()
            .map(|m| m.content_key)
            .collect::<Vec<_>>()
    };
    assert_eq!(page(2, 0).total, 4);
    assert_eq!(keys(page(2, 0)), ["a", "e"]);
    assert_eq!(keys(page(2, 2)), ["f", "h"]);
    assert_eq!(page(2, 4).total, 4);
    assert_eq!(keys(page(5, 0)), ["a"]);
    assert_eq!(page(4, 0).total, 0);
    assert_eq!(
        list_person_media(&path, 2, vec![], None, None)
            .unwrap()
            .total,
        5
    );
    delete_face_samples(&path, vec![5]).unwrap();
    let wall = list_face_persons(&path, roots.clone(), Some("Bob".into())).unwrap();
    assert_eq!((wall[0].file_count, wall[0].face_count), (3, 0));
    assert_eq!(
        (wall[0].cover_face_id, wall[0].cover_thumb_path.as_str()),
        (None, "")
    );
    assert_eq!(page(2, 0).total, 3);
}

#[test]
fn folded_names_unify_samples_credits_and_all_scoped_copies() {
    let (_tmp, path, c) = fixture();
    c.execute_batch(
        r"
        INSERT INTO face_persons VALUES(10,'冬愛琴音',NULL,NULL,''),(11,'岬櫻',NULL,NULL,''),
            (12,'緒奈萌',NULL,NULL,''),(13,'萌',NULL,NULL,''),(14,'琴音',NULL,NULL,'');
        CREATE TABLE face_person_aliases(alias TEXT PRIMARY KEY,person_id INTEGER);
        INSERT INTO face_person_aliases VALUES(' 旧 藝名 ',10),('冬爱琴音',10);
        INSERT INTO content_files VALUES
            ('dir1','D:\Media\骑\冬愛琴音\PRED-197.ts',1),
            ('dir2','D:\Media\骑\冬爱琴音\下级\part.mp4',1),
            ('dir3','D:\Media\骑\冬愛琴音\third.mp4',1),
            ('dir4','D:\Media\骑\冬愛琴音\冬爱琴音-4.mp4',1),
            ('filename','D:\Media\骑\永瀬唯\VRTM-481-冬愛琴音.mp4',1),
            ('sample','D:\Media\骑\other.mp4',1),
            ('aliasdir','D:/Media/骑/旧艺名/extra.mp4',1),
            ('wrong','D:\Media\骑\冬愛琴音合辑\other.mp4',1),
            ('outside','D:\Media\骑士\冬愛琴音\x.mp4',1),
            ('outside','D:\Media\骑\no_name.mp4',1),
            ('sakura','D:/Media/骑/岬桜/part/one.mp4',1),
            ('moe','D:\Media\骑\緒奈萌\one.mp4',1),
            ('single','D:\Media\骑\萌\one.mp4',1),
            ('web_avatar:10','D:\Media\骑\冬愛琴音\avatar.jpg',1);
        INSERT INTO media_meta(content_key, full_path, actor) VALUES
            ('dir3','D:\Media\骑\elsewhere.mp4',NULL),
            ('dir4','D:\Media\骑\冬愛琴音\冬爱琴音-4.mp4','冬愛琴音'),
            ('credit','D:\Media\骑\credit.mp4','甲、乙，丙,冬 爱琴音/岬樱／绪奈萌'),
            ('aliascredit','D:\Media\骑\old.mp4','旧艺名'),
            ('aliasfile','D:\Media\骑\prefix-旧艺名.mp4',NULL),
            ('wrong','D:\Media\骑\no.mp4','冬愛琴音子'),
            ('onechar','D:\Media\骑\小萌.mp4',NULL);
        INSERT INTO face_embeddings(content_key,det_score,vec,person_id,updated_at)
            VALUES('dir4',1,x'',10,''),('sample',1,x'',10,'');
    ",
    )
    .unwrap();
    let roots = vec!["D:/Media/骑".to_owned()];
    let wall = list_face_persons(&path, roots.clone(), None).unwrap();
    let check = |id, samples, keys: &[&str]| {
        let p = wall.iter().find(|p| p.person_id == id).unwrap();
        assert_eq!((p.file_count, p.face_count), (keys.len(), samples));
        let page = list_person_media(&path, id, roots.clone(), None, None).unwrap();
        assert_eq!(page.total, keys.len());
        let mut actual: Vec<_> = page.items.iter().map(|i| i.content_key.as_str()).collect();
        actual.sort_unstable();
        assert_eq!(actual, keys);
    };
    check(
        10,
        2,
        &[
            "aliascredit",
            "aliasdir",
            "aliasfile",
            "credit",
            "dir1",
            "dir2",
            "dir3",
            "dir4",
            "filename",
            "sample",
        ],
    );
    check(11, 0, &["credit", "sakura"]);
    check(12, 0, &["credit", "moe"]);
    check(13, 0, &["single"]);
    check(14, 0, &["dir4", "filename"]);
    let filtered = list_face_persons(&path, roots.clone(), Some("岬 樱".into())).unwrap();
    assert_eq!(filtered.len(), 1);
    assert_eq!(filtered[0].name, "岬櫻");
    for name in ["冬 愛 琴音", "冬爱琴音"] {
        let result = search(
            &path,
            SearchParams {
                actor: Some(name.into()),
                roots: Some(roots.clone()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(result.total, 2);
        assert!(result
            .items
            .iter()
            .all(|m| matches!(m.content_key.as_str(), "dir4" | "credit")));
    }
}

#[test]
fn fold_names_preserves_kana_and_punctuation() {
    assert_eq!(
        fold_zh_name(" A　B\t沢桜瀬絵亜実広辺斎斉黒歩蛍薫恵穂咲あ-葵"),
        "ab泽樱濑绘亚实广边斋齐黑步萤薰惠穗咲あ-葵"
    );
    assert_eq!(fold_zh_name("裡裏蘋果壟斷"), "里里苹果垄断");
}

#[test]
fn named_people_without_samples_can_have_credits_or_only_a_web_cover() {
    let (_tmp, path, c) = fixture();
    c.execute_batch("
        DELETE FROM face_embeddings WHERE person_id=3;
        UPDATE media_meta SET actor='甲/空' WHERE content_key='c';
        INSERT INTO face_persons VALUES(5,'头像',9,NULL,''),(6,'旧封面',99,NULL,'');
        INSERT INTO face_embeddings(face_id,content_key,frame_sec,det_score,vec,thumb_path,person_id,updated_at)
          VALUES(9,'web_avatar:5',-1,1,x'','web.jpg',5,'');
    ").unwrap();
    let wall = list_face_persons(&path, vec!["E:/".into()], None).unwrap();
    // Keep a named row with only a legacy cover reference. Never substitute
    // a thumbnail from a different root (Bob has samples only under D:).
    let legacy = wall.iter().find(|p| p.person_id == 6).unwrap();
    assert_eq!((legacy.file_count, legacy.face_count), (0, 0));
    assert!(legacy.cover_thumb_path.is_empty());
    assert!(!wall.iter().any(|p| p.person_id == 2));
    let named = wall.iter().find(|p| p.person_id == 3).unwrap();
    assert_eq!((named.file_count, named.face_count), (1, 0));
    assert_eq!(
        list_person_media(&path, 3, vec![], None, None)
            .unwrap()
            .total,
        1
    );
    let portrait = wall.iter().find(|p| p.person_id == 5).unwrap();
    assert_eq!((portrait.file_count, portrait.face_count), (0, 0));
    assert_eq!(portrait.cover_face_id, Some(9));
    assert_eq!(portrait.cover_thumb_path, "web.jpg");
    assert_eq!(
        list_person_media(&path, 5, vec![], None, None)
            .unwrap()
            .total,
        0
    );
}

#[test]
fn list_person_faces_keeps_video_samples() {
    let (_tmp, path, _conn) = fixture();
    let faces = list_person_faces(&path, 1, Some(3)).unwrap();
    assert_eq!(faces.len(), 3);
    assert_eq!(faces[1].name, "a.mp4");
    assert_eq!((faces[1].frame_sec, faces[2].frame_sec), (6.0, 2.0));
    assert!(list_person_faces(&path, 4, None).unwrap().is_empty());
}

#[test]
fn cover_requires_an_active_owner_and_existing_sample() {
    let (_tmp, path, c) = fixture();
    for (owner, sample) in [(1, 5), (4, 6), (1, 900), (900, 1)] {
        assert!(set_face_person_cover(&path, owner, sample).is_err());
    }
    assert_eq!(
        value::<i64>(
            &c,
            "SELECT cover_face_id FROM face_persons WHERE person_id=1"
        ),
        3
    );
    assert_eq!(set_face_person_cover(&path, 1, 1).unwrap().changed, 1);
    assert_eq!(
        value::<i64>(
            &c,
            "SELECT cover_face_id FROM face_persons WHERE person_id=1 AND updated_at<>''"
        ),
        1
    );
}

#[test]
fn locked_cover_survives_cleanup_until_its_sample_is_removed() {
    let (_tmp, path, c) = fixture();
    for id in [2, 1] {
        set_face_person_cover(&path, 1, id).unwrap();
    }
    c.execute_batch(
        "ALTER TABLE face_embeddings ADD COLUMN gender INTEGER;
                    UPDATE face_embeddings SET gender=1 WHERE face_id=3",
    )
    .unwrap();
    let cover = || {
        c.query_row(
            "SELECT cover_face_id,cover_locked FROM face_persons WHERE person_id=1",
            [],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?)),
        )
        .unwrap()
    };
    clear_face_data(&path, "non_female").unwrap();
    assert_eq!(cover(), (1, true));
    c.execute("UPDATE face_embeddings SET gender=1 WHERE face_id=1", [])
        .unwrap();
    clear_face_data(&path, "non_female").unwrap();
    assert_eq!(cover(), (2, false));
}

#[test]
fn delete_face_person_removes_only_exact_unlocked_credits_and_owned_rows() {
    let (_tmp, path, c) = fixture();
    c.execute_batch(
        "UPDATE face_persons SET name='  白幼瘦  ' WHERE person_id=1;
         CREATE TABLE face_person_aliases(alias TEXT PRIMARY KEY,person_id INTEGER);
         INSERT INTO face_person_aliases VALUES('旧名',1),('其他',2);
         INSERT INTO face_embeddings(content_key,frame_sec,det_score,vec,person_id,updated_at)
             VALUES('web_avatar:1',-1,1,x'',1,'');
         UPDATE media_meta SET actor='甲、 白幼瘦 ,乙／白幼瘦 / 白幼瘦子' WHERE content_key='a';
         UPDATE media_meta SET actor='白幼瘦' WHERE content_key='b';
         UPDATE media_meta SET actor='白幼瘦',manual_locked=1 WHERE content_key='c';
         INSERT INTO media_meta(content_key,actor) VALUES('other','白幼瘦'),('web_avatar:1','白幼瘦');
         CREATE VIRTUAL TABLE media_search_fts USING fts5(content_key UNINDEXED,full_path,
             code,actor,title,caption,plot_summary,tags_text,tokenize='trigram')",
    ).unwrap();
    for key in ["a", "b", "c"] {
        refresh_metadata_fts(&c, key).unwrap();
    }
    // Six embeddings, one person, one alias, two credits and one ignored directory.
    assert_eq!(
        delete_face_person(&path, 1, Some(true)).unwrap().changed,
        11
    );
    assert_eq!(
        value::<String>(
            &c,
            "SELECT dir_name FROM face_ignored_dirs WHERE created_at>0"
        ),
        "白幼瘦"
    );
    assert_eq!(
        value::<usize>(&c, "SELECT count(*) FROM face_persons WHERE person_id=1"),
        0
    );
    assert_eq!(
        value::<usize>(&c, "SELECT count(*) FROM face_embeddings"),
        3
    );
    assert_eq!(
        value::<String>(&c, "SELECT group_concat(alias) FROM face_person_aliases"),
        "其他"
    );
    for table in ["media_meta", "media_fts", "media_search_fts"] {
        for (key, expected) in [("a", "甲、乙、白幼瘦子"), ("b", ""), ("c", "白幼瘦")] {
            assert_eq!(
                value::<String>(
                    &c,
                    &format!("SELECT actor FROM {table} WHERE content_key='{key}'")
                ),
                expected
            );
        }
    }
    assert_eq!(
        value::<usize>(
            &c,
            "SELECT count(*) FROM media_meta
             WHERE content_key IN ('other','web_avatar:1') AND actor='白幼瘦'"
        ),
        2
    );
    assert_eq!(value::<usize>(&c, "SELECT count(*) FROM content_files"), 5);
    assert!(delete_face_person(&path, 1, Some(true)).is_err());
    assert!(delete_face_person(&path, 4, Some(true)).is_err());
}

#[test]
fn delete_face_person_rolls_back_even_on_last_delete() {
    let (_tmp, path, c) = fixture();
    refresh_metadata_fts(&c, "a").unwrap();
    c.execute_batch(
        "CREATE TRIGGER fail_delete BEFORE DELETE ON face_persons
         BEGIN SELECT raise(ABORT,'blocked'); END",
    )
    .unwrap();
    assert!(matches!(delete_face_person(&path, 1, Some(true)), Err(e) if e.contains("blocked")));
    assert!(!has(&c, "face_ignored_dirs").unwrap());
    assert_eq!(
        value::<usize>(&c, "SELECT count(*) FROM face_embeddings WHERE person_id=1"),
        5
    );
    for table in ["media_meta", "media_fts"] {
        assert_eq!(
            value::<String>(
                &c,
                &format!("SELECT actor FROM {table} WHERE content_key='a'")
            ),
            "Alice"
        );
    }
}

#[test]
fn delete_face_samples_repairs_only_lost_covers_and_skips_web_avatars() {
    let (_tmp, path, c) = fixture();
    c.execute_batch(
        "ALTER TABLE face_embeddings ADD COLUMN quality REAL DEFAULT 0;
         UPDATE face_embeddings SET quality=0.8 WHERE face_id IN (1,4);
         INSERT INTO face_embeddings(face_id,content_key,frame_sec,det_score,quality,vec,person_id,updated_at)
            VALUES(9,'web_avatar:1',-1,1,1,x'',1,''),(10,'b',0,1,1,x'',2,'')",
    ).unwrap();
    set_face_person_cover(&path, 1, 3).unwrap();
    set_face_person_cover(&path, 2, 5).unwrap();
    assert!(delete_face_samples(&path, vec![]).is_err());
    assert_eq!(
        delete_face_samples(&path, vec![3, 3, 9, 10, 99])
            .unwrap()
            .changed,
        2
    );
    let cover = |id| {
        c.query_row(
            "SELECT cover_face_id,cover_locked FROM face_persons WHERE person_id=?",
            [id],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?)),
        )
        .unwrap()
    };
    assert_eq!(cover(1), (1, false));
    assert_eq!(cover(2), (5, true));
    set_face_person_cover(&path, 1, 9).unwrap();
    assert_eq!(
        delete_face_samples(&path, vec![1, 2, 4, 8, 9])
            .unwrap()
            .changed,
        4
    );
    assert_eq!(cover(1), (9, true));
    assert_eq!(delete_face_samples(&path, vec![9]).unwrap().changed, 0);
    assert_eq!(
        value::<String>(
            &c,
            "SELECT content_key FROM face_embeddings WHERE face_id=9"
        ),
        "web_avatar:1"
    );
}

#[test]
fn delete_face_samples_keeps_named_people_and_cleans_empty_unnamed_people() {
    let (_tmp, path, c) = fixture();
    c.execute_batch("UPDATE face_persons SET name='  ' WHERE person_id=3")
        .unwrap();
    set_face_person_cover(&path, 2, 5).unwrap();
    assert_eq!(delete_face_samples(&path, vec![5, 7]).unwrap().changed, 2);
    assert_eq!(
        value::<String>(
            &c,
            "SELECT name FROM face_persons
             WHERE person_id=2 AND cover_face_id IS NULL AND cover_locked=0"
        ),
        "Bob"
    );
    assert_eq!(
        value::<usize>(&c, "SELECT count(*) FROM face_persons WHERE person_id=3"),
        0
    );
}

#[test]
fn delete_face_samples_preserves_portrait_when_unnamed_group_empties() {
    let (_tmp, path, c) = fixture();
    c.execute_batch(
        "UPDATE face_persons SET name='' WHERE person_id=2;
         INSERT INTO face_embeddings(face_id,content_key,frame_sec,det_score,vec,person_id,updated_at)
             VALUES(9,'web_avatar:2',-1,1,x'',2,'')",
    ).unwrap();
    assert_eq!(delete_face_samples(&path, vec![5, 9]).unwrap().changed, 1);
    assert_eq!(
        value::<usize>(&c, "SELECT count(*) FROM face_persons WHERE person_id=2"),
        0
    );
    assert_eq!(
        value::<String>(
            &c,
            "SELECT content_key FROM face_embeddings WHERE face_id=9 AND person_id IS NULL"
        ),
        "web_avatar:2"
    );
}

#[test]
fn delete_last_sample_resets_both_scan_markers_even_for_unassigned_faces() {
    let (_tmp, path, c) = fixture();
    c.execute_batch(
        "
        CREATE TABLE face_scanned(content_key TEXT PRIMARY KEY);
        INSERT INTO face_scanned VALUES('a'),('b'),('c'),('web_avatar:1'),('untouched');
        CREATE TABLE face_scanned_files AS SELECT * FROM face_scanned;
        INSERT INTO face_embeddings(face_id,content_key,det_score,vec,person_id,updated_at)
          VALUES(9,'web_avatar:1',1,x'',1,'');
        UPDATE face_embeddings SET person_id=NULL WHERE face_id=6;
    ",
    )
    .unwrap();
    let markers = |table| {
        value::<String>(&c, &format!(
        "SELECT group_concat(content_key) FROM (SELECT content_key FROM {table} ORDER BY content_key)"))
    };
    assert_eq!(
        delete_face_samples(&path, vec![1, 2, 3, 5, 9])
            .unwrap()
            .changed,
        4
    );
    for table in ["face_scanned", "face_scanned_files"] {
        assert_eq!(markers(table), "a,c,untouched,web_avatar:1");
    }
    assert_eq!(delete_face_samples(&path, vec![6]).unwrap().changed, 1);
    for table in ["face_scanned", "face_scanned_files"] {
        assert_eq!(markers(table), "c,untouched,web_avatar:1");
    }
}

#[test]
fn delete_face_samples_rolls_back_if_cover_repair_fails() {
    let (_tmp, path, c) = fixture();
    c.execute_batch(
        "CREATE TABLE face_scanned AS SELECT 'b' content_key;
         CREATE TRIGGER fail_cover BEFORE UPDATE OF cover_face_id ON face_persons
         BEGIN SELECT raise(ABORT,'blocked'); END",
    )
    .unwrap();
    assert!(matches!(delete_face_samples(&path, vec![3,5]), Err(e) if e.contains("blocked")));
    assert_eq!(value::<usize>(&c, "SELECT count(*) FROM face_scanned"), 1);
    assert_eq!(
        value::<usize>(&c, "SELECT count(*) FROM face_embeddings"),
        8
    );
    assert!(!columns(&c, "face_persons")
        .unwrap()
        .contains("cover_locked"));
}

#[test]
fn clear_gender_is_compatible_with_legacy_and_partial_schema() {
    let (_tmp, path, c) = fixture();
    let legacy = list_person_faces(&path, 1, Some(1)).unwrap();
    assert_eq!(legacy[0].face_id, 3);
    assert!(legacy[0].gender.is_none() && legacy[0].quality.is_none());
    assert!(clear_face_data(&path, "ALL").is_err());
    assert_eq!(clear_face_data(&path, "non_female").unwrap().changed, 0);
    assert_eq!(
        value::<usize>(&c, "SELECT count(*) FROM face_embeddings"),
        8
    );
    c.execute_batch(
        "ALTER TABLE face_embeddings ADD COLUMN gender INTEGER;
                     UPDATE face_embeddings SET gender=1 WHERE face_id=3",
    )
    .unwrap();
    assert_eq!(clear_face_data(&path, "non_female").unwrap().changed, 1);
    assert_eq!(
        value::<i64>(
            &c,
            "SELECT cover_face_id FROM face_persons WHERE person_id=1"
        ),
        2
    );
}

#[test]
fn quality_orders_samples_and_repairs_only_affected_covers() {
    let (_tmp, path, c) = fixture();
    c.execute_batch(
        "ALTER TABLE face_embeddings ADD COLUMN quality REAL;
                     ALTER TABLE face_embeddings ADD COLUMN gender INTEGER;
                     CREATE TABLE face_scanned AS SELECT 'b' content_key, 1 face_count;
                     INSERT INTO face_persons VALUES(5,'旧编号',NULL,2,'');
                     UPDATE face_embeddings SET gender=1 WHERE face_id IN (3,5);
                     UPDATE face_embeddings SET quality=.97,gender=0 WHERE face_id IN (1,4);
                     UPDATE face_persons SET cover_face_id=NULL WHERE person_id=3;",
    )
    .unwrap();
    let faces = list_person_faces(&path, 1, Some(2)).unwrap();
    assert_eq!((faces[0].face_id, faces[1].face_id), (1, 4));
    assert_eq!((faces[0].quality, faces[0].gender), (Some(0.97), Some(0)));
    assert_eq!(clear_face_data(&path, "non_female").unwrap().changed, 2);
    assert_eq!(
        value::<i64>(
            &c,
            "SELECT cover_face_id FROM face_persons WHERE person_id=1"
        ),
        1
    );
    assert_eq!(
        value::<usize>(
            &c,
            "SELECT count(*) FROM face_persons WHERE person_id IN (2,5)"
        ),
        0
    );
    assert_eq!(
        value::<usize>(
            &c,
            "SELECT face_count FROM face_scanned WHERE content_key='b'"
        ),
        0
    );
    assert_eq!(
        value::<usize>(
            &c,
            "SELECT count(*) FROM face_persons WHERE person_id=3 AND cover_face_id IS NULL"
        ),
        1
    );
    assert_eq!(
        value::<usize>(
            &c,
            "SELECT count(*) FROM face_embeddings WHERE gender IS NULL"
        ),
        4
    );
    assert_eq!(clear_face_data(&path, "non_female").unwrap().changed, 0);
}

#[test]
fn clear_all_is_atomic_and_forgets_both_scan_marker_formats() {
    let (_tmp, path, c) = fixture();
    c.execute_batch("CREATE TABLE face_scanned AS SELECT 'a' content_key;
                     CREATE TABLE face_scanned_files AS SELECT 'b' content_key;
                     CREATE TRIGGER fail BEFORE DELETE ON face_scanned BEGIN SELECT RAISE(ABORT,'blocked'); END;").unwrap();
    assert!(clear_face_data(&path, "all").is_err());
    assert_eq!(
        value::<usize>(&c, "SELECT count(*) FROM face_embeddings"),
        8
    );
    c.execute_batch("DROP TRIGGER fail").unwrap();
    assert_eq!(clear_face_data(&path, "all").unwrap().changed, 8);
    for table in [
        "face_embeddings",
        "face_persons",
        "face_scanned",
        "face_scanned_files",
    ] {
        assert_eq!(
            value::<usize>(&c, &format!("SELECT count(*) FROM {table}")),
            0
        );
    }
    assert_eq!(value::<usize>(&c, "SELECT count(*) FROM media_meta"), 3);
    assert_eq!(clear_face_data(&path, "all").unwrap().changed, 0);
}

#[test]
fn rename_face_person_syncs_only_blank_or_previous_actor_and_fts() {
    let (_tmp, path, c) = fixture();
    assert_eq!(
        rename_face_person(&path, 1, "新名字".into(), true)
            .unwrap()
            .changed,
        1
    );
    assert_eq!(
        value::<i64>(&c, "SELECT count(*) FROM media_meta WHERE actor='新名字'"),
        3
    );
    assert_eq!(
        value::<String>(&c, "SELECT actor FROM media_meta WHERE content_key='c'"),
        "手工"
    );
    assert_eq!(
        value::<i64>(
            &c,
            "SELECT count(*) FROM media_fts WHERE media_fts MATCH '新名字'"
        ),
        3
    );
    assert!(
        value::<String>(&c, "SELECT full_path FROM media_fts WHERE content_key='a'")
            .contains("副本")
    );
    rename_face_person(&path, 1, "仅人物".into(), false).unwrap();
    assert_eq!(
        value::<String>(&c, "SELECT name FROM face_persons WHERE person_id=1"),
        "仅人物"
    );
    assert_eq!(
        value::<i64>(&c, "SELECT count(*) FROM media_meta WHERE actor='新名字'"),
        3
    );
}

#[test]
fn merge_syncs_only_source_works_preserves_locks_and_refreshes_both_indexes() {
    let (_tmp, path, c) = fixture();
    c.execute_batch("CREATE VIRTUAL TABLE media_search_fts USING fts5(content_key UNINDEXED,full_path,code,actor,title,caption,plot_summary,tags_text,tokenize='trigram');
        UPDATE media_meta SET actor='甲、 Bob ,乙／Alice / Bob、Bobby' WHERE content_key='a';
        UPDATE media_meta SET actor='Bob',manual_locked=1 WHERE content_key='c';
        INSERT INTO media_meta(content_key,actor,full_path) VALUES('other','Bob','other.jpg'),('unrelated','Bobby','unrelated.jpg');
        INSERT INTO face_embeddings(content_key,det_score,vec,person_id,updated_at)
            VALUES ('b',.5,x'',2,''),('c',.5,x'',2,''),('d',.5,x'',2,''),('unrelated',.5,x'',2,'');").unwrap();
    refresh_keys(&c, HashSet::from(["a".into(), "c".into()])).unwrap();
    assert_eq!(merge_face_persons(&path, 1, vec![2]).unwrap().changed, 5);
    let actor = |k: &str| {
        c.query_row(
            "SELECT actor FROM media_meta WHERE content_key=?",
            [k],
            |r| r.get::<_, String>(0),
        )
        .unwrap()
    };
    assert_eq!(actor("a"), "甲、Alice、乙、Bobby");
    assert_eq!(actor("b"), "Alice");
    assert_eq!(actor("d"), "Alice");
    assert_eq!(actor("c"), "Bob");
    assert_eq!(actor("other"), "Bob");
    assert_eq!(actor("unrelated"), "Bobby");
    for table in ["media_fts", "media_search_fts"] {
        assert_eq!(
            value::<usize>(
                &c,
                &format!("SELECT count(*) FROM {table} WHERE {table} MATCH 'Alice'")
            ),
            3
        );
    }
    assert_eq!(
        value::<String>(&c, "SELECT actor FROM media_fts WHERE content_key='c'"),
        "Bob"
    );
}

#[test]
fn merge_rolls_back_actor_alias_and_faces_on_index_failure() {
    let (_tmp, path, c) = fixture();
    c.execute_batch(
        "UPDATE media_meta SET actor='Bob' WHERE content_key='a';
        DROP TABLE media_fts; CREATE TABLE media_fts(invalid_column TEXT)",
    )
    .unwrap();
    assert!(merge_face_persons(&path, 1, vec![2]).is_err());
    assert_eq!(
        value::<String>(&c, "SELECT actor FROM media_meta WHERE content_key='a'"),
        "Bob"
    );
    assert_eq!(
        value::<i64>(&c, "SELECT person_id FROM face_embeddings WHERE face_id=5"),
        2
    );
    assert!(!has(&c, "face_person_aliases").unwrap());
}

#[test]
fn merge_face_persons_validates_all_and_repairs_cover() {
    let (_tmp, path, c) = fixture();
    assert!(merge_face_persons(&path, 1, vec![2, 999]).is_err());
    assert_eq!(
        value::<i64>(
            &c,
            "SELECT count(*) FROM sqlite_master WHERE name='face_person_aliases'"
        ),
        0
    );
    assert_eq!(
        value::<i64>(&c, "SELECT person_id FROM face_embeddings WHERE face_id=5"),
        2
    );
    assert_eq!(
        merge_face_persons(&path, 1, vec![2, 2, 1]).unwrap().changed,
        1
    );
    assert_eq!(
        value::<i64>(&c, "SELECT merged_into FROM face_persons WHERE person_id=2"),
        1
    );
    assert_eq!(
        value::<i64>(
            &c,
            "SELECT cover_face_id FROM face_persons WHERE person_id=1"
        ),
        5
    );
    assert!(merge_face_persons(&path, 2, vec![1]).is_err());
    assert_eq!(list_person_faces(&path, 1, None).unwrap().len(), 6);
}

#[test]
fn merge_records_names_and_redirects_aliases_atomically() {
    let (_tmp, path, c) = fixture();
    c.execute_batch(
        "UPDATE face_persons SET name='  Bob - 小明 / Alice、阿明  ' WHERE person_id=2;
         UPDATE face_persons SET name='曾用名' WHERE person_id=3;
         INSERT INTO face_persons(person_id,name,updated_at) VALUES(5,'  ',''),(6,'Alice',''),(7,'小七','');",
    ).unwrap();
    merge_face_persons(&path, 2, vec![3]).unwrap();
    c.execute_batch(
        "UPDATE face_person_aliases SET created_at=123 WHERE alias='曾用名';
         INSERT INTO face_person_aliases(alias,person_id) VALUES('Bob',7),('无关',7);",
    )
    .unwrap();
    assert!(merge_face_persons(&path, 1, vec![2, 999]).is_err());
    assert_eq!(
        value::<i64>(
            &c,
            "SELECT person_id FROM face_person_aliases WHERE alias='曾用名'"
        ),
        2
    );
    assert_eq!(
        value::<i64>(&c, "SELECT count(*) FROM face_person_aliases"),
        3
    );

    merge_face_persons(&path, 1, vec![2, 5, 6]).unwrap();
    let aliases = c
        .prepare("SELECT alias FROM face_person_aliases WHERE person_id=1 AND created_at>0")
        .unwrap()
        .query_map([], |r| r.get::<_, String>(0))
        .unwrap()
        .collect::<rusqlite::Result<HashSet<_>>>()
        .unwrap();
    assert_eq!(
        aliases,
        ["Bob - 小明 / Alice、阿明", "Bob", "小明", "阿明", "曾用名"]
            .map(String::from)
            .into()
    );
    assert_eq!(
        value::<i64>(&c, "SELECT count(*) FROM face_person_aliases"),
        6
    );
    assert_eq!(
        value::<f64>(
            &c,
            "SELECT created_at FROM face_person_aliases WHERE alias='曾用名'"
        ),
        123.0
    );
    assert_eq!(
        value::<i64>(
            &c,
            "SELECT person_id FROM face_person_aliases WHERE alias='无关'"
        ),
        7
    );
}

#[test]
fn split_faces_to_new_person_is_atomic_and_repairs_each_cover() {
    let (_tmp, path, c) = fixture();
    assert!(split_faces_to_new_person(&path, vec![1, 99], None).is_err());
    assert_eq!(value::<i64>(&c, "SELECT count(*) FROM face_persons"), 4);
    let split = split_faces_to_new_person(&path, vec![3, 5, 5], Some("新人".into())).unwrap();
    assert_eq!(split.moved_faces, 2);
    assert_eq!(
        value::<i64>(
            &c,
            "SELECT cover_face_id FROM face_persons WHERE person_id=1"
        ),
        2
    );
    assert_eq!(
        value::<Option<i64>>(
            &c,
            "SELECT cover_face_id FROM face_persons WHERE person_id=2"
        ),
        None
    );
    assert_eq!(
        value::<i64>(
            &c,
            "SELECT cover_face_id FROM face_persons WHERE name='新人'"
        ),
        5
    );
    assert_eq!(
        list_person_faces(&path, split.person_id, None)
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn clear_auto_tags_respects_sources_scope_and_fts() {
    let (_tmp, path, c) = fixture();
    assert!(clear_auto_tags(&path, vec![" ".into()]).is_err());
    assert_eq!(
        clear_auto_tags(&path, vec!["f:/副本".into()])
            .unwrap()
            .changed,
        1
    );
    assert_eq!(
        value::<String>(
            &c,
            "SELECT content_key FROM media_tags WHERE source='embed_auto'"
        ),
        "b"
    );
    let text = value::<String>(&c, "SELECT tags_text FROM media_fts WHERE content_key='a'");
    for tag in ["手动", "剧情", "视觉", "导入"] {
        assert!(text.contains(tag));
    }
    assert!(!text.contains("自动"));
    assert_eq!(clear_auto_tags(&path, vec![]).unwrap().changed, 1);
    assert_eq!(value::<i64>(&c, "SELECT count(*) FROM media_tags"), 4);
    assert_eq!(clear_auto_tags(&path, vec![]).unwrap().changed, 0);
}

#[test]
fn fts_failure_rolls_back_person_actor_and_tags() {
    let (_tmp, path, c) = fixture();
    c.execute_batch("DROP TABLE media_fts; CREATE TABLE media_fts(invalid_column TEXT)")
        .unwrap();
    assert!(rename_face_person(&path, 1, "失败".into(), true).is_err());
    assert_eq!(
        value::<String>(&c, "SELECT name FROM face_persons WHERE person_id=1"),
        "Alice"
    );
    assert_eq!(
        value::<String>(&c, "SELECT actor FROM media_meta WHERE content_key='a'"),
        "Alice"
    );
    assert!(clear_auto_tags(&path, vec![]).is_err());
    assert_eq!(
        value::<i64>(
            &c,
            "SELECT count(*) FROM media_tags WHERE source='embed_auto'"
        ),
        2
    );
}

#[test]
fn missing_face_tables_and_missing_database_are_read_only() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("missing.sqlite");
    let path = file.to_str().unwrap();
    for stage in 0..3 {
        assert!(list_face_persons(path, vec![], None).unwrap().is_empty());
        assert!(list_person_media(path, 1, vec![], None, None)
            .unwrap()
            .items
            .is_empty());
        assert!(list_person_faces(path, 1, None).unwrap().is_empty());
        assert!(!searchable(path).unwrap());
        assert_eq!(clear_auto_tags(path, vec![]).unwrap().changed, 0);
        if stage == 0 {
            assert!(!file.exists());
        }
        let c = Connection::open(path).unwrap();
        assert!(!has(&c, "face_embeddings").unwrap());
        if stage == 1 {
            c.execute_batch("CREATE TABLE face_persons(person_id INTEGER)")
                .unwrap();
        }
    }
}

#[test]
fn search_matches_use_best_scoped_media_and_all_metadata() {
    let (_tmp, path, _c) = fixture();
    assert!(searchable(&path).unwrap());
    let hit = |key: &str, similarity| FaceHit {
        content_key: key.into(),
        similarity,
        frame_sec: 1.,
        thumb_path: "a.jpg".into(),
    };
    let hits = hydrate(
        &path,
        vec!["F:/".into()],
        vec![hit("a", 0.6), hit("b", 0.99), hit("a", 0.9)],
    )
    .unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].similarity, 0.9);
    assert_eq!(hits[0].item.size, Some(11));
    assert_eq!(hits[0].item.actor, "Alice");
    assert_eq!(hits[0].item.tags.len(), 5);
}
