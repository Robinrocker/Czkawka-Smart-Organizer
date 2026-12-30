"""Synthetic indexes only. No host, model, GUI or production paths."""
from contextlib import closing
import importlib.util
from pathlib import Path
import sqlite3
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("bridge", HERE.parents[1] / "sidecar_bridge.py")
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


class IndexPaths(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir=HERE)))
        self.db = self.root / "index.sqlite"
        self.src = self.root / "old" / "源影片.mp4"
        self.dst = self.root / "新影片.mp4"
        self.dst.write_bytes(b"clip")
        self.move = [(self.src, self.dst, None)]

    def test_missing_and_unrelated_indexes_are_untouched(self):
        self.assertIn("未找到", bridge.sync_index_paths(self.db, self.move))
        self.assertFalse(self.db.exists())
        with closing(sqlite3.connect(self.db)) as c:
            c.execute("CREATE TABLE files(path TEXT)")
            c.execute("INSERT INTO files VALUES(?)", (str(self.src),))
            c.commit()
        before = self.db.read_bytes()
        self.assertIn("无法识别", bridge.sync_index_paths(self.db, self.move))
        self.assertEqual(self.db.read_bytes(), before)

    def test_atomic_move_replay_and_fts_tokens(self):
        with closing(sqlite3.connect(self.db)) as c:
            c.executescript((HERE.parent / "src/schema.sql").read_text(encoding="utf-8"))
            c.executescript("""
                CREATE TABLE content_files(path_key TEXT PRIMARY KEY,path TEXT,content_key TEXT,size INTEGER);
                CREATE TABLE embeddings(path_key TEXT PRIMARY KEY,path TEXT,vec BLOB);
                CREATE TABLE files(path TEXT,content_key TEXT);
                CREATE TABLE media_files(full_path TEXT,content_key TEXT);
                CREATE TABLE media_search_fts(content_key TEXT,full_path TEXT);
                CREATE TRIGGER broken BEFORE UPDATE ON media_search_fts BEGIN SELECT RAISE(ABORT,'fail'); END;
            """)
            src, dst = str(self.src), str(self.dst)
            c.execute("INSERT INTO content_files VALUES(?,?,'k',0)", (src.casefold(), src))
            c.execute("INSERT INTO embeddings VALUES(?,?,X'01')", (src.casefold(), src))
            c.execute("INSERT INTO files VALUES(?,'k')", (src.upper(),))
            c.execute("INSERT INTO media_files VALUES(?,'k')", (self.src.as_posix(),))
            c.execute("INSERT INTO media_meta(content_key,full_path) VALUES('k',?)", (src,))
            for table in ("media_fts", "media_search_fts"):
                c.execute(f"INSERT INTO {table}(content_key,full_path) VALUES('k',?)", (src,))
            c.commit()
            self.assertIn("同步失败", bridge.sync_index_paths(self.db, self.move))
            self.assertEqual(c.execute("SELECT path FROM content_files").fetchone(), (src,))
            self.assertEqual(c.execute("SELECT full_path FROM media_meta").fetchone(), (src,))
            c.execute("DROP TRIGGER broken")
            for _ in range(2):
                self.assertEqual(bridge.sync_index_paths(self.db, self.move), "")
                for table in ("media_files", "media_meta", "media_fts", "media_search_fts"):
                    self.assertEqual(c.execute(f"SELECT full_path FROM {table}").fetchall(), [(dst,)])
                self.assertEqual(c.execute("SELECT path FROM files").fetchall(), [(dst,)])
                self.assertEqual(c.execute("SELECT path_key,path,size FROM content_files").fetchall(),
                                 [(dst.casefold(), dst, 4)])
                self.assertEqual(c.execute("SELECT path_key,path,vec FROM embeddings").fetchall(),
                                 [(dst.casefold(), dst, bytes([1]))])
                self.assertEqual(c.execute("SELECT content_key FROM media_fts WHERE media_fts MATCH '新影片'").fetchall(),
                                 [("k",)])
                self.assertFalse(c.execute("SELECT 1 FROM media_fts WHERE media_fts MATCH '源影片'").fetchone())

    def test_quarantine_and_restore_when_only_original_was_indexed(self):
        with closing(sqlite3.connect(self.db)) as c:
            c.execute("CREATE TABLE content_files(path TEXT, content_key TEXT)")
            c.execute("INSERT INTO content_files VALUES(?,'k')", (str(self.src),))
            c.commit()
            change = [(self.src, self.dst, self.root / "box")]
            for _ in range(2):
                self.assertEqual(bridge.sync_index_paths(self.db, change), "")
                self.assertEqual(c.execute("SELECT path FROM content_files").fetchall(), [(str(self.dst),)])
            self.src.parent.mkdir()
            self.src.write_bytes(b"clip")
            for _ in range(2):
                self.assertEqual(bridge.sync_index_paths(self.db, change, restore=True), "")
                self.assertCountEqual(c.execute("SELECT path,content_key FROM content_files").fetchall(),
                                      [(str(p), "k") for p in (self.src, self.dst)])
