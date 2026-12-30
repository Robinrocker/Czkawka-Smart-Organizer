-- Match media_tag_engine._SCHEMA. The content_* tables belong to v1.
CREATE TABLE IF NOT EXISTS tag_vocab (
    tag TEXT PRIMARY KEY, prompt TEXT NOT NULL, category TEXT, model TEXT,
    dim INTEGER, vec BLOB, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS media_tags (
    content_key TEXT NOT NULL, tag TEXT NOT NULL, source TEXT NOT NULL,
    score REAL DEFAULT 1.0, updated_at TEXT, PRIMARY KEY (content_key, tag, source)
);
CREATE TABLE IF NOT EXISTS media_meta (
    content_key TEXT PRIMARY KEY, rel_path TEXT, full_path TEXT,
    file_type TEXT, code TEXT, actor TEXT, title TEXT, caption TEXT,
    plot_summary TEXT, updated_at TEXT, manual_locked INTEGER NOT NULL DEFAULT 0,
    release_year INTEGER, subtitle_status TEXT NOT NULL DEFAULT '',
    mosaic_status TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_media_tags_tag ON media_tags(tag COLLATE NOCASE, content_key);
CREATE INDEX IF NOT EXISTS idx_media_meta_path ON media_meta(full_path COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_media_meta_code ON media_meta(code);
CREATE VIRTUAL TABLE IF NOT EXISTS media_fts USING fts5(
    content_key UNINDEXED, full_path, code, actor, title, caption, plot_summary,
    tags_text, tokenize='trigram'
);
