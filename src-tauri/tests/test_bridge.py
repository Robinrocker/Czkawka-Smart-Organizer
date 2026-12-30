"""Run with python -B -m unittest discover -s src-tauri/tests."""
import ast
import base64
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
BRIDGE = ROOT / "sidecar_bridge.py"
V1 = ROOT.parent / "20261220_Czkawka整理助手_v1"


class Bridge(unittest.TestCase):
    def invoke(self, request):
        result = subprocess.run([sys.executable, "-B", "-I", BRIDGE],
                                input=json.dumps(request).encode(), capture_output=True, timeout=30)
        events = [json.loads(row) for row in result.stdout.splitlines()]
        self.assertEqual(events[-1]["type"], "done")
        self.assertTrue(all(e["type"] == "progress" for e in events[:-1]))
        return result.returncode, events

    def test_compile_and_bad_input(self):
        compile(BRIDGE.read_bytes(), str(BRIDGE), "exec")
        code, events = self.invoke({"task": {"kind": "invalid"}})
        self.assertEqual(code, 1)
        self.assertFalse(events[-1]["ok"])

    def test_avscan_stdin_no_host_index_or_temp_files(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            module = engine / "media_tag_engine.py"
            module.write_text("""
import sys
def avscan_search_image(image, *, limit, fetch_thumbs):
    assert len(sys.argv) == 1 and image == b'frame' * 20000
    assert limit == 8 and fetch_thumbs is True
    return [dict(video_code='TEST-12', similarity=0.95, timestamp='00:21',
                 thumb_url='https://example.invalid/a.jpg', thumb_data_url='data:image/jpeg;base64,YQ==')]
""", encoding="utf-8")
            task = dict(kind="avscan_search_frame",
                        dataUrl="data:image/jpeg;base64," + base64.b64encode(b"frame" * 20000).decode())
            with patch.dict(os.environ, {"TEMP": tmp, "TMP": tmp, "TMPDIR": tmp}):
                code, events = self.invoke(dict(engineDir=tmp, task=task))
                self.assertEqual(code, 0, events)
                self.assertEqual(events, [dict(type="done", ok=True, error=None, results=[
                    dict(videoCode="TEST-12", similarity=0.95, timestamp="00:21",
                         thumbUrl="https://example.invalid/a.jpg", thumbDataUrl="data:image/jpeg;base64,YQ==")])])
                self.assertEqual(list(engine.iterdir()), [module])
                module.write_text("# legacy engine", encoding="utf-8")
                code, events = self.invoke(dict(engineDir=tmp, task=task))
                self.assertEqual(code, 1)
                self.assertFalse(events[-1]["ok"])
                self.assertEqual(events[-1]["error"], "当前引擎版本不支持 AVScan 帧搜番，请升级引擎")
                self.assertEqual(events[-1]["results"], [])
                self.assertEqual(list(engine.iterdir()), [module])

    @unittest.skipUnless(Path(sys.executable).is_relative_to(V1) and (V1 / "media_tag_engine.py").is_file(),
                         "requires the sibling media engine")
    def test_real_avscan_protocol_with_in_memory_http(self):
        module = V1 / "media_tag_engine.py"
        if "def avscan_search_image(" not in module.read_text(encoding="utf-8"):
            self.skipTest("legacy engine without AVScan")
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            (Path(tmp) / "media_tag_engine.py").write_text(f"""
import importlib.util, io, json, sys
sys.path.insert(0, {str(V1)!r})
spec = importlib.util.spec_from_file_location('actual_media', {str(module)!r})
actual = importlib.util.module_from_spec(spec)
spec.loader.exec_module(actual)
def offline(request, timeout):
    if request.get_method() == 'POST':
        assert b'fixture' in request.data
        frame = dict(image_name='frame-0-01-23.jpg', thumb='/test.jpg')
        row = dict(video_code='test-12', best_similarity=95.25, frames=[frame])
        return io.BytesIO(json.dumps(dict(results=[row])).encode())
    assert request.full_url.endswith('/test.jpg')
    return io.BytesIO(b'thumb')
def avscan_search_image(*args, **kwargs):
    return actual.avscan_search_image(*args, **kwargs, open_fn=offline)
""", encoding="utf-8")
            url = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xfffixture").decode()
            code, events = self.invoke(dict(engineDir=tmp, task=dict(kind="avscan_search_frame", dataUrl=url)))
            self.assertEqual(code, 0, events)
            self.assertEqual(events[-1]["results"], [dict(videoCode="TEST-12", similarity=95.25,
                timestamp="00:01:23", thumbUrl="https://avscan.cc/test.jpg",
                thumbDataUrl="data:image/jpeg;base64,dGh1bWI=")])

    def test_avscan_rejects_invalid_frame_before_import(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            valid = "data:image/png;base64,YQ=="
            for url, limit in [(None, 8), ("data:text/plain;base64,YQ==", 8),
                               ("data:image/png;base64,!", 8), (valid, True), (valid, 0), (valid, 21),
                               ("data:image/png;base64," + "AAAA" * (8 * 1024 * 1024 // 3 + 1), 8)]:
                task = dict(kind="avscan_search_frame", dataUrl=url, limit=limit)
                code, events = self.invoke(dict(engineDir=tmp, task=task))
                self.assertEqual(code, 1)
                self.assertFalse(events[-1]["ok"])
                self.assertEqual(events[-1]["results"], [])
                self.assertNotIn("media_tag_engine", events[-1]["error"])

    def test_identify_avscan_flags_without_keys_and_legacy_engine(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "test.sqlite"
            db.touch()
            (engine / (V1.name + ".pyw")).touch()
            module = engine / "media_tag_engine.py"
            module.write_text("""
def identify_unknown_media(host, db, paths, *, allow_web, use_avscan, web_api_keys):
    assert web_api_keys == {}
    return dict(summary=f'{allow_web}/{use_avscan}', items=[dict(ocr_code='TEST-12')])
""", encoding="utf-8")
            def identify(kind="media_identify", **opts):
                task = dict(kind=kind, paths=["test.mp4"], **opts)
                return self.invoke(dict(engineDir=tmp, dbPath=str(db), task=task))

            for opts, expected in [
                (dict(allowWeb=True), "True/True"),
                (dict(allowWeb=True, useAvscan=True), "True/True"),
                (dict(kind="identify_media", allowWeb=True, useAvscan=False), "True/False"),
                (dict(allowWeb=False, useAvscan=True), "False/False"),
                ({}, "False/False"),
            ]:
                code, events = identify(**opts)
                self.assertEqual(code, 0, events)
                self.assertEqual(events[-1]["summary"], expected)
                self.assertEqual(events[-1]["identifyItems"], [{"ocrCode": "TEST-12"}])
            self.assertEqual(identify(allowWeb=True, useAvscan="false")[0], 1)
            module.write_text("""
def identify_unknown_media(host, db, paths, *, allow_web, **kwargs):
    assert allow_web and 'use_avscan' not in kwargs
    return []
""", encoding="utf-8")
            code, events = identify(allowWeb=True, useAvscan=True)
            self.assertEqual(code, 0, events)
            self.assertEqual(events[-1]["identifyItems"], [])

    def subtitle_fixture(self):
        directory = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(directory.cleanup)
        engine = Path(directory.name)
        db = engine / "test.sqlite"
        db.touch()
        (engine / (V1.name + ".pyw")).write_text("""
from contextlib import contextmanager
from pathlib import Path

@contextmanager
def local_ai_session(*, cancel_event):
    trace = Path(__file__).with_name("trace")
    assert not trace.exists()
    trace.write_text("started")
    if trace.with_name("fail").exists():
        raise RuntimeError("fixture-private-startup-error")
    try:
        yield "local", "fixture-session"
    finally:
        trace.write_text("released")
""", encoding="utf-8")

        def generate(paths=None, scope="selected", **options):
            task = dict(kind="subtitle_generate", scope=scope,
                        paths=["movie.MKV", "poster.png"] if paths is None else paths, **options)
            return self.invoke(dict(engineDir=str(engine), dbPath=str(db),
                                    cancelPath=str(engine / "cancel"), task=task))

        return engine, engine / "media_tag_engine.py", generate

    def test_subtitle_defaults_progress_redaction_and_path_limit(self):
        engine, module, generate = self.subtitle_fixture()
        records = engine / "整理记录"
        records.mkdir()
        (records / "搜索API配置.json").write_text(json.dumps({"serper": "fixture-web"}), encoding="utf-8")
        module.write_text("""
from pathlib import Path
def generate_subtitles(host, db_path, file_paths, *, allow_web, web_api_keys, local_whisper,
                       translate_zh, chat_session, overwrite, progress_cb, cancel_event):
    assert allow_web and local_whisper and translate_zh and not overwrite
    assert file_paths == ["movie.MKV"] and not cancel_event.is_set()
    assert web_api_keys == {"serper": "fixture-web"}
    assert not db_path.with_name("trace").exists()
    with chat_session() as live:
        progress_cb(1, 1, live[1], web_api_keys["serper"])
    with chat_session() as second:
        assert live == second == ("local", "fixture-session")
    return dict(total=1, web_found=1, generated=0, skipped=0, failed=0,
                subtitle_paths=[Path(f"{i}.srt") for i in range(60)],
                summary="found fixture-web fixture-session")
""", encoding="utf-8")
        code, events = generate()
        self.assertEqual(code, 0, events)
        done = events[-1]
        self.assertTrue(done["ok"])
        self.assertEqual([done[k] for k in ("total", "webFound", "generated", "skipped", "failed")],
                         [1, 1, 0, 0, 0])
        self.assertEqual(done["subtitlePaths"], [f"{i}.srt" for i in range(50)])
        self.assertEqual(done["summary"], "found [redacted] [redacted]")
        self.assertEqual(events[-2]["message"], "1 1 [redacted] [redacted]")
        self.assertEqual((engine / "trace").read_text(), "released")
        module.write_text("""
def generate_subtitles(host, db, paths, *, web_api_keys, **kwargs):
    raise RuntimeError("search error " + web_api_keys["serper"])
""", encoding="utf-8")
        code, events = generate()
        self.assertEqual(code, 1, events)
        self.assertEqual(events[-1]["error"], "search error [redacted]")
        self.assertEqual(events[-1]["subtitlePaths"], [])

    def test_subtitle_offline_skipping_and_translation_fallback(self):
        engine, module, generate = self.subtitle_fixture()
        module.write_text("""
def generate_subtitles(host, db, paths, *, allow_web, local_whisper, translate_zh, overwrite,
                       report, **kwargs):
    assert not allow_web and local_whisper and "web_api_keys" not in kwargs
    assert paths == ["movie.MKV"]
    if not translate_zh:
        assert "chat_session" not in kwargs
    if not overwrite:
        report("already present")
        return dict(skipped=1)
    with kwargs["chat_session"]() as session:
        assert session is None
    return dict(generated=1, subtitlePaths=["movie.srt"])
""", encoding="utf-8")
        for scope, translate in [("roots", True), ("matched", False)]:
            code, events = generate(scope=scope, allowWeb=False, translateZh=translate)
            self.assertEqual(code, 0, events)
            self.assertEqual(events[-1]["skipped"], 1)
            self.assertEqual(events[-2]["message"], "already present")
            self.assertFalse((engine / "trace").exists())
        (engine / "fail").touch()
        code, events = generate(allowWeb=False, overwrite=True)
        self.assertEqual(code, 0, events)
        self.assertNotIn("fixture-private-startup-error", str(events))
        self.assertIn("保留原语言字幕", events[-2]["message"])
        self.assertEqual(events[-1]["generated"], 1)
        self.assertEqual(events[-1]["subtitlePaths"], ["movie.srt"])

    def test_subtitle_cancellation_preserves_partial_results_and_closes_session(self):
        engine, module, generate = self.subtitle_fixture()
        module.write_text("""
def generate_subtitles(host, db, paths, *, chat_session_factory, cancel_event, **kwargs):
    with chat_session_factory() as live:
        assert live
        db.with_name("cancel").touch()
        assert cancel_event.wait(3)
    return dict(generated=1, subtitle_paths=["a.zh.srt"])
""", encoding="utf-8")
        code, events = generate(paths=["a.mp4", "b.mp4"])
        self.assertEqual(code, 0, events)
        done = events[-1]
        self.assertTrue(done["cancelled"] and not done["ok"])
        self.assertEqual((done["total"], done["generated"], done["subtitlePaths"]), (2, 1, ["a.zh.srt"]))
        self.assertEqual((engine / "trace").read_text(), "released")
        code, events = generate()
        self.assertEqual(code, 0, events)
        self.assertTrue(events[-1]["cancelled"])
        self.assertEqual(events[-1]["subtitlePaths"], [])

    def test_subtitle_rejects_invalid_flags_and_legacy_engine(self):
        engine, module, generate = self.subtitle_fixture()
        module.touch()
        for opts, message in [
            ({}, "当前引擎版本不支持字幕搜索与生成，请升级引擎"),
            (dict(paths=["x.jpg"]), "没有视频"),
            (dict(allowWeb=False, localWhisper=False), "Whisper"),
            (dict(translateZh=1), "布尔值"),
            (dict(overwrite="false"), "布尔值"),
        ]:
            code, events = generate(**opts)
            self.assertEqual(code, 1, events)
            self.assertIn(message, events[-1]["error"])
        module.write_text("""
def generate_subtitles(host, db, paths, *, local_whisper):
    assert not local_whisper
    return dict(web_found=1)
""", encoding="utf-8")
        self.assertEqual(generate(localWhisper=False)[1][-1]["webFound"], 1)
        self.assertIn("升级引擎", generate(allowWeb=False)[1][-1]["error"])
        self.assertFalse((engine / "trace").exists())

    def test_reject_unrelated_database(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            db = Path(tmp) / "unrelated.sqlite"
            conn = sqlite3.connect(db)
            conn.execute("CREATE TABLE example(id INTEGER PRIMARY KEY)")
            conn.close()
            before = db.read_bytes()
            code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db), task=dict(kind="auto_tag")))
            self.assertEqual(code, 1)
            self.assertIn("语义索引", events[-1]["summary"])
            self.assertEqual(before, db.read_bytes())

    def test_dispatch(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "模拟.sqlite"
            db.touch()
            (engine / (V1.name + ".pyw")).write_text("print('host output')", encoding="utf-8")
            (engine / "media_tag_engine.py").write_text("""
def auto_tag_from_embeddings(host, db, *, roots, min_score, report):
    assert roots == ['示例'] and min_score == 0
    report('进度')
    return {'summary':'ok'}
def vlm_tag_files(host, db, paths, *, report):
    assert paths == ['图片.jpg']
    return {'summary':'ok'}
def enrich_plot_metadata(host, db, paths, *, allow_web, report, min_plot_chars):
    assert min_plot_chars == 0
    assert not allow_web and paths == ['图片.jpg']
    return {'summary':'ok'}
""", encoding="utf-8")
            for kind in ("auto_tag", "vlm_tag", "enrich_plot"):
                task = dict(kind=kind, minScore=0, roots=["示例"],
                            paths=None if kind == "auto_tag" else ["图片.jpg"])
                code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db), task=task))
                self.assertEqual(code, 0, events)
                self.assertEqual(events[-1]["summary"], "ok")
                self.assertTrue(events[-1]["ok"])
                self.assertGreaterEqual(len(events), 2)

    def video_task_fixture(self, kind="backfill_release_years"):
        temp = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(temp.cleanup)
        engine = Path(temp.name)
        db = engine / "mock.sqlite"
        db.touch()
        (engine / (V1.name + ".pyw")).touch()

        def dispatch(scope="selected", paths=None, **options):
            task = dict(kind=kind, scope=scope,
                        paths=["film.MKV", "cover.jpg", "other.mp4"] if paths is None else paths,
                        **options)
            return self.invoke(dict(engineDir=str(engine), dbPath=str(db),
                                    cancelPath=str(engine / "cancel"), task=task))

        return engine, engine / "media_tag_engine.py", dispatch

    def test_video_attributes_offline_progress_and_counts(self):
        _, module, scan = self.video_task_fixture("scan_video_attributes")
        module.write_text("""
def scan_video_attributes(host, db, paths, *, check_embedded, check_hardsub, overwrite,
                          progress_cb, cancel_event):
    assert paths == ["film.MKV", "other.mp4"] and not cancel_event.is_set()
    assert check_embedded != check_hardsub and check_hardsub == overwrite
    progress_cb(1, 2, "内封" if check_embedded else "硬字幕")
    return dict(updated=2, has_subtitle=1, no_subtitle=1, censored=1, uncensored=0,
                unknown_mosaic=1, skipped=0, failed=0, summary="扫描完成", internal="private")
""", encoding="utf-8")
        for scope in ("selected", "matched", "roots"):
            code, events = scan(scope, allowWeb=True)
            self.assertEqual(code, 0, events)
            self.assertEqual(events[-2]["message"], "1/2 内封")
            self.assertEqual(events[-1], dict(type="done", ok=True, error="", cancelled=False,
                total=2, updated=2, hasSubtitle=1, noSubtitle=1, censored=1, uncensored=0,
                unknownMosaic=1, skipped=0, failed=0, summary="扫描完成"))
        code, events = scan(checkEmbedded=False, checkHardsub=True, overwrite=True)
        self.assertEqual(code, 0, events)
        self.assertEqual(events[-2]["message"], "1/2 硬字幕")
        self.assertIn("没有视频", scan(paths=["cover.png"])[1][-1]["error"])
        for key in ("checkEmbedded", "checkHardsub", "overwrite"):
            self.assertIn("布尔值", scan(**{key: "false"})[1][-1]["error"])

    def test_video_attributes_legacy_engine_and_cancellation(self):
        _, module, scan = self.video_task_fixture("scan_video_attributes")
        module.touch()
        code, events = scan()
        self.assertEqual(code, 1)
        self.assertEqual(events[-1]["error"], "当前引擎版本不支持字幕与有码/无码状态扫描，请升级引擎")
        self.assertEqual(events[-1]["unknownMosaic"], 0)
        module.write_text("""
def scan_video_attributes(host, db, paths, *, cancel_event, progress_cb, **kwargs):
    assert not cancel_event.is_set()
    progress_cb(1, 2, "已更新")
    (db.parent / "cancel").touch()
    assert cancel_event.wait(3)
    return dict(updated=1, has_subtitle=1, uncensored=1)
""", encoding="utf-8")
        for updated in (1, 0):
            code, events = scan()
            self.assertEqual(code, 0, events)
            done = events[-1]
            self.assertTrue(done["cancelled"])
            self.assertFalse(done["ok"])
            self.assertEqual(done["summary"], "已取消")
            self.assertEqual((done["total"], done["updated"], done["hasSubtitle"], done["uncensored"]),
                             (2, updated, updated, updated))

    def test_release_year_offline_scopes_counts_and_legacy_engine(self):
        engine, module, backfill = self.video_task_fixture()
        module.touch()
        code, events = backfill()
        self.assertEqual(code, 1)
        self.assertEqual(events[-1]["error"], "当前引擎版本不支持批量补全发行年份，请升级引擎")
        self.assertEqual(events[-1]["updated"], 0)
        (engine / "整理记录").mkdir()
        (engine / "整理记录" / "搜索API配置.json").write_text('{"serper":"fixture-key"}', encoding="utf-8")
        module.write_text("""
def backfill_release_years(host, db, paths, *, allow_web, progress_cb, cancel_event):
    assert paths == ["film.MKV", "other.mp4"] and not allow_web and not cancel_event.is_set()
    progress_cb(1, 2, "NFO")
    return dict(total=2, updated=2, nfo_filled=1, cache_filled=1, web_filled=0,
                skipped=0, failed=0, summary="补全完成", internal="private")
""", encoding="utf-8")
        for scope in ("selected", "matched", "roots"):
            with self.subTest(scope=scope):
                code, events = backfill(scope, **({} if scope == "selected" else {"allowWeb": False}))
                self.assertEqual(code, 0, events)
                self.assertEqual(events[-2]["message"], "1/2 NFO")
                self.assertEqual(events[-1], dict(type="done", ok=True, error="", cancelled=False,
                    total=2, updated=2, nfoFilled=1, cacheFilled=1, webFilled=0,
                    skipped=0, failed=0, summary="补全完成"))
                self.assertIn("没有视频", backfill(scope, paths=["cover.png"])[1][-1]["error"])
        self.assertIn("布尔值", backfill(allowWeb="false")[1][-1]["error"])

    def test_release_year_web_fallback_and_redaction(self):
        engine, module, backfill = self.video_task_fixture()
        module.write_text("""
from urllib.parse import quote
def backfill_release_years(host, db, paths, *, allow_web, web_api_keys, progress_cb, cancel_event):
    if not web_api_keys:
        assert not allow_web
        return dict(updated=1, nfo_filled=1, skipped=1, summary="仅本地")
    assert allow_web and web_api_keys == {"serper": "test+fixture;second-fixture"}
    first, second = web_api_keys["serper"].split(";")
    progress_cb(1, 2, first)
    if (db.parent / "fail").exists():
        raise RuntimeError("搜索失败 " + quote(first) + second)
    return dict(updated=1, web_filled=1, failed=1, summary="搜索 " + second)
""", encoding="utf-8")
        code, events = backfill(allowWeb=True)
        self.assertEqual(code, 0, events)
        self.assertIn("未配置搜索", events[-2]["message"])
        self.assertEqual(events[-1]["nfoFilled"], 1)
        self.assertEqual(events[-1]["skipped"], 1)
        (engine / "整理记录").mkdir()
        (engine / "整理记录" / "搜索API配置.json").write_text(
            '{"serper":"test+fixture;second-fixture"}', encoding="utf-8")
        code, events = backfill(allowWeb=True)
        self.assertEqual(code, 0, events)
        self.assertNotIn("fixture", str(events))
        self.assertIn("[redacted]", events[-2]["message"])
        self.assertEqual(events[-1]["summary"], "搜索 [redacted]")
        self.assertEqual((events[-1]["webFilled"], events[-1]["failed"]), (1, 1))
        (engine / "fail").touch()
        code, events = backfill(allowWeb=True)
        self.assertEqual(code, 1)
        self.assertNotIn("fixture", str(events))
        self.assertIn("搜索失败", events[-1]["error"])

    def test_release_year_cancellation_preserves_partial_counts(self):
        engine, module, backfill = self.video_task_fixture()
        module.write_text("""
def backfill_release_years(host, db, paths, *, allow_web, progress_cb, cancel_event):
    progress_cb(1, 2, "已更新")
    (db.parent / "cancel").touch()
    assert cancel_event.wait(3)
    return dict(updated=1, cache_filled=1, summary="已取消，保留已更新的年份")
""", encoding="utf-8")
        for updated in (1, 0):
            code, events = backfill()
            done = events[-1]
            self.assertEqual(code, 0, events)
            self.assertTrue(done["cancelled"])
            self.assertFalse(done["ok"])
            self.assertIn("已取消", done["summary"])
            self.assertEqual((done["total"], done["updated"], done["cacheFilled"]), (2, updated, updated))

    def test_normalize_tags_all_roots_counts_and_cancellation(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "mock.sqlite"
            db.touch()
            (engine / (V1.name + ".pyw")).touch()
            (engine / "media_tag_engine.py").write_text("""
def normalize_existing_tags(db, *, roots, report, cancel_event):
    assert db.name == 'mock.sqlite' and not cancel_event.is_set()
    report('全库' if roots is None else '范围=' + '|'.join(roots))
    if (db.parent / 'request_cancel').exists():
        (db.parent / 'cancel').touch()
        assert cancel_event.wait(3)
    count_key = 'filesUpdated' if roots else 'files_updated'
    return {'scanned': 12, 'renamed': 5, 'removed': 2, count_key: 4, 'summary': '已清洗'}
""", encoding="utf-8")
            request = dict(engineDir=tmp, dbPath=str(db), task=dict(kind="normalize_tags"))
            roots = ["D:/媒体", "E:/影片/电影"]
            for options, message in [({}, "全库"), (dict(scope="roots", roots=[]), "全库"),
                                     (dict(scope="roots", roots=roots), "范围=" + "|".join(roots))]:
                with self.subTest(options=options):
                    request["task"] = dict(kind="normalize_tags", **options)
                    code, events = self.invoke(request)
                    self.assertEqual(code, 0, events)
                    self.assertEqual(events[-2]["message"], message)
                    done = events[-1]
                    self.assertTrue(done["ok"], events)
                    self.assertEqual(done["summary"], "已清洗")
                    self.assertEqual((done["scanned"], done["renamed"], done["removed"],
                                      done["filesUpdated"]), (12, 5, 2, 4))
                    self.assertNotIn("files_updated", done)
            request["cancelPath"] = str(engine / "cancel")
            (engine / "request_cancel").touch()
            done = self.invoke(request)[1][-1]
            self.assertTrue(done["cancelled"])
            self.assertFalse(done["ok"])
            self.assertIn("已取消", done["summary"])
            self.assertEqual(done["filesUpdated"], 4)
            code, events = self.invoke(request)
            self.assertEqual(code, 0, events)
            self.assertTrue(events[-1]["cancelled"])
            self.assertFalse(any(e.get("message", "").startswith("范围=") for e in events))

    def test_normalize_tags_rejects_unsupported_scopes_and_legacy_engine(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "mock.sqlite"
            db.touch()
            (engine / (V1.name + ".pyw")).touch()
            (engine / "media_tag_engine.py").touch()
            for options, error in [({}, "升级 media_tag_engine.py"), (dict(roots=[" "]), "roots"),
                                   (dict(paths=["old"]), "目录范围或全库"),
                                   (dict(scope="selected", paths=["old"]), "目录范围或全库"),
                                   (dict(scope="matched"), "目录范围或全库")]:
                with self.subTest(options=options):
                    task = dict(kind="normalize_tags", **options)
                    code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db), task=task))
                    self.assertEqual(code, 1, events)
                    self.assertFalse(events[-1]["ok"])
                    self.assertIn(error, events[-1]["error"])

    def test_manual_faces_protocol_defaults_cancellation_and_legacy_engine(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            (engine / (V1.name + ".pyw")).touch()
            db, marker = engine / "mock.sqlite", engine / "cancel"
            module = engine / "face_engine.py"
            module.touch()

            def call(kind, **options):
                return self.invoke(dict(engineDir=tmp, dbPath=str(db), cancelPath=str(marker),
                                        task=dict(kind=kind, path="视频.mp4", **options)))[1][-1]

            extract, commit = "extract_face_candidates", "commit_manual_faces"
            self.assertIn("升级 face_engine.py", call(extract)["error"])
            self.assertFalse(db.exists())
            db.touch()
            self.assertIn("升级 face_engine.py", call(commit, personId=5)["error"])
            module.write_text("""
from pathlib import Path
candidate = dict(id='a', frame_sec=1.25, bbox=[0,1,2,3], det_score=.95, quality=.65,
                 gender=None, data_url='data:image/jpeg;base64,YQ==', vec_b64='Yg==')
def extract_face_candidates(host, path, *, max_frames, timestamps, report, cancel_event):
    assert path == '视频.mp4' and not cancel_event.is_set()
    assert (max_frames, timestamps) in [(12,None), (18,[1.25,2.5])]
    if timestamps:
        Path(__file__).with_name('cancel').touch()
        assert cancel_event.wait(3)
    return dict(path=path, duration=4.5, candidates=[candidate])
def commit_manual_faces(host, db, pid, path, candidates, *, set_cover):
    assert db.name == 'mock.sqlite' and path == '视频.mp4' and pid == 5
    assert candidates == [candidate]
    return dict(added=1, person_id=pid, cover_face_id=8 if set_cover else None, face_ids=[8])
""", encoding="utf-8")
            before = db.read_bytes()
            self.assertFalse(call(extract, timestamps=[-1])["ok"])
            self.assertFalse(call(extract, maxFrames=0)["ok"])
            preview = call(extract)
            self.assertTrue(preview["ok"], preview)
            self.assertEqual(preview["duration"], 4.5)
            self.assertEqual(db.read_bytes(), before)
            selected = preview["candidates"]
            self.assertEqual(set(selected[0]), {"id", "frameSec", "bbox", "detScore", "quality",
                                                "gender", "dataUrl", "vecB64"})
            self.assertFalse(call(commit, personId=5, candidates=[])["ok"])
            self.assertIsNone(call(commit, personId=5, candidates=selected)["coverFaceId"])
            saved = call(commit, personId=5, candidates=selected, setCover=True)
            self.assertTrue(saved["ok"], saved)
            self.assertEqual((saved["added"], saved["personId"], saved["coverFaceId"], saved["faceIds"]),
                             (1, 5, 8, [8]))
            stopped = call(extract, maxFrames=18, timestamps=[1.25, 2.5])
            self.assertTrue(stopped["cancelled"])
            self.assertEqual(stopped["candidates"], [])
            stopped = call(commit, personId=5, candidates=selected)
            self.assertTrue(stopped["cancelled"])
            self.assertEqual((stopped["ok"], stopped["personId"], stopped["faceIds"]), (False, 5, []))

    def test_adaptive_preview_uses_engine_defaults_and_legacy_signatures(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            (engine / (V1.name + ".pyw")).touch()
            module = engine / "face_engine.py"

            def call(**options):
                return self.invoke(dict(engineDir=tmp, task=dict(
                    kind="extract_face_candidates", path="clip.mp4", **options)))[1][-1]

            module.write_text("""
def extract_face_candidates(host, path, *, auto_expand=True, burst_radius=2):
    assert (auto_expand, burst_radius) in [(True,2),(False,0.5)]
    return dict(rounds_used=3 if auto_expand else 1, frames_checked=15)
""", encoding="utf-8")
            self.assertEqual(call()["roundsUsed"], 3)
            done = call(autoExpand=False, burstRadius=0.5)
            self.assertEqual((done["roundsUsed"], done["framesChecked"]), (1, 15))
            for options in (dict(autoExpand=1), dict(burstRadius=True), dict(burstRadius=-1),
                            dict(burstRadius=float("inf"))):
                self.assertFalse(call(**options)["ok"])
            module.write_text("def extract_face_candidates(host, path): return dict(duration=12)", encoding="utf-8")
            legacy = call(autoExpand=True, burstRadius=2)
            self.assertTrue(legacy["ok"])
            self.assertNotIn("roundsUsed", legacy)

    def test_profiles_and_lookup_sessions_scope_redaction_and_cancellation(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "test.sqlite"
            connection = sqlite3.connect(db)
            connection.execute("CREATE TABLE face_persons(person_id INTEGER)")
            connection.close()
            record = engine / "整理记录"
            record.mkdir()
            (record / "搜索API配置.json").write_text(json.dumps({
                "serper": "a+fixture,b-fixture", "tavily": "c-fixture;d-fixture"}), encoding="utf-8")
            module = engine / "face_engine.py"
            marker = engine / "cancel"
            (engine / (V1.name + ".pyw")).write_text("""
from contextlib import contextmanager
import face_engine
face_engine.events.append('loaded')
@contextmanager
def local_ai_session(*, cancel_event):
    assert cancel_event is face_engine.event
    face_engine.events.append('entered')
    try:
        yield 'localhost', 'session+fixture'
    finally:
        face_engine.events.append('closed')
""", encoding="utf-8")
            profile, lookup = "face_fetch_profiles", "lookup_unnamed_person"

            def call(kind, **options):
                with patch.dict(os.environ, {"TAVILY_API_KEY": "env-fixture"}):
                    _, events = self.invoke(dict(engineDir=tmp, dbPath=str(db), cancelPath=str(marker),
                                                 task=dict(kind=kind, **options)))
                self.assertNotIn("fixture", str(events))
                return events[-1]

            module.touch()
            self.assertIn("升级", call(profile)["error"])
            self.assertIn("升级", call(lookup, personId=2)["error"])
            module.write_text("def fetch_person_profiles(db): raise AssertionError('widened')", encoding="utf-8")
            self.assertIn("升级", call(profile, personIds=[1])["error"])
            self.assertIn("升级", call(profile, overwrite=True)["error"])
            module.write_text("""
events = []
def check(keys, report):
    assert keys == {"serper":"a+fixture,b-fixture","tavily":"c-fixture;d-fixture"}
    report("a%2Bfixture b-fixture c-fixture d-fixture env-fixture")

def fetch_person_profiles(db, *, web_api_keys, person_ids, overwrite, report, chat_session, cancel_event):
    global event
    assert not events and callable(chat_session)
    check(web_api_keys, report)
    if not person_ids:
        assert person_ids is None and not overwrite
        return dict(summary="no session", total_named=0)
    if person_ids == [3]:
        raise RuntimeError('d-fixture')
    assert person_ids == [2] and overwrite
    event = cancel_event
    with chat_session() as (_, key):
        report(key)
    return dict(summary=','.join(events), total_named=1,
                details=[dict(person_id=2, profile_note=key + ' c-fixture')])

def lookup_unnamed_person_name(db, person_id, *, web_api_keys, report, cancel_event):
    check(web_api_keys, report)
    assert not events
    if person_id == 3:
        raise RuntimeError('a+fixture')
    if person_id == 4:
        cancel_event.set()
        return {}
    return dict(codes_checked=2, candidates=[dict(name='A', votes=1.5, source='b-fixture', sample_code='T-01')])
""", encoding="utf-8")
            self.assertEqual(call(profile)["summary"], "no session")
            done = call(profile, personIds=[2], overwrite=True)
            self.assertTrue(done["ok"], done)
            self.assertEqual(done["summary"], "loaded,entered,closed")
            self.assertEqual(done["details"][0], dict(personId=2, profileNote="[redacted] [redacted]"))
            self.assertEqual(call(profile, personIds=[3])["error"], "[redacted]")
            for options in (dict(personIds=[0]), dict(personIds=[True]), dict(overwrite=1),
                            dict(scope="matched", paths=["stale"])):
                self.assertFalse(call(profile, **options)["ok"])
            found = call(lookup, personId=2)
            self.assertEqual((found["personId"], found["codesChecked"]), (2, 2))
            self.assertEqual(found["candidates"], [dict(name="A", votes=1.5, source="[redacted]", sampleCode="T-01")])
            self.assertEqual(call(lookup, personId=3)["error"], "[redacted]")
            self.assertFalse(call(lookup, personId=True)["ok"])
            self.assertTrue(call(lookup, personId=4)["cancelled"])
            module.write_text("""
def lookup_unnamed_person_name(db, *, person_id, web_api_keys):
    return dict(codes_checked=person_id)
def fetch_person_profiles(db, *, chat_session_factory):
    assert callable(chat_session_factory)
    return dict(updated=1)
""", encoding="utf-8")
            self.assertEqual(call(lookup, personId=5)["codesChecked"], 5)
            self.assertEqual(call(profile)["updated"], 1)
            marker.touch()
            self.assertTrue(call(profile)["cancelled"])
            cancelled = call(lookup, personId=2)
            self.assertEqual((cancelled["ok"], cancelled["personId"], cancelled["codesChecked"],
                              cancelled["candidates"]), (False, 2, 0, []))

    def test_refresh_covers_scope_compatibility_and_cancellation(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "mock.sqlite"
            db.touch()
            module = engine / "face_engine.py"
            module.touch()
            request = dict(engineDir=tmp, dbPath=str(db), task=dict(kind="face_refresh_covers"))
            code, events = self.invoke(request)
            self.assertEqual(code, 1)
            self.assertIn("升级 face_engine.py", events[-1]["error"])
            module.write_text("""
def refresh_local_covers(db, *, report, cancel_event):
    assert db.name == 'mock.sqlite' and not cancel_event.is_set()
    report('已重评')
    if (db.parent / 'request_cancel').exists():
        (db.parent / 'cancel').touch()
        assert cancel_event.wait(3)
    return dict(updated=2, total_persons=4, skipped_locked=1, summary='重评完成')
""", encoding="utf-8")
            task = request["task"]
            task.update(scope="selected", paths=["test.mp4"])
            self.assertIn("全库", self.invoke(request)[1][-1]["error"])
            task.update(scope="roots", paths=[])
            code, events = self.invoke(request)
            self.assertEqual(code, 0, events)
            self.assertEqual(events[-2]["message"], "已重评")
            done = events[-1]
            self.assertTrue(done["ok"])
            self.assertEqual((done["updated"], done["totalPersons"], done["skippedLocked"]), (2, 4, 1))
            request.update(cancelPath=str(engine / "cancel"))
            (engine / "request_cancel").touch()
            done = self.invoke(request)[1][-1]
            self.assertTrue(done["cancelled"])
            self.assertFalse(done["ok"])
            self.assertEqual(done["updated"], 2)
            events = self.invoke(request)[1]
            self.assertTrue(events[-1]["cancelled"])
            self.assertNotIn("已重评", str(events))

    def test_plot_force_defaults_validation_and_legacy_engine(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "mock.sqlite"
            db.touch()
            (engine / (V1.name + ".pyw")).touch()
            module = engine / "media_tag_engine.py"
            module.write_text("""
def enrich_plot_metadata(host, db, paths, *, force, allow_web, report, min_plot_chars):
    assert not allow_web
    return dict(summary=str(force))
""", encoding="utf-8")
            task = dict(kind="enrich_plot", paths=["test.mp4"], allowWeb=False)
            request = dict(engineDir=tmp, dbPath=str(db), task=task)
            self.assertEqual(self.invoke(request)[1][-1]["summary"], "False")
            task["force"] = "false"
            self.assertIn("布尔值", self.invoke(request)[1][-1]["error"])
            task["force"] = True
            self.assertEqual(self.invoke(request)[1][-1]["summary"], "True")
            module.write_text("""
def enrich_plot_metadata(host, db, paths, *, allow_web, report, min_plot_chars):
    return dict(summary='legacy')
""", encoding="utf-8")
            code, events = self.invoke(request)
            self.assertEqual(code, 0, events)
            self.assertIn("不支持强制重生成", events[-2]["message"])
            self.assertEqual(events[-1]["summary"], "legacy")

    def test_face_enroll_and_unnamed_scan(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "模拟.sqlite"
            db.touch()
            (engine / (V1.name + ".pyw")).touch()
            request = dict(engineDir=tmp, dbPath=str(db))
            def call(**task):
                return self.invoke(dict(request, task=task))[1][-1]

            module = engine / "face_engine.py"
            module.touch()
            self.assertIn("不支持", call(kind="face_enroll")["error"])
            module.write_text("""
def enroll_known_actors(host, db, *, actor_root, samples_per_actor, female_only, report, cancel_event):
    assert not cancel_event.is_set()
    assert (actor_root, samples_per_actor, female_only) in [(None, 3, True), (db.parent, 5, False)]
    return dict(summary='完成建档', enrolled_actors=2)
def scan_faces(host, db, *, unnamed_only, report):
    return dict(summary=str(unnamed_only))
""", encoding="utf-8")
            self.assertEqual(call(kind="face_enroll")["enrolledActors"], 2)
            self.assertEqual(call(kind="face_enroll", actorRoot=tmp, samplesPerActor=5,
                                  femaleOnly=False)["summary"], "完成建档")
            self.assertFalse(call(kind="face_enroll", samplesPerActor=0)["ok"])
            self.assertEqual(call(kind="face_scan")["summary"], "True")
            self.assertEqual(call(kind="face_scan", unnamedOnly=False)["summary"], "False")

    def test_face_dispatch_and_cancel(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "测试.sqlite"
            conn = sqlite3.connect(db)
            conn.executescript("CREATE TABLE face_embeddings(id INTEGER); INSERT INTO face_embeddings VALUES(1)")
            conn.close()
            (engine / (V1.name + ".pyw")).touch()
            (engine / "face_engine.py").write_text("""
def scan_faces(host, db, file_paths=None, *, roots, thumb_dir, cluster_threshold, report, cancel_event):
    assert cluster_threshold == .52 and thumb_dir == db.parent / '人脸头像'
    if file_paths:
        assert file_paths == ['测试.png']
        (db.parent / 'cancel').touch()
        assert cancel_event.wait(3)
        return {'cancelled': True}
    assert roots == ['图片']
    report('扫描中')
    return {'summary':'已扫描'}
def cluster_faces(db, *, threshold, preserve_named, report, cancel_event):
    assert threshold == .48 and preserve_named and not cancel_event.is_set()
    report('聚类中')
    return {'summary':'已聚类'}
def search_by_face_image(db, image, *, roots, min_sim, limit):
    assert roots == ['图片'] and min_sim == 0 and limit == 10
    if image.stem == '无脸':
        return {'ok':False,'error':'未找到人脸'}
    return {'ok':True,'matches':[dict(content_key='k', frame_sec=1.5, similarity=.91, thumb_path='头像.jpg')]}
""", encoding="utf-8")
            request = dict(engineDir=tmp, dbPath=str(db), cancelPath=str(engine / "cancel"))
            def call(**task):
                return self.invoke(dict(request, task=task))

            scan = dict(kind="face_scan", scope="roots", roots=["图片"], clusterThreshold=.52)
            code, events = call(**scan, paths=["stale"])
            self.assertEqual(code, 0, events)
            self.assertEqual(events[-2]["message"], "扫描中")
            self.assertTrue(any("旧版引擎" in e.get("message", "") for e in events))
            self.assertEqual(call(kind="face_recluster")[1][-1]["summary"], "已聚类")
            self.assertEqual(call(kind="face_scan", scope="selected", paths=[])[0], 1)
            self.assertEqual(call(kind="face_scan", clusterThreshold=1.1)[0], 1)
            for name in ("参考.png", "无脸.jpg"):
                image = engine / name
                image.touch()
                code, events = call(kind="face_search", imagePath=str(image), roots=["图片"], limit=10, minSim=0)
                self.assertEqual(code, 0, events)
                if name == "参考.png":
                    self.assertEqual(events[-1]["matches"], [dict(contentKey="k", frameSec=1.5,
                                                                  similarity=.91, thumbPath="头像.jpg")])
                else:
                    self.assertEqual(events[-1]["error"], "未找到人脸")
                    self.assertFalse(events[-1]["ok"])
            scan.update(scope="selected", paths=["测试.png"])
            code, events = call(**scan)
            self.assertEqual(code, 0, events)
            self.assertTrue(events[-1]["cancelled"])
            self.assertFalse(events[-1]["ok"])

    def test_person_avatar_selection_redaction_defaults_and_cancellation(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db, marker = engine / "mock.sqlite", engine / "cancel"
            db.touch()
            module = engine / "face_engine.py"
            module.touch()
            records = engine / "整理记录"
            records.mkdir()
            (records / "搜索API配置.json").write_text(
                json.dumps({"serper": "first+fixture;second-fixture"}), encoding="utf-8")

            def call(kind="search_person_avatars", **opts):
                with patch.dict(os.environ, TAVILY_API_KEY="third-fixture", SERPER_API_KEY="fallback-fixture"):
                    _, events = self.invoke(dict(engineDir=tmp, dbPath=str(db), cancelPath=str(marker),
                                                 task=dict(kind=kind, personId=6, **opts)))
                self.assertNotIn("fixture", str(events))
                self.assertEqual(events[-1]["personId"], 6)
                return events[-1]

            apply = "apply_person_avatar"
            picked = dict(dataUrl="data:image/jpeg;base64,YQ==", vecB64="Yg==")
            self.assertIn("升级", call()["error"])
            self.assertIn("升级", call(apply, **picked)["error"])
            module.write_text("""
def search_person_avatar_candidates(db, person_id, *, limit, query_extra, web_api_keys, report, cancel_event):
    assert person_id == 6 and web_api_keys == {"serper": "first+fixture;second-fixture"}
    report("first%2Bfixture fallback-fixture")
    if query_extra == 'fail':
        raise ValueError('second-fixture third-fixture')
    if query_extra == 'stop':
        (db.parent / "cancel").touch()
        assert cancel_event.wait(3)
    assert limit == 8
    return dict(person_id=person_id, name='甲', summary='third-fixture', candidates=[
        dict(id='1', data_url='data:image/jpeg;base64,YQ==', vec_b64='Yg==', quality=.75,
             similarity=None, det_score=.88, title='second-fixture', source_url='https://example.org/first%2Bfixture')])
def apply_person_avatar_candidate(db, person_id, data_url, vec_b64, *, quality):
    assert person_id == 6 and data_url.endswith('YQ==') and vec_b64 == 'Yg=='
    assert quality in (0, .9)
    return dict(person_id=person_id, cover_face_id=8, summary=str(quality))
""", encoding="utf-8")
            result = call(limit=None, queryExtra=None)
            self.assertTrue(result["ok"], result)
            self.assertEqual(result["summary"], "[redacted]")
            self.assertEqual(result["candidates"], [dict(id="1", **picked, quality=.75, similarity=None,
                detScore=.88, title="[redacted]", sourceUrl="https://example.org/[redacted]")])
            self.assertEqual(call(queryExtra="fail")["error"], "[redacted] [redacted]")
            self.assertEqual(call(apply, **picked, quality=None)["coverFaceId"], 8)
            self.assertEqual(call(apply, **picked, quality=0)["summary"], "0")
            self.assertFalse(call(apply, **picked, quality=True)["ok"])
            self.assertFalse(call(limit=0)["ok"])
            self.assertFalse(call(queryExtra=1)["ok"])
            self.assertTrue(call(queryExtra="stop")["cancelled"])
            self.assertEqual(call()["candidates"], [])
            stopped = call(apply, **picked)
            self.assertTrue(stopped["cancelled"])
            self.assertIsNone(stopped["coverFaceId"])

    def test_avatar_task_scoping_redaction_and_cancellation(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "test.sqlite"
            db.touch()
            records = engine / "整理记录"
            records.mkdir()
            (records / "搜索API配置.json").write_text(
                json.dumps({"tavily": "first+fixture;second-fixture", "unknown": "ignored"}), encoding="utf-8")
            module = engine / "face_engine.py"
            module.write_text("""
def fetch_person_avatars(db, *, person_ids, overwrite, web_api_keys, report, cancel_event):
    assert web_api_keys == {"tavily": "first+fixture;second-fixture"}
    report("first%2Bfixture")
    if person_ids == [2]:
        raise RuntimeError("failure: second-fixture")
    if person_ids == [3]:
        (db.parent / "cancel").touch()
        assert cancel_event.wait(3)
    assert (person_ids, overwrite) in [(None, False), ([1], True), ([3], False)]
    return dict(summary="first+fixture", total_named=2, details=[dict(person_id=1, error="second-fixture")])
""", encoding="utf-8")

            def call(**kw):
                code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db), cancelPath=str(engine / "cancel"),
                                                task=dict(kind="face_fetch_avatars", **kw)))
                self.assertNotIn("fixture", str(events))
                return events

            for options in ({}, dict(personIds=[]), dict(personIds=[1], overwrite=True)):
                events = call(**options)
                self.assertEqual(events[-2]["message"], "[redacted]")
                self.assertTrue(events[-1]["ok"], events)
                self.assertEqual(events[-1]["totalNamed"], 2)
                self.assertEqual(events[-1]["details"], [dict(personId=1, error="[redacted]")])
            self.assertEqual(call(personIds=[2])[-1]["error"], "failure: [redacted]")
            for options in (dict(personIds=[True]), dict(personIds=[0]), dict(personIds="1"), dict(overwrite=1)):
                self.assertFalse(call(**options)[-1]["ok"])
            self.assertTrue(call(personIds=[3])[-1]["cancelled"])
            self.assertTrue(call()[-1]["cancelled"])
            module.write_text("def fetch_person_avatars(db): raise AssertionError('unsafe scope')", encoding="utf-8")
            self.assertIn("升级", call(personIds=[1])[-1]["error"])

    def test_find_duplicates_options_compatibility_and_cancellation(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "test.sqlite"
            db.touch()
            module = engine / "face_engine.py"
            module.touch()

            def call(**options):
                return self.invoke(dict(engineDir=tmp, dbPath=str(db), cancelPath=str(engine / "cancel"),
                                        task=dict(kind="face_find_duplicates", **options)))[1][-1]

            self.assertIn("升级", call()["error"])
            module.write_text("""
def find_duplicate_persons(db, *, min_sim, allow_web):
    assert not allow_web and min_sim == 0.38
    return dict(candidates=[])
""", encoding="utf-8")
            result = call()
            self.assertTrue(result["ok"], result)
            self.assertEqual(result["duplicatePairs"], [])
            for opts in (dict(minSim=True), dict(minSim=1.01), dict(allowWeb=1),
                         dict(scope="selected", paths=["test"])):
                self.assertFalse(call(**opts)["ok"])
            module.write_text("""
def find_duplicate_persons(db, *, min_sim, allow_web, web_api_keys, cancel_event):
    assert min_sim == 0 and not allow_web and not web_api_keys
    (db.parent / "cancel").touch(exist_ok=False)
    assert cancel_event.wait(3)
    return {}
""", encoding="utf-8")
            for opts in (dict(minSim=0), {}):
                result = call(**opts)
                self.assertTrue(result["cancelled"], result)
                self.assertFalse(result["ok"])
                self.assertEqual(result["duplicatePairs"], [])

    def test_find_duplicates_lazy_chat_and_cleanup(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "test.sqlite"
            db.touch()
            (engine / (V1.name + ".pyw")).write_text("""
from contextlib import contextmanager
import face_engine
face_engine.events.append("loaded")

@contextmanager
def local_ai_session(*, cancel_event):
    assert cancel_event is face_engine.event
    face_engine.events.append("started")
    try:
        yield "http://127.0.0.1:1234", "session-fixture"
    finally:
        face_engine.events.append("stopped")
""", encoding="utf-8")
            (engine / "face_engine.py").write_text("""
events = []
def find_duplicate_persons(db, *, allow_web, cancel_event, min_sim, **kwargs):
    global event
    event = cancel_event
    assert not events
    if not allow_web:
        assert "chat_session" not in kwargs
    else:
        factory = kwargs["chat_session"]
        assert callable(factory)
        if min_sim > 0:  # Simulate an ambiguous snippet mentioning both names.
            with factory() as live:
                assert live == ("http://127.0.0.1:1234", "session-fixture")
                if min_sim == 1:
                    cancel_event.set()
    return dict(summary=",".join(events))
""", encoding="utf-8")
            for web, minimum, expected in [(False, 1, ""), (True, 0, ""),
                                           (True, 0.5, "loaded,started,stopped"),
                                           (True, 1, "loaded,started,stopped")]:
                with self.subTest(web=web, minimum=minimum):
                    code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db), task=dict(
                        kind="face_find_duplicates", allowWeb=web, minSim=minimum)))
                    done = events[-1]
                    self.assertEqual(code, 0, events)
                    self.assertEqual(done["cancelled"], web and minimum == 1, events)
                    self.assertEqual(done["summary"], expected or "已完成", events)

    def test_find_duplicates_chat_startup_failure_is_cached_and_sanitized(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "test.sqlite"
            db.touch()
            (engine / (V1.name + ".pyw")).write_text("""
from contextlib import contextmanager
import face_engine
@contextmanager
def local_ai_session(*, cancel_event):
    face_engine.attempts += 1
    raise RuntimeError("private-startup-details")
    yield
""", encoding="utf-8")
            (engine / "face_engine.py").write_text("""
attempts = 0
def find_duplicate_persons(db, *, chat_session, report):
    for _ in range(2):
        try:
            with chat_session():
                raise AssertionError("unexpected live session")
        except RuntimeError as exc:  # Same per-pair fallback as face_engine.verify.
            report(str(exc))
    assert attempts == 1
    return dict(candidates=[dict(web_verdict="unknown")])
""", encoding="utf-8")
            code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db),
                                            task=dict(kind="face_find_duplicates", allowWeb=True)))
            self.assertEqual(code, 0, events)
            self.assertNotIn("private-startup-details", str(events))
            self.assertEqual(events[-1]["duplicatePairs"], [{"webVerdict": "unknown"}])

    def test_find_duplicates_camel_case_and_web_redaction(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "test.sqlite"
            db.touch()
            records = engine / "整理记录"
            records.mkdir()
            (records / "搜索API配置.json").write_text('{"tavily":"config-fixture"}', encoding="utf-8")
            (engine / "face_engine.py").write_text("""
def find_duplicate_persons(db, *, min_sim, allow_web, web_api_keys, report, cancel_event):
    assert allow_web and web_api_keys == {"tavily": "config-fixture"}
    assert not cancel_event.is_set()
    report("env%2Bfixture config-fixture")
    if min_sim == 0.7:
        raise RuntimeError("second-fixture config-fixture")
    assert min_sim == 0.6
    return dict(summary="config-fixture", candidates=[dict(
        person_a=dict(person_id=1, name='甲', cover_face_id=None, media_count=2, face_count=5),
        person_b=dict(person_id=2, name='乙', cover_face_id=8, media_count=1, face_count=1),
        face_sim=0.8, name_overlap=False, web_verdict="unknown", web_evidence="env+fixture",
        suggested_target_id=1, suggested_name="甲", aliases=["乙"], confidence="high", reason="second-fixture")])
""", encoding="utf-8")
            with patch.dict(os.environ, SERPER_API_KEY="env+fixture;second-fixture"):
                for minimum in (0.6, 0.7):
                    code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db),
                                                    task=dict(kind="face_find_duplicates", allowWeb=True,
                                                              minSim=minimum)))
                    self.assertNotIn("fixture", str(events))
                    self.assertEqual(events[-2]["message"], "[redacted] [redacted]")
                    done = events[-1]
                    if minimum == 0.7:
                        self.assertEqual((code, done["error"]), (1, "[redacted] [redacted]"))
                        continue
                    self.assertEqual((code, done["ok"], done["summary"]), (0, True, "[redacted]"))
                    self.assertNotIn("candidates", done)
                    self.assertEqual(done["duplicatePairs"], [dict(
                        personA=dict(personId=1, name="甲", coverFaceId=None, mediaCount=2, faceCount=5),
                        personB=dict(personId=2, name="乙", coverFaceId=8, mediaCount=1, faceCount=1),
                        faceSim=0.8, nameOverlap=False, webVerdict="unknown", webEvidence="[redacted]",
                        suggestedTargetId=1, suggestedName="甲", aliases=["乙"], confidence="high",
                        reason="[redacted]")])

    def test_environment_key_pool_redacted_in_progress_results_and_exceptions(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "test.sqlite"
            db.touch()
            records = engine / "整理记录"
            records.mkdir()
            (records / "搜索API配置.json").write_text('{"tavily":"config-fixture"}', encoding="utf-8")
            (engine / "face_engine.py").write_text(f"""
import sys
from urllib.parse import quote, quote_plus
sys.path.insert(0, {str(V1)!r})
from smart_intake_engine import _resolve_api_keys
def fetch_person_avatars(db, *, person_ids, web_api_keys, report, **kwargs):
    first, second, third = _resolve_api_keys("serper", web_api_keys)
    configured, = _resolve_api_keys("tavily", web_api_keys)
    report(quote(first, safe="") + " " + quote_plus(second) + " " + configured)
    if person_ids:
        raise RuntimeError(third + " " + first)
    return dict(summary=first, failures=[(second, third)])
""", encoding="utf-8")
            with patch.dict(os.environ, SERPER_API_KEY="one+fixture,two fixture;three-fixture"):
                for ids in ([], [1]):
                    code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db),
                                                    task=dict(kind="face_fetch_avatars", personIds=ids)))
                    self.assertNotIn("fixture", str(events))
                    self.assertEqual(events[-2]["message"], "[redacted] [redacted] [redacted]")
                    if ids:
                        self.assertEqual((code, events[-1]["error"]), (1, "[redacted] [redacted]"))
                    else:
                        self.assertEqual((code, events[-1]["summary"]), (0, "[redacted]"))
                        self.assertEqual(events[-1]["failures"], [["[redacted]", "[redacted]"]])

    def test_identity_tasks_and_scan_options(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "test.sqlite"
            db.touch()
            (engine / (V1.name + ".pyw")).touch()
            (engine / "整理记录").mkdir()
            (engine / "整理记录" / "搜索API配置.json").write_text(
                json.dumps({"tavily": "test-placeholder\nother-placeholder"}), encoding="utf-8")
            (engine / "face_engine.py").write_text("""
def scan_faces(host, db, *, female_only, auto_name):
    return dict(summary=str((female_only, auto_name)))
def auto_name_persons(db, *, host, allow_web, web_api_keys, report, cancel_event):
    assert host and not cancel_event.is_set()
    assert web_api_keys == ({'tavily':'test-placeholder\\nother-placeholder'} if allow_web else {})
    report('naming')
    return dict(named=1, skipped=2, total_unnamed=3, details=[dict(person_id=7, name='演员')])
""", encoding="utf-8")
            (engine / "media_tag_engine.py").write_text("""
def identify_unknown_media(host, db, paths, *, allow_web, web_api_keys, report, cancel_event):
    assert host and paths == ['test.mp4'] and not cancel_event.is_set()
    assert web_api_keys == ({'tavily':'test-placeholder\\nother-placeholder'} if allow_web else {})
    note = web_api_keys.get('tavily', 'offline').splitlines()[0]
    report(web_api_keys.get('tavily', 'offline').splitlines()[-1])
    candidate = dict(code='AB-123', title='标题', actor='演员', confidence=.9, reason=note, plot_hint='剧情')
    return dict(items=[dict(content_key='test', path=paths[0], name=paths[0], detected_actors=['演员'],
                            visual_summary='画面', ocr_code='AB-123', candidates=[candidate],
                            best_guess=candidate, status='ok')])
""", encoding="utf-8")

            def call(kind, **kwargs):
                return self.invoke(dict(engineDir=tmp, dbPath=str(db), task=dict(kind=kind, **kwargs),
                                        cancelPath=str(engine / "cancel")))

            for options, expected in [({}, "(True, True)"), (dict(femaleOnly=False, autoName=False), "(False, False)")]:
                self.assertEqual(call("face_scan", **options)[1][-1]["summary"], expected)
            self.assertEqual(call("face_scan", femaleOnly=1)[0], 1)
            for web in [{}, dict(allowWeb=True)]:
                code, events = call("face_auto_name", **web)
                self.assertEqual(code, 0, events)
                done = events[-1]
                self.assertTrue(done["ok"])
                self.assertEqual((done["named"], done["skipped"], done["totalUnnamed"]), (1, 2, 3))
                self.assertEqual(done["details"], [dict(personId=7, name="演员")])
                code, events = call("media_identify", paths=["test.mp4"], scope="matched", **web)
                self.assertEqual(code, 0, events)
                self.assertNotIn("-placeholder", str(events))
                item = events[-1]["identifyItems"][0]
                self.assertEqual((item["contentKey"], item["detectedActors"], item["visualSummary"],
                                  item["ocrCode"]), ("test", ["演员"], "画面", "AB-123"))
                self.assertEqual(item["bestGuess"], item["candidates"][0])
                self.assertEqual(item["bestGuess"]["plotHint"], "剧情")
                self.assertEqual(item["bestGuess"]["reason"], "[redacted]" if web else "offline")
            self.assertEqual(call("media_identify", paths=[])[0], 1)
            self.assertIn("30", call("media_identify", paths=["test.mp4"] * 31)[1][-1]["error"])
            self.assertEqual(call("media_identify", paths=["test.mp4"], allowWeb="false")[0], 1)
            (engine / "cancel").touch()
            for kind in ["media_identify", "face_auto_name"]:
                done = call(kind, paths=["test.mp4"])[1][-1]
                self.assertTrue(done["cancelled"])
                self.assertFalse(done["ok"])

    def test_missing_identity_apis_give_upgrade_guidance(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            for file in (V1.name + ".pyw", "media_tag_engine.py", "face_engine.py", "db.sqlite"):
                (engine / file).touch()
            for kind in ["media_identify", "face_auto_name", "face_fetch_avatars"]:
                code, events = self.invoke(dict(engineDir=tmp, dbPath=str(engine / "db.sqlite"),
                                                task=dict(kind=kind, paths=["test.mp4"])))
                self.assertEqual(code, 1)
                self.assertIn("升级", events[-1]["error"])

    def test_face_search_missing_index_is_read_only(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            db = Path(tmp) / "missing.sqlite"
            request = dict(engineDir=tmp, dbPath=str(db), task=dict(kind="face_search"))
            self.assertEqual(self.invoke(request)[1][-1]["matches"], [])
            self.assertFalse(db.exists())
            db.touch()
            self.assertEqual(self.invoke(request)[1][-1]["matches"], [])
            self.assertEqual(db.read_bytes(), b"")

    @unittest.skipUnless(Path(sys.executable).is_relative_to(V1) and (V1 / "face_engine.py").is_file(),
                         "requires sibling face engine with numpy and pillow")
    def test_actual_face_pipeline_with_synthetic_detector(self):
        from PIL import Image
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "测试.sqlite"
            db.touch()
            photo = engine / "单色.png"
            Image.new("RGB", (160, 160), "blue").save(photo)
            # Use real engine functions and DB schema, replacing only the detector. No model downloads.
            (engine / (V1.name + ".pyw")).touch()
            (engine / "face_engine.py").write_text(f"""
import importlib.util, sys
from functools import wraps
import numpy as np
sys.path.insert(0, {str(V1)!r})
spec = importlib.util.spec_from_file_location('actual_faces', {str(V1 / "face_engine.py")!r})
actual = importlib.util.module_from_spec(spec)
spec.loader.exec_module(actual)
def detect(bgr):
    return [dict(bbox=[32,32,120,120], det_score=.97, embedding=np.ones(512, dtype=np.float32))]
if hasattr(actual, 'extract_face_candidates'):
    @wraps(actual.extract_face_candidates)
    def extract_face_candidates(*args, **kw):
        return actual.extract_face_candidates(*args, detect_fn=detect, **kw)
    commit_manual_faces = actual.commit_manual_faces
if hasattr(actual, 'enroll_known_actors'):
    @wraps(actual.enroll_known_actors)
    def enroll_known_actors(*args, **kw):
        return actual.enroll_known_actors(*args, detect_fn=detect, **kw)
@wraps(actual.scan_faces)
def scan_faces(*args, **kw):
    return actual.scan_faces(*args, detect_fn=detect, **kw)
cluster_faces = actual.cluster_faces
refresh_local_covers = getattr(actual, "refresh_local_covers", None)
def search_by_face_image(*args, **kw):
    return actual.search_by_face_image(*args, detect_fn=detect, **kw)
if hasattr(actual, 'search_person_avatar_candidates'):
    from PIL import Image
    actual._search_images = lambda *args: [dict(imageUrl="https://example.org/portrait.jpg")]
    actual._download_image = lambda *args: Image.fromarray(
        np.random.default_rng(1).integers(0, 256, (160, 160, 3), dtype=np.uint8))
    @wraps(actual.search_person_avatar_candidates)
    def search_person_avatar_candidates(*args, **kw):
        return actual.search_person_avatar_candidates(*args, detect_fn=detect, **kw)
    apply_person_avatar_candidate = actual.apply_person_avatar_candidate
""", encoding="utf-8")
            for task in [dict(kind="face_scan", paths=[str(photo)], scope="selected"),
                         dict(kind="face_recluster"),
                         dict(kind="face_search", imagePath=str(photo), roots=[tmp])]:
                code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db), task=task))
                self.assertEqual(code, 0, events)
                self.assertTrue(events[-1]["ok"], events)
            self.assertEqual(len(events[-1]["matches"]), 1, events)
            hit = events[-1]["matches"][0]
            self.assertAlmostEqual(hit["similarity"], 1)
            self.assertTrue(Path(hit["thumbPath"]).is_file())
            conn = sqlite3.connect(db)
            try:
                self.assertEqual(conn.execute("SELECT content_key FROM face_embeddings WHERE person_id IS NOT NULL")
                                 .fetchall(), [(hit["contentKey"],)])
            finally:
                conn.close()
            face_code = (V1 / "face_engine.py").read_text(encoding="utf-8")
            if "def extract_face_candidates(" in face_code:
                manual = engine / "手动.png"
                Image.new("RGB", (160, 160), "red").save(manual)
                options = {}
                if shutil.which("ffmpeg") and shutil.which("ffprobe"):
                    (engine / (V1.name + ".pyw")).write_text("""
import shutil, subprocess
_find_ffmpeg_tool = shutil.which
def probe_video(path):
    duration = subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration',
                                        '-of', 'csv=p=0', str(path)])
    return None, float(duration)
""", encoding="utf-8")
                    manual = engine / "手动.mp4"
                    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i",
                                    "color=red:size=160x160:duration=3", "-c:v", "mpeg4", str(manual)],
                                   check=True, timeout=15)
                    options["timestamps"] = [1.25, 2.25]
                before = db.read_bytes()
                code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db),
                    task=dict(kind="extract_face_candidates", path=str(manual), **options)))
                self.assertEqual(code, 0, events[-1].get("error"))
                self.assertTrue(events[-1]["ok"], events[-1].get("error"))
                self.assertEqual(db.read_bytes(), before)
                selected = events[-1]["candidates"]
                if options:
                    self.assertAlmostEqual(events[-1]["duration"], 3)
                    self.assertEqual(sorted(c["frameSec"] for c in selected), options["timestamps"])
                    selected = selected[1:]
                self.assertEqual(len(selected), 1)
                self.assertTrue(selected[0]["dataUrl"].startswith("data:image/jpeg;base64,"))
                conn = sqlite3.connect(db)
                try:
                    pid = conn.execute("SELECT person_id FROM face_persons WHERE merged_into IS NULL").fetchone()[0]
                    code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db), task=dict(
                        kind="commit_manual_faces", path=str(manual), personId=pid, candidates=selected, setCover=True)))
                    self.assertEqual(code, 0, events)
                    saved = events[-1]
                    self.assertTrue(saved["ok"], saved)
                    self.assertEqual(saved["added"], 1)
                    self.assertEqual(saved["faceIds"], [saved["coverFaceId"]])
                    self.assertEqual(conn.execute("SELECT cover_face_id,cover_locked FROM face_persons WHERE person_id=?",
                                                  (pid,)).fetchone(), (saved["coverFaceId"], 1))
                    self.assertAlmostEqual(conn.execute("SELECT frame_sec FROM face_embeddings WHERE face_id=?",
                                                       (saved["coverFaceId"],)).fetchone()[0], selected[0]["frameSec"])
                finally:
                    conn.close()
            if "def refresh_local_covers(" in face_code:
                code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db),
                                                task=dict(kind="face_refresh_covers")))
                self.assertEqual(code, 0, events)
                self.assertTrue(events[-1]["ok"], events)
            if "def enroll_known_actors(" not in face_code:
                return
            db = engine / "建档.sqlite"
            db.touch()
            actors = engine / "演员库"
            known = actors / "张爱" / "样本.png"
            known.parent.mkdir(parents=True)
            Image.new("RGB", (160, 160), "green").save(known)

            def call(**task):
                code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db), task=task))
                self.assertEqual(code, 0, events)
                self.assertTrue(events[-1]["ok"], events)
                return events[-1]

            result = call(kind="face_enroll", actorRoot=str(actors), samplesPerActor=1)
            self.assertEqual((result["actorsEnrolled"], result["facesAdded"]), (1, 1), result)
            conn = sqlite3.connect(db)
            try:
                conn.execute("UPDATE media_meta SET actor='张爱' WHERE full_path=?", (str(known),))
                conn.commit()
                self.assertEqual(call(kind="face_enroll", samplesPerActor=1)["actorsSkipped"], 1)
                scanned = call(kind="face_scan", scope="selected", paths=[str(known), str(photo)], autoName=False)
                self.assertIn("已有演员跳过 1", scanned["summary"])
                self.assertEqual(conn.execute("SELECT actor FROM media_meta WHERE full_path=?", (str(photo),))
                                 .fetchone(), ("张爱",))
                if "def search_person_avatar_candidates(" in face_code:
                    pid = conn.execute("SELECT person_id FROM face_persons WHERE name='张爱'").fetchone()[0]
                    before = conn.execute("SELECT * FROM face_persons").fetchall()
                    with patch.dict(os.environ, SERPER_API_KEY="offline-fixture"):
                        result = call(kind="search_person_avatars", personId=pid)
                    self.assertEqual(conn.execute("SELECT * FROM face_persons").fetchall(), before)
                    self.assertEqual(len(result["candidates"]), 1, result["summary"])
                    candidate = result["candidates"][0]
                    saved = call(kind="apply_person_avatar", personId=pid, dataUrl=candidate["dataUrl"],
                                 vecB64=candidate["vecB64"], quality=candidate["quality"])
                    self.assertEqual(conn.execute(
                        "SELECT p.cover_face_id,p.cover_locked,f.content_key FROM face_persons p "
                        "JOIN face_embeddings f ON f.face_id=p.cover_face_id WHERE p.person_id=?", (pid,)
                    ).fetchone(), (saved["coverFaceId"], 1, f"web_avatar:{pid}"))
            finally:
                conn.close()

    def test_plot_sources(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "mock.sqlite"
            db.touch()
            (engine / (V1.name + ".pyw")).touch()
            (engine / "media_tag_engine.py").write_text("""
def enrich_plot_metadata(host, db, paths, *, allow_web, report, min_plot_chars, web_sources=(), web_api_keys=None):
    assert min_plot_chars == 120
    assert allow_web == bool(web_sources)
    assert tuple(web_api_keys or {}) == web_sources
    for source in web_sources:
        assert web_api_keys[source] == source + '-fixture'
        report(web_api_keys[source])
    return {'summary': ','.join(web_sources) or 'offline'}
""", encoding="utf-8")
            path = engine / "整理记录" / "搜索API配置.json"
            path.parent.mkdir()
            request = dict(engineDir=tmp, dbPath=str(db), task=dict(kind="enrich_plot", paths=["test.mp4"], minPlotChars="120"))
            for data, expected in [
                ("{", "offline"),
                ({"serper": "  ", "tavily": 1}, "offline"),
                ({"serper": " serper-fixture ", "other": "ignored"}, "serper"),
                ({"tavily": "tavily-fixture"}, "tavily"),
                ({"tavily": "tavily-fixture", "serper": "serper-fixture"}, "serper,tavily"),
            ]:
                path.write_text(data if isinstance(data, str) else json.dumps(data), encoding="utf-8-sig")
                code, events = self.invoke(request)
                self.assertEqual(code, 0, events)
                self.assertEqual(events[-1]["summary"], expected)
                self.assertNotIn("-fixture", str(events))
            (engine / "smart_intake_engine.py").write_text(
                "def load_search_api_keys(path):\n    return {'tavily':'tavily-fixture'}\n", encoding="utf-8")
            self.assertEqual(self.invoke(request)[1][-1]["summary"], "tavily")
            # Legacy engines accept neither local_fallback nor cancel_event.
            request["task"]["localFallback"] = True
            request["task"]["allowWeb"] = False
            self.assertEqual(self.invoke(request)[1][-1]["summary"], "offline")
            request["task"]["allowWeb"] = True
            self.assertEqual(self.invoke(request)[1][-1]["summary"], "tavily")

    def test_plot_local_fallback_and_cancellation(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "mock.sqlite"
            db.touch()
            (engine / (V1.name + ".pyw")).touch()
            (engine / "media_tag_engine.py").write_text("""
def enrich_plot_metadata(host, db, paths, *, allow_web, local_fallback, min_plot_chars, report,
                         cancel_event, web_sources=(), web_api_keys=None, skip_not_found=None):
    assert not cancel_event.is_set()
    assert allow_web == bool(web_sources) == bool(web_api_keys)
    assert skip_not_found is (False if allow_web else None)
    if local_fallback:
        report('正在分析音画')
    if paths == ['cancel.mp4']:
        (db.parent / 'cancel').touch()
        assert cancel_event.wait(3)
        report('已保存部分结果')
        return {'summary': '已取消并保存'}
    return {'summary': f'web={allow_web},local={local_fallback}'}
""", encoding="utf-8")
            request = dict(engineDir=tmp, dbPath=str(db), cancelPath=str(engine / "cancel"))

            def call(video="test.mp4", **options):
                task = dict(kind="enrich_plot", paths=[video], minPlotChars=120, **options)
                code, events = self.invoke(dict(request, task=task))
                self.assertEqual(code, 0, events)
                return events

            # With no configured source the engine still gets the local request.
            self.assertEqual(call(allowWeb=True, localFallback=True)[-1]["summary"], "web=False,local=True")
            config = engine / "整理记录" / "搜索API配置.json"
            config.parent.mkdir()
            config.write_text('{"serper":"serper-fixture"}', encoding="utf-8")
            for web in (False, True):
                with self.subTest(allowWeb=web):
                    default = call(allowWeb=web)
                    self.assertEqual(default[-1]["summary"], f"web={web},local=False")
                    events = call(allowWeb=web, localFallback=True)
                    self.assertEqual(events[-2]["message"], "正在分析音画")
                    self.assertTrue(events[-1]["ok"])
                    self.assertEqual(events[-1]["summary"], f"web={web},local=True")
            events = call("cancel.mp4", allowWeb=False, localFallback=True)
            self.assertEqual([e["message"] for e in events[-3:-1]], ["正在分析音画", "已保存部分结果"])
            self.assertTrue(events[-1]["cancelled"])
            self.assertFalse(events[-1]["ok"])
            self.assertEqual(events[-1]["summary"], "已取消并保存")
            # The marker already exists, so the next request must never start the engine.
            events = call(allowWeb=True, localFallback=True)
            self.assertTrue(events[-1]["cancelled"])
            self.assertNotIn("正在分析音画", str(events))

    def test_custom_vocab_and_empty_scope(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "mock.sqlite"
            db.touch()
            (engine / (V1.name + ".pyw")).touch()
            (engine / "media_tag_engine.py").write_text("""
import json
def load_tag_vocab(path):
    return json.loads(path.read_text(encoding='utf-8'))['tags']
def auto_tag_from_embeddings(host, db, *, roots, min_score, report, vocab):
    assert roots == ['chosen.mp4'] and vocab == [{'tag':'示例'}]
    return {'summary':'ok'}
""", encoding="utf-8")
            path = engine / "整理记录" / "自定义标签词库.json"
            path.parent.mkdir()
            path.write_text('{"version":1,"tags":[{"tag":"示例"}]}', encoding="utf-8")
            before = path.read_bytes()
            task = dict(kind="auto_tag", scope="matched", paths=["chosen.mp4"], roots=["ignored"])
            request = dict(engineDir=tmp, dbPath=str(db), task=task)
            code, events = self.invoke(request)
            self.assertEqual(code, 0, events)
            self.assertEqual(events[-1]["error"], "")
            self.assertEqual(path.read_bytes(), before)
            path.write_text("{", encoding="utf-8")
            self.assertEqual(self.invoke(request)[0], 1)
            self.assertEqual(path.read_text(encoding="utf-8"), "{")
            task["paths"] = []
            for scope in ("matched", "selected"):
                task["scope"] = scope
                code, events = self.invoke(request)
                self.assertEqual(code, 1)
                self.assertTrue(events[-1]["error"])

    def test_redacts_web_failures(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "mock.sqlite"
            db.touch()
            (engine / (V1.name + ".pyw")).touch()
            (engine / "media_tag_engine.py").write_text("""
def enrich_plot_metadata(host, db, paths, *, allow_web, report, min_plot_chars, web_sources, web_api_keys):
    assert min_plot_chars == 0
    assert web_sources == ('serper',)
    report(web_api_keys['serper'])
    raise ValueError(web_api_keys['serper'])
""", encoding="utf-8")
            path = engine / "整理记录" / "搜索API配置.json"
            path.parent.mkdir()
            path.write_text('{"serper":"redaction-fixture"}', encoding="utf-8")
            code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db),
                                            task=dict(kind="enrich_plot", paths=["t.mp4"], allowWeb=True)))
            self.assertEqual(code, 1)
            self.assertNotIn("redaction-fixture", str(events))
            self.assertEqual(events[-1]["error"], "[redacted]")

    @unittest.skipUnless(Path(sys.executable).is_relative_to(V1) and (V1 / "face_engine.py").is_file(),
                         "requires the sibling face engine")
    def test_real_face_naming_on_temporary_index(self):
        if "def auto_name_persons(" not in (V1 / "face_engine.py").read_text(encoding="utf-8"):
            self.skipTest("legacy engine without automatic naming")
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            db = Path(tmp) / "faces.sqlite"
            db.touch()
            request = dict(engineDir=str(V1), dbPath=str(db), task=dict(kind="face_auto_name"))
            code, events = self.invoke(request)
            self.assertEqual(code, 0, events)
            self.assertTrue(events[-1]["ok"], events)
            conn = sqlite3.connect(db)
            try:
                conn.executescript("""
                    INSERT INTO face_persons(person_id,updated_at) VALUES(1,'');
                    INSERT INTO face_embeddings(content_key,bbox_x1,bbox_y1,bbox_x2,bbox_y2,
                        det_score,vec,person_id,updated_at) VALUES('sample',0,0,100,100,.9,x'',1,'');
                    INSERT INTO media_meta(content_key,actor) VALUES('sample','测试演员');
                """)
                code, events = self.invoke(request)
                self.assertEqual(code, 0, events)
                done = events[-1]
                self.assertTrue(done["ok"], events)
                self.assertEqual((done["totalUnnamed"], done["named"], done["skipped"]), (1, 1, 0))
                self.assertEqual(done["details"][0]["personId"], 1)
                self.assertEqual(conn.execute("SELECT name FROM face_persons").fetchone(), ("测试演员",))
            finally:
                conn.close()

    @unittest.skipUnless(Path(sys.executable).is_relative_to(V1) and (V1 / "media_tag_engine.py").is_file(),
                         "requires the sibling media engine")
    def test_real_identification_with_synthetic_frames_preserves_index(self):
        module = V1 / "media_tag_engine.py"
        if "def identify_unknown_media(" not in module.read_text(encoding="utf-8"):
            self.skipTest("legacy engine without video identification")
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            engine = Path(tmp)
            db = engine / "media.sqlite"
            video = engine / "unknown.mp4"
            video.write_bytes(b"fixture")
            (engine / (V1.name + ".pyw")).touch()
            (engine / "media_tag_engine.py").write_text(f"""
import importlib.util, sys
sys.path.insert(0, {str(V1)!r})
spec = importlib.util.spec_from_file_location('actual_media', {str(module)!r})
actual = importlib.util.module_from_spec(spec)
spec.loader.exec_module(actual)
actual._frame_sheet = lambda *args: 'synthetic'
def identify_unknown_media(*args, **kw):
    assert not kw['allow_web']
    return actual.identify_unknown_media(*args, **kw, vlm_fn=lambda *args:
        dict(ocr_code='ABC-123', ocr_title='测试标题', visual_summary='测试画面'))
""", encoding="utf-8")
            conn = sqlite3.connect(db)
            try:
                conn.executescript((ROOT / "src-tauri/src/schema.sql").read_text(encoding="utf-8"))
                conn.execute("INSERT INTO media_meta(content_key,code,actor,title,plot_summary) "
                             "VALUES('another','ABC-123','测试演员','标题','示例剧情')")
                conn.commit()
            finally:
                conn.close()
            before = db.read_bytes()
            code, events = self.invoke(dict(engineDir=tmp, dbPath=str(db),
                                            task=dict(kind="media_identify", paths=[str(video)])))
            self.assertEqual(code, 0, events)
            self.assertTrue(events[-1]["ok"], events)
            item = events[-1]["identifyItems"][0]
            self.assertEqual(item["status"], "matched", events)
            self.assertEqual(item["ocrCode"], "ABC-123")
            self.assertEqual(item["candidates"][0]["plotHint"], "示例剧情")
            self.assertEqual(item["candidates"][0]["confidence"], "high")
            self.assertEqual(db.read_bytes(), before)

    @unittest.skipUnless(Path(sys.executable).is_relative_to(V1) and
                         (V1 / "media_tag_engine.py").is_file(), "requires the sibling v1 environment")
    def test_actual_v1_empty_db(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            db = Path(tmp) / "empty.sqlite"
            db.touch()
            code, events = self.invoke(dict(engineDir=str(V1), dbPath=str(db),
                                            task=dict(kind="auto_tag", roots=[tmp])))
            self.assertEqual(code, 0, events)
            self.assertTrue(events[-1]["ok"], events)
            with sqlite3.connect(db) as conn:
                self.assertEqual(conn.execute("select count(*) from media_tags").fetchone()[0], 0)
            conn.close()


class EngineSource(unittest.TestCase):
    """Which engine runs, and that records stay in engineDir. Synthetic engines only."""

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir=Path(__file__).parent))).resolve()
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("CZKAWKA_ENGINE_DIR", None)
        # A private copy of the bridge beside its own engine directory, as in a release.
        self.bridge = self.root / BRIDGE.name
        shutil.copyfile(BRIDGE, self.bridge)
        self.bundled = self.engine("engine", "bundled", host="host_shim.py")
        self.data = self.root / V1.name
        self.data.mkdir()

    def engine(self, name, label, host=V1.name + ".pyw"):
        directory = self.root / name
        directory.mkdir()
        (directory / host).write_text(f"NAME = {label!r}\nBASE = PRIORITY_FILE = None\n", encoding="utf-8")
        for module in ("face_engine", "smart_intake_engine"):
            (directory / (module + ".py")).write_text("", encoding="utf-8")
        (directory / "media_tag_engine.py").write_text(f"""
def auto_tag_from_embeddings(host, db, *, roots, min_score, report, vocab=None):
    assert host.PRIORITY_FILE.parent == host.BASE
    return dict(summary='|'.join([{label!r}, host.NAME, host.BASE.name, ','.join(vocab or [])]))
""", encoding="utf-8")
        return directory

    def tag(self, data):
        db = self.root / "test.sqlite"
        db.touch()
        request = dict(engineDir=str(data), dbPath=str(db), task=dict(kind="auto_tag"))
        result = subprocess.run([sys.executable, "-B", "-I", self.bridge],
                                input=json.dumps(request).encode(), capture_output=True, timeout=30)
        return json.loads(result.stdout.splitlines()[-1])["summary"]

    def test_bundled_code_with_records_from_the_v1_directory(self):
        # Even a complete v1 directory only contributes its records.
        shutil.rmtree(self.data)
        self.engine(V1.name, "v1")
        records = self.data / "整理记录"
        records.mkdir()
        (records / "自定义标签词库.json").write_text('["词库"]', encoding="utf-8")
        self.assertEqual(self.tag(self.data), f"bundled|bundled|{V1.name}|词库")

    def test_custom_engine_override_and_fallback(self):
        self.assertEqual(self.tag(self.data), f"bundled|bundled|{V1.name}|")
        custom = self.engine("custom", "custom")
        self.assertEqual(self.tag(custom), "custom|custom|custom|")
        # A custom engine without its own host uses the bundled one, bound to the custom records.
        (custom / (V1.name + ".pyw")).unlink()
        self.assertEqual(self.tag(custom), "custom|bundled|custom|")
        with patch.dict(os.environ, CZKAWKA_ENGINE_DIR=str(self.engine("override", "override"))):
            self.assertEqual(self.tag(self.data), f"override|override|{V1.name}|")
            self.assertEqual(self.tag(custom), "override|override|custom|")
        # An incomplete bundle (e.g. a release without the engine resource) falls back to engineDir.
        shutil.rmtree(self.data)
        self.engine(V1.name, "v1")
        (self.bundled / "face_engine.py").unlink()
        self.assertEqual(self.tag(self.data), f"v1|v1|{V1.name}|")

    def test_repository_engine_is_complete_and_headless(self):
        engine = ROOT / "engine"
        tree = ast.parse((engine / "host_shim.py").read_text(encoding="utf-8"))
        names, imports = set(), set()
        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.ClassDef)):
                names.add(node.name)
            elif isinstance(node, ast.Assign):
                names.update(n.id for t in node.targets for n in ast.walk(t) if isinstance(n, ast.Name))
        for node in ast.walk(tree):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                imports.update([getattr(node, "module", None) or "", *(a.name for a in node.names)])
                names.update(a.asname or a.name for a in node.names)
        self.assertFalse([n for n in imports if n.startswith("tkinter") or n == "ImageTk"])
        used = set()
        for path in (BRIDGE, *(engine / f"{m}.py" for m in ("media_tag_engine", "face_engine", "smart_intake_engine"))):
            code = path.read_text(encoding="utf-8")
            used.update(re.findall(r"\bhost\.([A-Za-z_]\w*)", code))
            if path.name == "smart_intake_engine.py":
                used.update(re.findall(r"\bh\.([A-Za-z_]\w*)", code))
        self.assertGreater(len(used), 50)
        # media_tag_engine also calls str.endswith on a URL host.
        self.assertEqual(used - names, {"endswith"})


class RepositoryEngine(unittest.TestCase):
    """The shipped engine code, on temporary files. No host, model, index or network."""

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir=Path(__file__).parent))).resolve()
        self.records = self.root / "整理记录"
        self.records.mkdir()

    def engine(self, code, *args):
        # A child process keeps the engine modules out of the test process.
        code = "import json, sys\nfrom pathlib import Path\nsys.path.insert(0, sys.argv[1])\n" + code
        result = subprocess.run([sys.executable, "-B", "-I", "-X", "utf8", "-c", code, ROOT / "engine", *map(str, args)],
                                capture_output=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))
        return json.loads(result.stdout.splitlines()[-1])

    def intake(self, **task):
        with patch.dict(os.environ):
            os.environ.pop("CZKAWKA_ENGINE_DIR", None)
            result = subprocess.run([sys.executable, "-B", "-I", BRIDGE], capture_output=True, timeout=30,
                                    input=json.dumps(dict(engineDir=str(self.root), task=task)).encode())
        events = [json.loads(line) for line in result.stdout.splitlines()]
        self.assertTrue(events[-1]["ok"], events)
        return [r["description"] for r in events[-1]["state"]["rules"]], events

    def write_rules(self, name, *reasons):
        path = self.records / name
        path.write_text(json.dumps(dict(version=1, rules=[
            dict(match_type="keyword", value=reason, target_query="目标", reason=reason) for reason in reasons]),
            ensure_ascii=False), encoding="utf-8")
        return path

    def test_v1_intake_rules_are_inherited_and_never_written(self):
        legacy = self.write_rules("入库规则.json", "旧甲", "旧乙")
        before, current = legacy.read_bytes(), self.records / "智能入库规则.json"
        rules, events = self.intake(kind="intake_state")
        self.assertEqual(rules, ["旧甲", "旧乙"])
        self.assertFalse(current.exists())
        for left in (["旧乙"], []):
            # Rules the user removed, even all of them, must not come back from the v1 file.
            rid = events[-1]["state"]["rules"][0]["id"]
            self.assertEqual(self.intake(kind="intake_update", removeRuleId=rid)[0], left)
            rules, events = self.intake(kind="intake_state")
            self.assertEqual(rules, left)
            self.assertTrue(current.is_file())
        self.write_rules(current.name, "新规则")
        self.assertEqual(self.intake(kind="intake_state")[0], ["新规则"])
        self.assertEqual(legacy.read_bytes(), before)

    def test_unreadable_v1_rules_do_not_block_intake(self):
        legacy = self.records / "入库规则.json"
        legacy.write_bytes(b"{broken")
        rules, events = self.intake(kind="intake_state")
        self.assertEqual(rules, [])
        self.assertIn("无法读取", events[0]["message"])
        self.assertEqual(legacy.read_bytes(), b"{broken")

    def test_search_keys_accept_a_bom(self):
        path = self.records / "搜索API配置.json"
        for encoding in ("utf-8", "utf-8-sig"):
            path.write_text('{"serper": "fixture-key"}', encoding=encoding)
            self.assertEqual(self.engine("""
import smart_intake_engine
print(json.dumps(smart_intake_engine.load_search_api_keys(sys.argv[2])))
""", path), {"serper": "fixture-key"})

    def subtitles(self, video):
        return self.engine("""
import media_tag_engine as tags
root = Path(sys.argv[2])
video = root / sys.argv[3]
print(json.dumps(dict(found=[p.relative_to(root).as_posix() for p in tags._find_external_subtitles(video)],
                      talk=tags._external_dialogue(video, 500))))
""", self.root, video)

    def test_external_subtitles_match_the_rust_scan(self):
        # Same names as external_tracks_include_subdirs_and_exclude_neighbors in video_attrs/tests.rs.
        subs = self.root / "Subs"
        subs.mkdir()
        expected = ["test.zh.srt", "TEST.ass", "test.简体中文字幕.vtt", "test[中字].sub", "test.chs&eng.idx",
                    "test.cht.forced.sup"]
        for name in (*expected, "test2.srt", "test.trailer.ass", "test.2.srt", "test.txt"):
            (subs / name).touch()
        (self.root / "test.srt").touch()
        found = self.subtitles("Test.mkv")["found"]
        self.assertEqual(sorted(found), sorted(["test.srt", *("Subs/" + name for name in expected)]))

    def test_external_subtitle_folders_and_graphic_tracks(self):
        for i, folder in enumerate(("sub", "Subtitles", "SRT", "字幕", "外挂字幕")):
            (self.root / folder).mkdir()
            (self.root / folder / f"v{i}.sup").touch()
            self.assertEqual(self.subtitles(f"v{i}.mp4")["found"], [f"{folder}/v{i}.sup"])
        # Neither other folders, nested ones, nor a directory with a subtitle name count.
        for folder in ("其他", "字幕/sub", "v9.sub"):
            (self.root / folder).mkdir()
            (self.root / folder / "v9.srt").touch()
        self.assertEqual(self.subtitles("v9.mp4")["found"], [])
        # Graphic tracks are detected but never decoded as dialogue.
        line = "1\n00:00:01,000 --> 00:00:03,000\n{}\n"
        (self.root / "talk.zh.sub").write_text(line.format("图形轨道里的内容"), encoding="utf-8")
        (self.root / "字幕" / "talk.srt").write_text(line.format("我们明天早上再出发"), encoding="utf-8")
        result = self.subtitles("talk.mp4")
        self.assertEqual(result["found"], ["字幕/talk.srt", "talk.zh.sub"])
        self.assertIn("我们明天早上再出发", result["talk"])
        self.assertNotIn("图形轨道", result["talk"])

    def test_manual_faces_fall_back_to_the_data_directory_models(self):
        code = """
import os, types
import face_engine as faces
if faces.np is None or faces.Image is None:
    print('null')
    raise SystemExit
home, base = Path(sys.argv[2]), sys.argv[3] or None
faces._MODEL_HOME = home
faces.mte._checked_file = lambda host, path, kinds: (Path(path), None, faces.mte.IMAGE)
faces._read_image = lambda host, path: faces.Image.new('RGB', (64, 64))
roots = []
def load(model_name, model_root=None, **kw):
    roots.append(str(model_root))
    return types.SimpleNamespace(get=lambda bgr: [])
faces.load_face_analyzer = load
result = faces.extract_face_candidates(None, 'a.png', model_base=base)
assert result['ok'], result
print(json.dumps(roots))
"""
        missing, home = self.root / "离线盘", self.root / "模型盘"
        home.mkdir()
        roots = self.engine(code, missing, self.root)
        if roots is None:
            self.skipTest("requires numpy and pillow")
        self.assertEqual(roots, [str(self.root / "models" / "InsightFace")])
        self.assertEqual(self.engine(code, home, self.root), [str(home / "InsightFace")])
        self.assertEqual(self.engine(code, missing, ""), [str(ROOT / "engine" / "models" / "InsightFace")])

    def test_bridge_passes_the_data_directory_without_an_index(self):
        (self.root / (V1.name + ".pyw")).touch()
        (self.root / "face_engine.py").write_text("""
def extract_face_candidates(host, path, *, model_base):
    return dict(path=str(model_base))
""", encoding="utf-8")
        request = dict(engineDir=str(self.root), task=dict(kind="extract_face_candidates", path="a.mp4"))
        result = subprocess.run([sys.executable, "-B", "-I", BRIDGE], input=json.dumps(request).encode(),
                                capture_output=True, timeout=30)
        done = json.loads(result.stdout.splitlines()[-1])
        self.assertTrue(done["ok"], done)
        self.assertEqual(done["path"], str(self.root))


class Server(unittest.TestCase):
    """The persistent --server protocol, with synthetic engines."""

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir=Path(__file__).parent)))
        self.db = self.root / "test.sqlite"
        self.db.touch()
        self.engine = self.make_engine("first")

    def make_engine(self, name):
        directory = self.root / name
        directory.mkdir()
        (directory / (V1.name + ".pyw")).touch()
        (directory / "media_tag_engine.py").write_text(f"""
import os, subprocess, sys
calls = 0
old_report = None
class Broken(Exception):
    def __str__(self):
        raise RuntimeError('异常信息不可读')
def vlm_tag_files(host, db, paths, *, report):
    global calls, old_report
    calls += 1
    action = paths[0]
    report(action)
    if action == 'broken':
        raise Broken
    if action == 'keep':
        old_report = report
    if action == 'late':
        old_report('迟到的进度')
    if action == 'raise':
        raise RuntimeError('模拟失败')
    if action == 'exit':
        sys.exit('模拟退出')
    if action == 'child':
        # Inherits fds 0 and 1: must see neither the queued requests nor the event stream.
        code = "import sys; print('noise', flush=True); sys.exit(len(sys.stdin.read()))"
        assert subprocess.run([sys.executable, '-c', code]).returncode == 0
        os.write(1, b'noise')
    return dict(summary=f'{name} {{os.getpid()}} {{calls}}')
def normalize_existing_tags(db, *, roots, report, cancel_event):
    return dict(scanned=1)
""", encoding="utf-8")
        return directory

    def request(self, rid, action="ok", engine=None, **kw):
        return dict(requestId=rid, engineDir=str(engine or self.engine), dbPath=str(self.db),
                    task=dict(kind="vlm_tag", paths=[action]), **kw)

    def serve(self, *rows):
        data = b"".join((row if isinstance(row, bytes) else json.dumps(row).encode()) + b"\n" for row in rows)
        result = subprocess.run([sys.executable, "-B", "-I", BRIDGE, "--server"],
                                input=data, capture_output=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        return [json.loads(line) for line in result.stdout.splitlines()]

    def test_reuses_modules_and_answers_before_the_next_request(self):
        proc = subprocess.Popen([sys.executable, "-B", "-I", BRIDGE, "--server"],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.addCleanup(proc.stdout.close)
        self.addCleanup(proc.stdin.close)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.kill)
        guard = threading.Timer(30, proc.kill)
        guard.start()
        self.addCleanup(guard.cancel)
        workers = set()
        for count, rid in enumerate(("a", 2, "丙"), 1):
            proc.stdin.write(json.dumps(self.request(rid)).encode() + b"\n")
            proc.stdin.flush()
            events = []
            while not events or events[-1]["type"] == "progress":
                events.append(json.loads(proc.stdout.readline()))
            self.assertEqual({e["requestId"] for e in events}, {rid})
            self.assertEqual([e["type"] for e in events], ["progress", "progress", "done"])
            # A Windows venv launcher runs the worker as a child, so proc.pid may differ.
            name, pid, calls = events[-1]["summary"].split()
            self.assertEqual((name, calls), ("first", str(count)))
            workers.add(pid)
        self.assertEqual(len(workers), 1)
        proc.stdin.write(b'{"cmd":"shutdown"}\n')
        proc.stdin.flush()
        self.assertEqual(proc.wait(15), 0)
        self.assertEqual(proc.stdout.read(), b"")

    def test_failures_do_not_affect_later_requests(self):
        events = self.serve(self.request(1, "raise"), self.request(2, "exit"), b"{broken", b"[]", b"",
                            b'{"task":{"kind":"vlm_tag"}}', dict(requestId=True), dict(requestId=3, cmd="restart"),
                            dict(requestId=4, task=dict(kind="invalid")), self.request(5))
        ends = [e for e in events if e["type"] != "progress"]
        self.assertEqual([(e["type"], e["requestId"], e["ok"]) for e in ends], [
            ("error", 1, False), ("error", 2, False), ("error", None, False), ("error", None, False),
            ("error", None, False), ("error", None, False), ("error", 3, False), ("error", 4, False),
            ("done", 5, True)])
        self.assertEqual([ends[0]["error"], ends[1]["error"]], ["模拟失败", "模拟退出"])
        self.assertTrue(ends[-1]["summary"].endswith(" 3"))

    def test_malformed_tasks_end_only_their_own_request(self):
        bad = [dict(task=task) for task in ([], "vlm_tag", None, 7)]
        bad += [dict(task=dict(kind=kind)) for kind in ([], ["vlm_tag"], {}, {"a": 1}, None, 7, True)]
        bad += [dict(kind=["vlm_tag"]), {}]
        rows = [dict(row, requestId=i) for i, row in enumerate(bad)]
        events = self.serve(*rows, self.request("ok"))
        ends = [e for e in events if e["type"] != "progress"]
        self.assertEqual([(e["type"], e["requestId"]) for e in ends],
                         [("error", i) for i in range(len(bad))] + [("done", "ok")])
        for event in ends[:-1]:
            self.assertRegex(event["error"], "^(task|kind) 必须是")
        # The one-shot protocol reports the same errors as a normal "done".
        for row in (*bad, []):
            result = subprocess.run([sys.executable, "-B", "-I", BRIDGE], input=json.dumps(row).encode(),
                                    capture_output=True, timeout=30)
            lines = result.stdout.splitlines()
            self.assertEqual((result.returncode, len(lines)), (1, 1), result.stderr)
            self.assertEqual(json.loads(lines[0])["type"], "done")

    def test_last_resort_keeps_the_server_alive(self):
        # process() itself fails while describing this exception.
        events = self.serve(self.request(1, "broken"), self.request(2))
        ends = [e for e in events if e["type"] != "progress"]
        self.assertEqual([(e["type"], e["requestId"]) for e in ends], [("error", 1), ("done", 2)])
        self.assertEqual(ends[0]["error"], "异常信息不可读")

    def test_late_progress_never_reaches_a_later_request(self):
        # A repeated requestId is still another request.
        for later in (2, 1):
            events = self.serve(self.request(1, "keep"), self.request(later, "late"))
            self.assertNotIn("迟到的进度", [e.get("message") for e in events])
            self.assertEqual([(e["requestId"], e["type"]) for e in events],
                             [(rid, kind) for rid in (1, later) for kind in ("progress", "progress", "done")])

    def test_shutdown_ignores_later_input_and_eof_is_clean(self):
        self.assertEqual(self.serve(dict(cmd="shutdown"), self.request(1)), [])
        self.assertEqual(self.serve(), [])
        self.assertEqual(self.serve(self.request(1))[-1]["type"], "done")

    def test_children_cannot_reach_the_protocol_pipes(self):
        events = self.serve(self.request(1, "child"), self.request(2))
        self.assertEqual([(e["requestId"], e["type"]) for e in events],
                         [(1, "progress"), (1, "progress"), (1, "done"), (2, "progress"), (2, "progress"), (2, "done")])

    def test_switches_engines_and_cancels_only_the_marked_request(self):
        second = self.make_engine("second")
        cancel = self.root / "cancel"
        cancel.touch()
        normalize = dict(kind="normalize_tags")
        events = self.serve(self.request(1), self.request(2, engine=second), self.request(3),
                            dict(self.request(4, cancelPath=str(cancel)), task=normalize),
                            dict(self.request(5), task=normalize))
        ends = {e["requestId"]: e for e in events if e["type"] != "progress"}
        self.assertEqual([ends[i]["summary"].split()[0] for i in (1, 2, 3)], ["first", "second", "first"])
        self.assertTrue(ends[4]["cancelled"] and not ends[4]["ok"])
        self.assertTrue(ends[5]["ok"] and not ends[5]["cancelled"])

    def test_events_match_the_one_shot_protocol(self):
        for request in (self.request(1), self.request(1, "raise"),
                        dict(requestId=1, engineDir=str(self.engine), task=dict(kind="avscan_search_frame"))):
            result = subprocess.run([sys.executable, "-B", "-I", BRIDGE], input=json.dumps(request).encode(),
                                    capture_output=True, timeout=30)
            expected = [json.loads(line) for line in result.stdout.splitlines()]
            events = self.serve(request)
            for event in events:
                self.assertEqual(event.pop("requestId"), 1)
            self.assertEqual(events[-1].pop("type"), "error" if result.returncode else "done")
            self.assertEqual(expected[-1].pop("type"), "done")
            for row in (events[-1], expected[-1]):
                row["summary"] = re.sub(r"\d+ ", "", row["summary"])
            self.assertEqual(events, expected)
