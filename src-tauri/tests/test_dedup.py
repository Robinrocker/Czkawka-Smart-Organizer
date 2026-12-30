"""Isolated Windows integration tests shared by the bridge and Rust command tests."""
import base64
import csv
from contextlib import closing
import hashlib
import io
import json
import os
import sqlite3
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

TESTS = Path(__file__).resolve().parent
ROOT = TESTS.parents[1]
V1 = ROOT.parent / "20261220_Czkawka整理助手_v1"
HOST = V1 / (V1.name + ".pyw")
BRIDGE = ROOT / "sidecar_bridge.py"


def fixture(engine):
    # v1's own isolated-harness hooks keep both data and the private quarantine under tests.
    assert engine.is_relative_to(TESTS) and engine != TESTS
    (engine / HOST.name).write_text(f"""
from functools import partial
exec(compile(open({str(HOST)!r}, 'rb').read(), {str(HOST)!r}, 'exec'))
_TEST_ROOT = BASE / '样本'
apply = partial(apply, sandbox=_TEST_ROOT)
if (BASE/'usb').exists():
    drive_bus = lambda d: 'USB'
if (BASE/'fail').exists():
    original_rename = rename_locked
    def rename_locked(f, target):
        if target.suffix == '.txt':
            raise OSError('模拟恢复改名失败')
        original_rename(f, target)
""", encoding="utf-8")
    root = engine / "样本"
    root.mkdir()
    for name in ("保留.txt", "另,一份.txt"):
        (root / name).write_text("测试数据", encoding="utf-8")
    return [str(root)]


def invoke(engine, kind, **kw):
    request = dict(engineDir=str(engine), dbPath=str(engine / "fixture.sqlite"), task=dict(kind=kind, **kw))
    result = subprocess.run([sys.executable, "-I", "-B", BRIDGE], input=json.dumps(request).encode(),
                            capture_output=True, timeout=60)
    events = [json.loads(line) for line in result.stdout.splitlines()]
    assert len(events) >= 2 and all(e["type"] == "progress" for e in events[:-1]), result.stderr
    assert events[-1]["type"] == "done"
    return events[-1]


def scan(engine, roots):
    result = invoke(engine, "dedup_scan", roots=roots, fileType="仅文档/压缩包")
    assert result["ok"] and len(result["groups"]) == 1, result
    group = result["groups"][0]
    assert not group["selected"] and group["files"][group["keepIndex"]]["isKeep"]
    group["selected"] = True
    return dict(groups=[group], roots=roots, outDir=result["outDir"])


def prepare(engine):
    task = scan(engine, fixture(engine))
    result = invoke(engine, "dedup_execute", **task)
    assert result["ok"] and result["moved"] == 1, result
    with (Path(task["outDir"]) / "整理流水.csv").open(encoding="utf-8-sig", newline="") as f:
        row, = [r for r in csv.DictReader(f) if r["状态"] == "已隔离"]
    assert Path(row["隔离路径"]).is_relative_to(engine)
    assert Path(row["快捷方式"]).is_file() and not Path(row["原路径"]).exists()
    return dict(dir=task["outDir"], src=row["原路径"], keep=row["保留路径"],
                link=row["快捷方式"], box=row["隔离路径"])


class Dedup(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=TESTS)
        self.addCleanup(tmp.cleanup)
        self.engine = Path(tmp.name)

    def test_index_round_trip_preserves_distinct_keys_and_live_metadata(self):
        e = self.engine
        task = scan(e, fixture(e))
        group, = task["groups"]
        keep = group["files"][group["keepIndex"]]["path"]
        original = group["files"][1-group["keepIndex"]]["path"]
        with closing(sqlite3.connect(e / "fixture.sqlite")) as c:
            c.executescript((ROOT / "src-tauri/src/schema.sql").read_text(encoding="utf-8"))
            c.execute("CREATE TABLE content_files(path_key TEXT PRIMARY KEY,path TEXT,size INTEGER,"
                      "mtime_ns INTEGER,content_key TEXT,updated_at TEXT)")
            c.executemany("INSERT INTO content_files VALUES(?,?,1,1,?,'')",
                          [(p.casefold(), p, k) for p, k in [(original, "copy"), (keep, "kept")]])
            c.execute("INSERT INTO media_meta(content_key,full_path,actor) VALUES('copy',?,'演员')", (original,))
            c.execute("INSERT INTO media_tags(content_key,tag,source) VALUES('copy','标签','manual')")
            c.commit()
            result = invoke(e, "dedup_execute", **task)
            self.assertEqual(result["moved"], 1, result)
            self.assertNotIn("警告", result["summary"])
            self.assertEqual(c.execute("SELECT path FROM content_files").fetchall(), [(keep,)])
            self.assertEqual(c.execute("SELECT full_path FROM media_meta").fetchone(), (keep,))
            self.assertEqual(c.execute("SELECT full_path,actor,tags_text FROM media_fts").fetchone(),
                             (keep, "演员", "标签"))
            result = invoke(e, "dedup_restore", dirPath=result["outDir"])
            self.assertEqual(result["restored"], 1, result)
            self.assertNotIn("警告", result["summary"])
            self.assertEqual(c.execute("SELECT path_key,path,size,mtime_ns FROM content_files "
                                       "WHERE content_key='copy'").fetchone(),
                             (original.casefold(), original, Path(original).stat().st_size,
                              Path(original).stat().st_mtime_ns))
            self.assertEqual(set(c.execute("SELECT full_path FROM media_fts").fetchone()[0].splitlines()),
                             {original, keep})

    def test_restore_older_batch_into_new_empty_index(self):
        e = self.engine
        state = prepare(e)
        with closing(sqlite3.connect(e / "fixture.sqlite")) as c:
            c.execute("CREATE TABLE content_files(path_key TEXT PRIMARY KEY, path TEXT, size INTEGER,"
                      "mtime_ns INTEGER, content_key TEXT, updated_at TEXT)")
            result = invoke(e, "dedup_restore", dirPath=state["dir"])
            self.assertEqual(result["restored"], 1, result)
            self.assertNotIn("警告", result["summary"])
            data = Path(state["src"]).read_bytes()
            self.assertEqual(c.execute("SELECT path,content_key FROM content_files").fetchone(),
                             (state["src"], f"v2:.txt:f:{len(data)}:{hashlib.sha256(data).hexdigest()}"))

    def test_real_round_trip_and_link_rollback(self):
        e = self.engine
        state = prepare(e)
        self.assertFalse((e / "fixture.sqlite").exists())
        link = Path(state["link"])
        original = link.read_bytes()
        marker = e / "fail"
        marker.touch()
        result = invoke(e, "dedup_restore", dirPath=state["dir"])
        self.assertEqual(result["failed"], 1, result)
        self.assertEqual(link.read_bytes(), original)
        marker.rename(e / "done")
        result = invoke(e, "dedup_restore", dirPath=state["dir"])
        self.assertEqual(result["restored"], 1, result)
        self.assertFalse(link.exists() or Path(state["box"]).exists())
        self.assertEqual(Path(state["src"]).read_bytes(), Path(state["keep"]).read_bytes())
        self.assertEqual(invoke(e, "dedup_restore", dirPath=state["dir"])["skipped"], 1)

    def test_compare(self):
        from PIL import Image
        e = self.engine
        fixture(e)
        a, b = e / "A.png", e / "B.png"
        im = Image.new("RGB", (1000, 800), "white")
        im.save(a)
        im.paste("black", (700, 200, 780, 280))
        im.save(b)
        result = invoke(e, "dedup_compare", pathA=str(a), pathB=str(b))
        self.assertTrue(result["ok"], result.get("error"))
        self.assertEqual(result["verdict"], "local_diff")
        self.assertGreater(result["maxBlockDiff"], result["globalDiff"])
        for key in ("previewA", "previewB"):
            fmt, data = result[key].split(",")
            self.assertEqual(fmt, "data:image/jpeg;base64")
            with Image.open(io.BytesIO(base64.b64decode(data))) as preview:
                self.assertLessEqual(preview.width, 768)
        box = result["box"]
        self.assertTrue(.65 < box["x"] < .8 and .2 < box["y"] < .4)
        self.assertTrue(0 < box["w"] <= 1-box["x"] and 0 < box["h"] <= 1-box["y"])

    def test_usb_and_selection(self):
        e = self.engine
        (e / "usb").touch()
        task = scan(e, fixture(e))
        group = task["groups"][0]
        group["selected"] = False
        self.assertEqual(invoke(e, "dedup_execute", **task)["moved"], 0)
        group["selected"] = True
        for f in group["files"]:
            f["bus"] = "NVMe"
        result = invoke(e, "dedup_execute", **task, allowUsb=False)
        self.assertEqual((result["moved"], result["skipped"]), (0, 1))
        self.assertTrue(all(Path(f["path"]).exists() for f in group["files"]))

    def test_ai_rules_and_changed_file(self):
        e = self.engine
        task = scan(e, fixture(e))
        ai = invoke(e, "dedup_ai_analyze", groups=task["groups"], mode="传统规则", includeVisual=False)
        self.assertEqual(ai["groups"][0]["aiStatus"], "规则")
        path = Path(task["groups"][0]["files"][0]["path"])
        path.write_text("变化", encoding="utf-8")
        task.pop("outDir")
        result = invoke(e, "dedup_execute", **task)
        self.assertEqual(result["skipped"], 1, result)
        self.assertTrue(path.is_file())

    def test_replaced_link_refused(self):
        e = self.engine
        state = prepare(e)
        link = Path(state["link"])
        link.write_bytes(b"new content")
        result = invoke(e, "dedup_restore", dirPath=state["dir"])
        self.assertEqual(result["skipped"], 1, result)
        self.assertEqual(link.read_bytes(), b"new content")
        self.assertTrue(Path(state["box"]).is_file())

    def test_equal_size_and_mtime_do_not_bypass_locked_sha256(self):
        e = self.engine
        task = scan(e, fixture(e))
        group = task["groups"][0]
        path = Path(group["files"][1 - group["keepIndex"]]["path"])
        stamp = path.stat()
        changed = b"x" * stamp.st_size
        path.write_bytes(changed)
        os.utime(path, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        result = invoke(e, "dedup_execute", **task)
        self.assertEqual((result["moved"], result["failed"]), (0, 1), result)
        self.assertIn("内容变化", (Path(task["outDir"]) / "整理流水.csv").read_text(encoding="utf-8-sig"))
        self.assertEqual(path.read_bytes(), changed)
        self.assertFalse(Path(str(path) + ".lnk").exists())

    def test_semantic_history_without_link_and_hash_mismatch(self):
        e = self.engine
        state = prepare(e)
        out, box = Path(state["dir"]), Path(state["box"])
        for name in ("执行流水.csv", "整理流水.csv"):
            (out / name).rename(e / name)
        Path(state["link"]).rename(e / "saved.lnk")
        original = box.read_bytes()
        digest = hashlib.sha256(original).hexdigest()
        with (out / "语义隔离流水.csv").open("x", encoding="utf-8-sig", newline="") as stream:
            writer = csv.writer(stream)
            writer.writerow(["时间", "状态", "原路径", "保留路径", "隔离位置", "说明"])
            for status in ("准备", "已隔离并建链接"):
                writer.writerow(["2026-12-26", status, state["src"], state["keep"], str(box),
                                 f"副本 SHA256={digest} 保留 SHA256={digest} 字节一致"])
        box.write_bytes(b"modified")
        self.assertEqual(invoke(e, "dedup_restore", dirPath=str(out))["skipped"], 1)
        self.assertFalse(Path(state["src"]).exists())
        box.write_bytes(original)
        result = invoke(e, "dedup_restore", dirPath=str(out))
        self.assertEqual(result["restored"], 1, result)
        self.assertEqual(Path(state["src"]).read_bytes(), original)

    def test_separate_batches_from_one_scan(self):
        e = self.engine
        roots = fixture(e)
        for name in ("more1.txt", "more2.txt"):
            (Path(roots[0]) / name).write_bytes(b"another pair")
        result = invoke(e, "dedup_scan", roots=roots)
        self.assertEqual(len(result["groups"]), 2)
        batches = []
        for group in result["groups"]:
            group["selected"] = True
            done = invoke(e, "dedup_execute", groups=[group], roots=roots, outDir=result["outDir"])
            self.assertEqual(done["moved"], 1, done)
            batches.append(done["outDir"])
        self.assertNotEqual(*batches)
        for batch in batches:
            self.assertEqual(invoke(e, "dedup_restore", dirPath=batch)["restored"], 1)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "prepare":
        print(json.dumps(prepare(Path(sys.argv[2]))))
    else:
        unittest.main()
