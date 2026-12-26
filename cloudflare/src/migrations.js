// Append new, additive migrations in ascending order. Never modify a released version.
const MARKER_SQL = "CREATE TABLE IF NOT EXISTS sms_schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))";
const MIGRATIONS = [
  { version: 1, statements: ["CREATE TABLE IF NOT EXISTS items (\n  rowid INTEGER PRIMARY KEY,\n  id TEXT NOT NULL UNIQUE,\n  name TEXT NOT NULL,\n  media_type TEXT NOT NULL,\n  bytes INTEGER NOT NULL,\n  storage TEXT NOT NULL,\n  data BLOB,\n  r2_key TEXT,\n  created_at TEXT NOT NULL\n)","CREATE VIRTUAL TABLE IF NOT EXISTS items_search\n  USING fts5(name, body, tokenize='unicode61')"] },
  { version: 2, statements: ["CREATE TABLE IF NOT EXISTS item_history (\n  id TEXT NOT NULL,\n  revision INTEGER NOT NULL CHECK (revision >= 1),\n  edit_id TEXT NOT NULL UNIQUE,\n  name TEXT NOT NULL,\n  media_type TEXT NOT NULL,\n  bytes INTEGER NOT NULL,\n  storage TEXT NOT NULL,\n  data BLOB,\n  r2_key TEXT,\n  created_at TEXT NOT NULL,\n  version_at TEXT NOT NULL,\n  replaced_at TEXT NOT NULL,\n  index_text TEXT NOT NULL,\n  PRIMARY KEY (id, revision)\n)"] },
  { version: 3, statements: ["CREATE TABLE IF NOT EXISTS item_history_delta (id TEXT NOT NULL, revision INTEGER NOT NULL, patch BLOB, original_bytes INTEGER NOT NULL, index_from_payload INTEGER NOT NULL CHECK(index_from_payload IN (0,1)), PRIMARY KEY(id,revision))","CREATE TABLE IF NOT EXISTS item_forward_delta (id TEXT NOT NULL, revision INTEGER NOT NULL, patch BLOB NOT NULL, PRIMARY KEY(id,revision))"] },
  { version: 4, statements: ["CREATE TABLE IF NOT EXISTS item_deletions (id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, deleted_at TEXT NOT NULL, operation_id TEXT NOT NULL UNIQUE)","CREATE TABLE IF NOT EXISTS item_delete_r2 (id TEXT NOT NULL, r2_key TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY(id,r2_key))"] },
];
const LATEST_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

// Cache only completed success (a boolean) per binding. Never share request I/O
// or an in-flight D1 promise across Worker requests. Cold requests may race;
// the database serializes idempotent DDL + marker insertion in one batch.
const ready = new WeakSet();
const TABLES = [
  { version: 1, name: "items", columns: ["rowid", "id", "name", "media_type", "bytes", "storage", "data", "r2_key", "created_at"], pk: ["rowid"] },
  { version: 1, name: "items_search", columns: ["name", "body"], pk: [] },
  { version: 2, name: "item_history", columns: ["id", "revision", "edit_id", "name", "media_type", "bytes", "storage", "data", "r2_key", "created_at", "version_at", "replaced_at", "index_text"], pk: ["id", "revision"] },
  { version: 3, name: "item_forward_delta", columns: ["id","revision","patch"], pk: ["id","revision"] },
  { version: 3, name: "item_history_delta", columns: ["id","revision","patch","original_bytes","index_from_payload"], pk: ["id","revision"] },
  { version: 4, name: "item_deletions", columns: ["id","revision","deleted_at","operation_id"], pk: ["id"] },
  { version: 4, name: "item_delete_r2", columns: ["id","r2_key","bytes"], pk: ["id","r2_key"] },
];

async function validateExistingTables(db, version) {
  // A manually created partial/incompatible table must not be silently marked
  // as migrated. PRAGMA table_info is supported by D1's SQL interface.
  for (const table of TABLES) {
    const { results = [] } = await db.prepare(`PRAGMA table_info('${table.name}')`).all();
    if (!results.length && version < table.version) continue;
    const pk = results.filter(row => row.pk > 0).sort((a, b) => a.pk - b.pk).map(row => row.name);
    if (!table.columns.every(name => results.some(row => row.name === name)) ||
        pk.join(",") !== table.pk.join(",")) throw new Error("Incompatible storage schema.");
  }
}

export async function ensureSchema(db) {
  try {
    if (ready.has(db)) return;
    let version = 0;
    try {
      const row = await db.prepare("SELECT COALESCE(MAX(version), 0) AS version, COUNT(*) AS count, MIN(version) AS min_version FROM sms_schema_migrations").first();
      version = Number(row.version);
      if (!Number.isSafeInteger(version) || version < 0 || version > LATEST_VERSION || Number(row.count) !== version || (version > 0 && Number(row.min_version) !== 1)) {
        throw new Error("Unsupported migration state.");
      }
    } catch (error) {
      // The old schema has no marker. No other error is treated as absence.
      if (!/no such table:\s*(?:main\.)?sms_schema_migrations\b/i.test(String(error))) throw error;
      version = 0;
    }
    await validateExistingTables(db, version);
    if (version < LATEST_VERSION) {
      const statements = [db.prepare(MARKER_SQL)];
      for (const migration of MIGRATIONS) {
        if (migration.version <= version) continue;
        statements.push(...migration.statements.map(sql => db.prepare(sql)));
        statements.push(db.prepare("INSERT OR IGNORE INTO sms_schema_migrations(version) VALUES (?)").bind(migration.version));
      }
      const result = await db.batch(statements);
      if (!Array.isArray(result) || result.length !== statements.length || result.some(item => item.success !== true)) {
        throw new Error("Migration batch did not confirm success.");
      }
    }
    ready.add(db);
  } catch {
    // Don't cache failure or expose provider internals; retry next valid call.
    throw new Error("Storage schema upgrade unavailable. Retry later; if this persists, check the D1 binding, quotas and schema version in the owner dashboard.");
  }
}
