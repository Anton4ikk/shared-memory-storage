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


-- Additive migration: safe to reapply schema.sql to an existing database.
-- The live item keeps its stable ID and rowid; each replaced revision is immutable.
CREATE TABLE IF NOT EXISTS item_history (
  id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  edit_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  storage TEXT NOT NULL,
  data BLOB,
  r2_key TEXT,
  created_at TEXT NOT NULL,
  version_at TEXT NOT NULL,
  replaced_at TEXT NOT NULL,
  index_text TEXT NOT NULL,
  PRIMARY KEY (id, revision)
);


CREATE TABLE IF NOT EXISTS item_history_delta (id TEXT NOT NULL, revision INTEGER NOT NULL, patch BLOB, original_bytes INTEGER NOT NULL, index_from_payload INTEGER NOT NULL CHECK(index_from_payload IN (0,1)), PRIMARY KEY(id,revision));
CREATE TABLE IF NOT EXISTS item_forward_delta (id TEXT NOT NULL, revision INTEGER NOT NULL, patch BLOB NOT NULL, PRIMARY KEY(id,revision));

CREATE TABLE IF NOT EXISTS item_deletions (id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, deleted_at TEXT NOT NULL, operation_id TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS item_delete_r2 (id TEXT NOT NULL, r2_key TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY(id,r2_key));

-- Optional manual bootstrap; the Worker also applies these migrations automatically.
CREATE TABLE IF NOT EXISTS sms_schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
INSERT OR IGNORE INTO sms_schema_migrations(version) VALUES (1), (2), (3), (4);
