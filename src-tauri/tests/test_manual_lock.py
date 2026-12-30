"""Regression tests for manual edits during v1 enrichment, with synthetic media only."""
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
with patch.object(sys, "path", [str(HERE.parents[2] / "20261220_Czkawka整理助手_v1"), *sys.path]):
    import media_tag_engine as engine


class ManualLock(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory(dir=HERE)))
        self.db = root / "test.sqlite"
        self.video = root / "ABC-123.mp4"
        self.video.write_bytes(b"synthetic")
        self.video.with_suffix(".nfo").write_text(
            "<movie><actor><name>新演员</name></actor><plot>新剧情</plot><tag>悬疑</tag></movie>", encoding="utf-8")
        engine.init_tag_db(self.db)
        self.conn = self.enterContext(closing(sqlite3.connect(self.db)))
        self.key = engine._file_key(None, self.conn, self.video, self.video.stat())
        with self.conn:
            self.conn.execute("ALTER TABLE media_meta DROP COLUMN manual_locked")
            self.conn.execute("INSERT INTO media_meta(content_key,actor,caption,plot_summary,full_path)"
                              " VALUES (?,'原演员','原描述','',?)", (self.key, str(self.video)))
        engine.init_tag_db(self.db)
        engine.init_tag_db(self.db)
        self.assertEqual(self.row(), ("原演员", "原描述", "", 0))

    def row(self):
        return self.conn.execute("SELECT actor,caption,plot_summary,manual_locked FROM media_meta "
                                 "WHERE content_key=?", (self.key,)).fetchone()

    def test_skips_nfo_and_vlm_unless_forced(self):
        with self.conn:
            self.conn.execute("UPDATE media_meta SET manual_locked=1")
        args = None, self.db, [self.video]
        self.assertEqual(engine.enrich_plot_metadata(*args, allow_web=False)["cached"], 1)
        with patch.object(engine, "_image_data_url", return_value="fixture") as prepare:
            self.assertEqual(engine.vlm_tag_files(*args)["skipped"], 1)
            prepare.assert_not_called()
            self.assertEqual(self.row(), ("原演员", "原描述", "", 1))
            self.assertEqual(engine.enrich_plot_metadata(*args, allow_web=False, force=True)["cached"], 1)
            self.assertEqual(self.row(), ("原演员", "原描述", "", 1))
            with self.conn:
                self.conn.execute("UPDATE media_meta SET manual_locked=0")
            self.assertEqual(engine.enrich_plot_metadata(*args, allow_web=False, force=True)["enriched"], 1)
            result = engine.vlm_tag_files(*args, force=True, vlm_fn=lambda *_: dict(caption="新描述"))
            self.assertEqual(result["tagged"], 1)
            self.assertEqual(self.row(), ("新演员", "新描述", "新剧情", 0))

    @patch.object(engine, "_image_data_url", return_value="fixture")
    def test_rechecks_lock_after_inference_and_fingerprint_migration(self, _prepare):
        def edit_during_inference(*_):
            with self.conn:
                self.conn.execute("UPDATE media_meta SET manual_locked=1,caption=''")
            return dict(caption="模型结果")

        args = None, self.db, [self.video]
        self.assertEqual(engine.vlm_tag_files(*args, vlm_fn=edit_during_inference)["skipped"], 1)
        self.assertEqual(self.row(), ("原演员", "", "", 1))
        with self.conn:
            legacy = engine._fingerprint(self.video, self.video.stat())
            self.conn.execute("UPDATE media_meta SET content_key=?", (legacy,))
        self.assertEqual(engine.vlm_tag_files(*args, vlm_fn=lambda *_: dict(caption="模型结果"))["skipped"], 1)
        self.assertEqual(self.row(), ("原演员", "", "", 1))

