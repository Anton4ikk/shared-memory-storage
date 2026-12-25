-- Immutable legacy D1 schema from v0.3.0-era commit 84afd1b608664dca19e5db1df5a8e7d5e22d7a71.
-- Do not update it when adding migrations; tests must exercise the old format.
CREATE TABLE IF NOT EXISTS items (
  rowid INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  storage TEXT NOT NULL,
  data BLOB,
  r2_key TEXT,
  created_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS items_search
  USING fts5(name, body, tokenize='unicode61');
