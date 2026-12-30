use super::*;

#[test]
fn list_quarantine_batches_reads_both_formats_and_deduplicates_v1_log() {
    let tmp = tempfile::tempdir().unwrap();
    let records = tmp.path().join("整理记录");
    let a = records.join("earlier");
    let b = records.join("later");
    fs::create_dir_all(&a).unwrap();
    fs::create_dir_all(&b).unwrap();
    fs::create_dir_all(records.join("scan-only")).unwrap();
    let data="\u{feff}时间,状态,原路径,隔离路径,字节\r\n2026-01-01,准备,\"a,b\",x,42\r\n2026-01-01,已隔离,\"a,b\",x,42\r\n2026-01-01,已回滚,c,z,80\r\n";
    for name in &JOURNALS[..2] {
        fs::write(a.join(name), data).unwrap();
    }
    fs::write(
        a.join("恢复流水.csv"),
        "状态,原路径,隔离路径\n已恢复,\"a,b\",x\n已恢复,\"a,b\",x\n跳过,c,z\n",
    )
    .unwrap();
    fs::write(
        b.join(JOURNALS[2]),
        "时间,状态,原路径,保留路径,隔离位置,说明\n2026-12-01,已隔离并建链接,a,k,y,ok\n",
    )
    .unwrap();
    let result = list_batches(tmp.path()).unwrap();
    assert_eq!(result.len(), 2);
    assert_eq!(result[0].batch_id, "later");
    assert_eq!(result[0].moved_count, 1);
    assert_eq!(result[1].moved_count, 1);
    assert_eq!(result[1].restored_count, 1);
    assert_eq!(result[1].total_bytes, 42);
}

fn config_for(path: &Path) -> AppConfig {
    let python = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../20261220_Czkawka整理助手_v1/20261220_EXE构建_v1/env/Scripts/python.exe");
    AppConfig {
        engine_dir: path.to_str().unwrap().to_owned(),
        python_exe: python.to_str().unwrap().to_owned(),
        roots: vec![],
        db_path: String::new(),
        theme: String::new(),
    }
}

#[test]
fn restore_quarantine_batch_rejects_escape_before_starting_python() {
    let tmp = tempfile::tempdir().unwrap();
    let records = tmp.path().join("整理记录");
    let outside = tmp.path().join("outside");
    fs::create_dir(&records).unwrap();
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join(JOURNALS[0]), "").unwrap();
    let config = config_for(tmp.path());
    for dir in [&outside, &records, &records.join("../outside")] {
        assert!(
            matches!(restore_batch(&Runner::default(),&config,dir),Err(msg) if msg.contains("越界"))
        );
    }
    assert!(!outside.join("恢复流水.csv").exists());
}

#[cfg(windows)]
#[test]
fn restore_quarantine_batch_no_clobber_then_restore_and_repeat() {
    let tests = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let tmp = tempfile::tempdir_in(&tests).unwrap();
    let config = config_for(tmp.path());
    let output = std::process::Command::new(&config.python_exe)
        .args(["-I", "-B"])
        .arg(tests.join("test_dedup.py"))
        .arg("prepare")
        .arg(tmp.path())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let state: HashMap<String, String> = serde_json::from_slice(&output.stdout).unwrap();
    let dir = Path::new(&state["dir"]);
    let src = Path::new(&state["src"]);
    let link = Path::new(&state["link"]);
    let copy = Path::new(&state["box"]);
    let original = fs::read(copy).unwrap();
    let shortcut = fs::read(link).unwrap();
    let batch = list_batches(tmp.path()).unwrap().pop().unwrap();
    assert_eq!(
        (batch.moved_count, batch.restored_count, batch.total_bytes),
        (1, 0, original.len() as u64)
    );

    fs::write(src, b"new").unwrap();
    let runner = Runner::default();
    let rejected = restore_batch(&runner, &config, dir).unwrap();
    assert_eq!(
        (rejected.restored, rejected.skipped, rejected.failed),
        (0, 1, 0),
        "{}",
        rejected.summary
    );
    assert_eq!(fs::read(src).unwrap(), b"new");
    assert_eq!(fs::read(link).unwrap(), shortcut);
    assert_eq!(fs::read(copy).unwrap(), original);
    fs::rename(src, tmp.path().join("saved.txt")).unwrap();

    let restored = restore_batch(&runner, &config, dir).unwrap();
    assert!(
        restored.ok && restored.restored == 1,
        "{}",
        restored.summary
    );
    assert!(!link.exists() && !copy.exists());
    assert_eq!(fs::read(src).unwrap(), original);

    let again = restore_batch(&runner, &config, dir).unwrap();
    assert_eq!((again.restored, again.skipped, again.failed), (0, 1, 0));
    assert_eq!(fs::read(src).unwrap(), original);
    let batch = list_batches(tmp.path()).unwrap().pop().unwrap();
    assert_eq!(
        (batch.moved_count, batch.restored_count, batch.total_bytes),
        (1, 1, original.len() as u64)
    );
}
