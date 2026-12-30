"""Windows v1 engine integration. Only model responses are synthetic, no GUI or network."""
import contextlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

TESTS = Path(__file__).resolve().parent
ROOT = TESTS.parents[1]
BRIDGE = ROOT / "sidecar_bridge.py"
V1 = ROOT.parent / "20261220_Czkawka整理助手_v1"
HOST = V1 / (V1.name + ".pyw")
ENGINE = V1 / "smart_intake_engine.py"


def fixture(base):
    assert base.is_relative_to(TESTS) and base != TESTS
    source, target = base / "样本" / "来源", base / "样本" / "分类"
    source.mkdir(parents=True)
    for name in ("张爱", "其他"):
        (target / name).mkdir(parents=True)
    for name in ("alpha.jpg", "beta.jpg", "gamma.jpg"):
        (source / name).write_bytes(name.encode())
    (base / "整理记录").mkdir()
    (base / ENGINE.name).write_text(f"""
from pathlib import Path
exec(compile(Path({str(ENGINE)!r}).read_bytes(), {str(ENGINE)!r}, 'exec'))
real_refine = refine_intake_with_chat
def refine_intake_with_chat(*args, **kw):
    if args[3] == '模拟中止':
        assert kw['check_hardsub'] and kw['allow_web']
        assert kw['web_sources'] == ('serper','tavily')
        assert kw['code_map']['ABC-123']['actor'] == '示例'
        assert kw['subtitle_cache']['old']['saved']
        kw['subtitle_cache']['new'] = dict(saved=True)
        kw['cancel_event'].set()
        return dict(cancelled=True, subtitle_cache_dirty=True, reply='已取消')
    return real_refine(*args, **kw)
""", encoding="utf-8")
    (base / HOST.name).write_text(f"""
from contextlib import nullcontext
from pathlib import Path
exec(compile(Path({str(HOST)!r}).read_bytes(), {str(HOST)!r}, 'exec'))
_TEST_ROOT = BASE / '样本'
local_embed_session = lambda **kw: nullcontext(('embed',''))
embed_text_local = lambda *args: [1., 0.]
prepare_image_for_embed = lambda path: (b'',)
prepare_video_for_embed = prepare_image_for_embed
embed_image_local = lambda *args: array.array('f',[1.] + [0.] * (EMBED_DIM - 1))
def local_ai_session(**kw):
    assert not (BASE / 'qwen-running').exists(), 'Qwen4 must be released before Chat4B'
    return nullcontext(('chat',''))
class ManagedQwen4Session:
    def ensure_started(self, **kw):
        (BASE / 'qwen-running').touch()
        return 'advisor', '', 'qwen4'
    def stop(self):
        (BASE / 'qwen-running').unlink(missing_ok=True)
def ai_http_json(url, payload, **kw):
    data = json.loads(payload['messages'][1]['content'])
    if 'candidates' in data:
        response = dict(target_index=1, confidence='low', reason='待复核')
    elif data.get('message') == '重分':
        assert payload['model'] == 'qwen4'
        response = dict(reclassify='all')
    else:
        response = dict(reply='请确认', select_action='select_matched',
                        rules=[dict(match_type='keyword', value='alpha', target_query='其他')])
        if data.get('message') == '组合':
            response['strategy'] = dict(extract_entity=False,
                fallbacks=[dict(match_keywords=['alpha','beta'], target_query='张爱')])
    return dict(choices=[dict(message=dict(content=json.dumps(response)))])
""", encoding="utf-8")
    db = base / "fixture.sqlite"
    with contextlib.closing(sqlite3.connect(db)) as con:
        con.executescript("""
        CREATE TABLE face_persons(person_id INTEGER PRIMARY KEY, name TEXT, merged_into INTEGER);
        INSERT INTO face_persons VALUES (1,'張愛',NULL),(2,'李华',NULL),(3,'',NULL),(4,'旧名',1);
        CREATE TABLE media_faces(path TEXT, person_id INTEGER);
        CREATE TABLE face_embeddings(content_key TEXT, person_id INTEGER);
        CREATE TABLE content_files(path TEXT, content_key TEXT);
        INSERT INTO face_embeddings VALUES ('key',2);
        """)
        con.executemany("INSERT INTO media_faces VALUES (?,?)", [
            (str(source / "alpha.jpg"), 1), (str(source / "alpha.jpg"), 4),
            (str(source / "gamma.jpg"), 3)])
        con.execute("INSERT INTO content_files VALUES (?,?)", (str(source / "beta.jpg"), "key"))
        con.commit()
    return source, target, db


class IntakeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=TESTS)
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.source, self.target, self.db = fixture(self.base)
        self.records = self.base / "整理记录"
        self.session = self.records / "v2_intake_session.json"
        self.marker = self.base / "cancel"

    def call(self, kind, *, success=True, **task):
        request = dict(engineDir=str(self.base), dbPath=str(self.db), cancelPath=str(self.marker),
                       task=dict(kind="intake_" + kind, **task))
        proc = subprocess.run([sys.executable, "-I", "-B", BRIDGE], input=json.dumps(request).encode(),
                              capture_output=True, timeout=30)
        events = [json.loads(line) for line in proc.stdout.splitlines()]
        self.assertTrue(events, proc.stderr)
        self.assertEqual(events[-1]["type"], "done")
        self.assertTrue(all(e["type"] == "progress" for e in events[:-1]))
        self.progress = [e["message"] for e in events[:-1]]
        result = events[-1]
        self.assertEqual(result["ok"], success, result)
        return result

    def plan(self, **kw):
        return self.call("plan", sourceRoot=str(self.source), targetRoot=str(self.target), **kw)["state"]

    def assign(self, pid, path, create=False, **kw):
        return self.call("update", reassign=dict(ids=[pid], targetDir=str(path), createDir=create), **kw)

    def test_faces_read_only_and_manual_priority(self):
        self.assertFalse(self.call("state")["state"]["hasSession"])
        before = self.db.read_bytes()
        state = self.plan()
        self.assertTrue(self.progress)
        self.assertFalse(any("跳过内容编码" in msg for msg in self.progress), self.progress)
        self.assertEqual(state["faceLinkedCount"], 1)
        a, b, c = state["plans"]
        self.assertEqual((a["confidence"], a["targetRel"], a["faceActor"]), ("high", "张爱", "張愛"))
        self.assertIn("人脸库识别命中：張愛", a["reason"])
        self.assertEqual((b["faceActor"], b["targetDir"]), ("李华", ""))
        self.assertFalse(c.get("faceActor"))
        self.assertEqual(state, self.call("state")["state"])
        self.assertEqual(self.db.read_bytes(), before)
        self.assertFalse(self.plan(useFaceLink=False)["plans"][0].get("faceActor"))
        self.assign(a["id"], self.target / "其他")
        updated = self.plan()["plans"][0]
        self.assertEqual((updated["confidence"], updated["targetRel"]), ("manual", "其他"))
        self.assertTrue(updated["selected"] and updated["manual"])

    def test_live_face_link_uses_index_first_and_reuses_one_analyzer(self):
        videos = ("已扫描.mp4", "ABC-123.mp4", "无名.MKV", "现场.mp4", "多人.mp4", "坏视频.mp4")
        for name in videos:
            (self.source / name).write_bytes(name.encode())
        with contextlib.closing(sqlite3.connect(self.db)) as conn:
            conn.execute("INSERT INTO face_embeddings VALUES ('scanned',1)")
            conn.execute("INSERT INTO content_files VALUES (?, 'scanned')", (str(self.source / videos[0]),))
            conn.commit()
        (self.base / "face_engine.py").write_text("""
model = object()
def load_face_analyzer(*, db_path):
    (db_path.parent / 'loaded').touch(exist_ok=False)
    return model
def identify_file_actors(host, db_path, file_path, *, analyzer, cancel_event):
    assert host and analyzer is model and not cancel_event.is_set()
    (db_path.parent / ('called-' + file_path.name)).touch()
    if file_path.stem == '坏视频':
        raise ValueError('decode')
    return ['張愛', '李华'] if file_path.stem == '多人' else ['張愛']
""", encoding="utf-8")
        before = self.db.read_bytes()
        self.plan(useFaceLink=False)
        self.assertFalse((self.base / "loaded").exists())
        state = self.plan(useFaceLink=True)
        items = {p["name"]: p for p in state["plans"]}
        self.assertEqual({p.name[7:] for p in self.base.glob("called-*")}, set(videos[2:]))
        self.assertEqual(items[videos[0]]["reason"], "人脸库识别命中：張愛")
        for name in videos[2:4]:
            item = items[name]
            self.assertEqual((item["targetRel"], item["faceActor"], item["confidence"]), ("张爱", "張愛", "high"))
            self.assertEqual(item["reason"], "人脸现场识别命中：張愛")
            self.assertFalse(item["selected"])
        for name in (videos[1], *videos[4:]):
            self.assertFalse(items[name]["targetDir"])
        self.assertEqual(state["faceLinkedCount"], 4)
        self.assertEqual(self.call("state")["state"], state)
        self.assertEqual(self.db.read_bytes(), before)

    def test_live_face_upgrades_uncertain_targets_only(self):
        videos = ("中", "低", "待复核", "未识别", "多人", "人工", "规则", "高", "ABC-123")
        for name in videos:
            (self.source / (name + ".mp4")).write_bytes(name.encode())
        with (self.base / ENGINE.name).open("a", encoding="utf-8") as script:
            script.write("""
real_plan = plan_smart_intake
def plan_smart_intake(host, source, target, **kwargs):
    result = real_plan(host, source, target, **kwargs)
    for p in result['plans']:
        if p['item_path'].suffix != '.mp4':
            continue
        name = p['item_path'].stem
        conf = {'规则':'高', '高':'高', '低':'低', '待复核':'待复核'}.get(name, '中')
        origin = {'规则':'rule', '人工':'manual'}.get(name, 'ai')
        p.update(target_path=target / '其他', confidence=conf, origin=origin, reason='原建议',
                 status=STATUS_REVIEW if name == '待复核' else STATUS_AI, selected=True)
    return result
""")
        (self.base / "face_engine.py").write_text("""
def load_face_analyzer():
    return object()
def identify_file_actors(db_path, file_path, **kwargs):
    (db_path.parent / ('called-' + file_path.stem)).touch()
    return {'未识别': [], '多人': ['張愛', '李华']}.get(file_path.stem, ['張愛'])
""", encoding="utf-8")
        state = self.plan()
        items = {Path(p["name"]).stem: p for p in state["plans"]}
        self.assertEqual({p.name[7:] for p in self.base.glob("called-*")}, set(videos[:5]))
        for name in videos[:3]:
            p = items[name]
            self.assertEqual((p["targetRel"], p["confidence"], p["reason"], p["selected"]),
                             ("张爱", "high", "人脸现场识别命中：張愛", False))
        for name in videos[3:]:
            p = items[name]
            self.assertEqual((p["targetRel"], p["reason"], p["selected"]), ("其他", "原建议", True), name)
        self.assertEqual(items["人工"]["confidence"], "manual")

    def test_live_face_cancellation_keeps_previous_session(self):
        self.plan()
        previous = self.session.read_bytes()
        for name in ("一.mp4", "二.mp4"):
            (self.source / name).write_bytes(name.encode())
        (self.base / "face_engine.py").write_text("""
def load_face_analyzer():
    return object()
def identify_file_actors(host, db_path, video_path, *, analyzer, cancel_event):
    (db_path.parent / ('called-' + video_path.name)).touch()
    cancel_event.set()
    return ['張愛']
""", encoding="utf-8")
        result = self.call("plan", sourceRoot=str(self.source), targetRoot=str(self.target),
                           useFaceLink=True, success=False)
        self.assertTrue(result["cancelled"])
        self.assertEqual(len(list(self.base.glob("called-*"))), 1)
        self.assertEqual(self.session.read_bytes(), previous)

    def test_live_face_limit_missing_model_and_no_active_names(self):
        for i in range(42):
            (self.source / f"无名{i}.mp4").write_bytes(str(i).encode())
        module = self.base / "face_engine.py"
        module.write_text("""
def load_face_analyzer():
    return object()
def identify_file_actors(db, path, *, analyzer):
    return ['張愛']
""", encoding="utf-8")
        state = self.plan()
        self.assertEqual(sum(p["reason"].startswith("人脸现场") for p in state["plans"]), 40)
        module.write_text("""
def load_face_analyzer(db_path):
    (db_path.parent / 'attempted').touch()
    raise OSError("model unavailable")
def identify_file_actors(*args, **kw):
    raise AssertionError()
""", encoding="utf-8")
        self.assertEqual(self.plan()["faceLinkedCount"], 1)
        self.assertTrue((self.base / "attempted").exists())
        with contextlib.closing(sqlite3.connect(self.db)) as conn:
            conn.execute("UPDATE face_persons SET name='' WHERE merged_into IS NULL")
            conn.commit()
        module.write_text("from pathlib import Path\nPath(__file__).with_name('imported').touch()", encoding="utf-8")
        self.assertEqual(self.plan()["faceLinkedCount"], 0)
        self.assertFalse((self.base / "imported").exists())

    def test_folder_manifest_named_by_content_key_and_metadata(self):
        group = self.source / "合辑"
        group.mkdir()
        photo = group / "one.jpg"
        photo.write_bytes(b"photo")
        (group / "two.jpg").write_bytes(b"second")
        with contextlib.closing(sqlite3.connect(self.db)) as conn:
            conn.execute("CREATE TABLE media_meta(content_key TEXT PRIMARY KEY, full_path TEXT)")
            conn.execute("INSERT INTO media_meta VALUES ('nested',?)", (str(photo),))
            conn.execute("INSERT INTO face_embeddings VALUES ('nested',1)")
            conn.commit()
        item, = self.plan(mode="folders")["plans"]
        self.assertEqual((item["isDir"], item["fileCount"], item["targetRel"]), (True, 2, "张爱"))
        self.call("update", toggleIds=[dict(id=item["id"], selected=True)])
        self.assertEqual(self.call("exec")["moved"], 1)
        self.assertEqual((self.target / "张爱" / "合辑" / "one.jpg").read_bytes(), b"photo")
        with contextlib.closing(sqlite3.connect(self.db)) as conn:
            self.assertEqual(conn.execute("SELECT full_path FROM media_meta").fetchone(),
                             (str(self.target / "张爱" / "合辑" / "one.jpg"),))

    def test_sync_failure_warns_without_undoing_committed_move(self):
        b = self.plan()["plans"][1]
        folder = self.target / "其他"
        self.assign(b["id"], folder)
        with contextlib.closing(sqlite3.connect(self.db)) as c:
            c.execute("CREATE TRIGGER fail BEFORE UPDATE ON content_files BEGIN SELECT RAISE(ABORT,'blocked'); END")
        result = self.call("exec")
        self.assertEqual(result["moved"], 1)
        self.assertIn("同步失败", result["summary"])
        self.assertTrue((folder / b["name"]).is_file())
        self.assertFalse(Path(b["sourcePath"]).exists())

    def test_manual_override_requires_explicit_flag(self):
        a = self.plan()["plans"][0]
        self.call("chat", message="改派")
        self.assign(a["id"], self.target / "张爱")
        self.assertTrue(self.call("apply")["state"]["plans"][0]["manual"])
        self.call("chat", message="改派")
        updated = self.call("apply", overwriteManual=True)["state"]["plans"][0]
        self.assertFalse(updated["manual"])
        self.assertEqual(updated["targetRel"], "其他")

    def test_new_path_rejection_and_execution(self):
        a, b, c = self.plan()["plans"]
        before = self.session.read_bytes()
        for bad in ("../越界", r"目录\..\其他", self.target, self.base / "越界", "NUL", "[新建] ../越界"):
            self.assign(a["id"], bad, True, success=False)
        self.assertEqual(self.session.read_bytes(), before)
        folder = self.target / "新组" / "新分类"
        manual = self.assign(b["id"], "[新建] 新组/新分类", True)["state"]["plans"][1]
        self.assertTrue(manual["createDir"] and manual["selected"] and manual["manual"])
        self.assertFalse(folder.exists())
        self.call("update", toggleIds=[dict(id=a["id"], selected=True)])
        self.call("update", toggleIds=[dict(id=a["id"], selected=False)])
        result = self.call("exec")
        self.assertTrue(any("入库 1/1" in line for line in self.progress))
        self.assertEqual((result["moved"], result["failed"], result["skipped"]), (1, 0, 0))
        self.assertEqual(result["state"]["categories"][-1]["count"], 1)
        self.assertEqual(result["createdDirs"], ["新组", "新组/新分类"])
        self.assertTrue(Path(result["logPath"]).is_relative_to(self.records))
        self.assertTrue(Path(result["logPath"]).is_file())
        self.assertEqual((folder / b["name"]).read_bytes(), b"beta.jpg")
        with contextlib.closing(sqlite3.connect(self.db)) as conn:
            self.assertEqual(conn.execute("SELECT path FROM content_files").fetchone(), (str(folder / b["name"]),))
        self.assertFalse(Path(b["sourcePath"]).exists())
        self.assertTrue(all(Path(p["sourcePath"]).exists() for p in (a, c)))
        self.assertEqual(result["state"]["plans"], [a, c])
        self.assertEqual(self.call("state")["state"], result["state"])

    def test_chat_pending_and_rule_lifecycle(self):
        self.plan()
        result = self.call("chat", message="组合", advisorModel="chat4b")
        self.assertTrue(result["state"]["hasPending"])
        self.assertTrue(result["pendingSummary"])
        self.assertEqual(result["state"]["rules"], [])
        self.assertEqual([m["role"] for m in result["state"]["chatHistory"]], ["user", "assistant"])
        state = self.call("apply")["state"]
        self.assertFalse(state["hasPending"])
        self.assertEqual(state["chatHistory"][-1]["role"], "system")
        self.assertEqual([p["targetRel"] for p in state["plans"][:2]], ["其他", "张爱"])
        self.assertTrue(state["plans"][0]["selected"])
        rule, = state["rules"]
        self.assertEqual(rule["ruleType"], "keyword")
        self.assertEqual(self.plan()["plans"][0]["targetRel"], "其他")
        reset = self.call("reset")["state"]
        self.assertFalse(reset["hasSession"] or self.session.exists())
        self.assertEqual(reset["rules"], [rule])
        self.call("update", removeRuleId=rule["id"])
        self.assertFalse(self.call("state")["state"]["rules"])
        self.assertEqual(self.plan()["plans"][0]["targetRel"], "张爱")

    def test_chat_confirmation_and_immediate(self):
        self.plan()
        self.call("chat", message="改派")
        result = self.call("chat", message="应用", advisorModel="qwen4")
        self.assertEqual(result["appliedRulesCount"], 1)
        self.assertFalse(result["state"]["hasPending"])
        self.call("update", removeRuleId=result["state"]["rules"][0]["id"])
        result = self.call("chat", message="改派", applyImmediately=True)
        self.assertEqual(len(result["state"]["rules"]), 1)
        self.assertEqual(result["appliedRulesCount"], 1)
        self.assertFalse(result["state"]["hasPending"])

    def test_qwen_release_and_cancelled_subtitle_cache(self):
        self.plan()
        result = self.call("chat", message="重分", advisorModel="qwen4")
        self.assertFalse((self.base / "qwen-running").exists())
        self.assertIn("尝试 3 项", result["reply"])
        for name, data in [("字幕检测缓存", {"items": {"old": {"saved": True}}}),
                           ("番号演员映射", {"ABC-123": "示例"}),
                           ("搜索API配置", {"tavily": "fixture-B", "serper": "fixture-A"})]:
            (self.records / (name + ".json")).write_text(json.dumps(data), encoding="utf-8")
        before = self.session.read_bytes()
        result = self.call("chat", message="模拟中止", allowWeb=True, checkHardsub=True, success=False)
        self.assertTrue(result["cancelled"])
        cache = json.loads((self.records / "字幕检测缓存.json").read_text(encoding="utf-8"))
        self.assertTrue(cache["items"]["new"]["saved"])
        self.assertEqual(before, self.session.read_bytes())

    def test_cancel_and_changed_source(self):
        a = self.plan()["plans"][0]
        self.call("update", toggleIds=[dict(id=a["id"], selected=True)])
        self.marker.touch()
        self.call(
            "plan", sourceRoot=str(self.source), targetRoot=str(self.target), success=False)
        result = self.call("exec", success=False)
        self.assertTrue(result["cancelled"] and result["state"]["plans"][0]["selected"])
        self.assertEqual(result["skipped"], 1)
        self.marker.unlink()
        Path(a["sourcePath"]).write_bytes(b"changed")
        result = self.call("exec", success=False)
        self.assertEqual((result["failed"], result["moved"]), (1, 0))
        self.assertEqual(result["errors"][0]["source"], a["sourcePath"])
        self.assertIn("变化", result["errors"][0]["error"])
        self.assertEqual(Path(a["sourcePath"]).read_bytes(), b"changed")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "fixture":
        fixture(Path(sys.argv[2]))
    else:
        unittest.main()
