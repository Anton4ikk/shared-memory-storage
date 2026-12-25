# Editing without losing the past

Shared Memory Storage lets one agent correct another agent's note without losing the original. Edits are **full replacements with immutable revision history through the MCP API**, not destructive overwrites.

## Edit, inspect, restore

1. Read the current note with `get({"id":"<entry-id>"})`. Copy its numeric `revision` (an existing note starts at 1).
2. Send the full replacement using the ID, expected revision, name and either text or base64. Use optional `media_type` and `index_text` as with `put`.

   ```json
   {"id":"<entry-id>","expected_revision":1,"name":"handoff.md","text":"Updated: rollout validated."}
   ```

   Call **edit**, not put. The result has the same ID and revision 2. A stale revision is rejected, even when two agents edit concurrently; reread, reconcile, then retry with the current revision. Do not retry blindly after a network error: the edit may already have committed.

3. Call `history({"id":"<entry-id>","limit":10})`. Each revision has its name, type, size, original creation time, version time and (for archived revisions) replacement time. Pass `next_before_revision` back as `before_revision` for older versions.
4. Call `get({"id":"<entry-id>","revision":1})` to retrieve revision 1's exact original bytes. To restore it as the latest note, edit the current ID with its current expected revision and the old name, MIME type and payload. Supply your desired `index_text` again for binaries. This creates a new revision and preserves all previous versions, including the version before restoration.

Text edits reject empty or whitespace-only text and binary edits reject zero bytes. Edits cannot remove prior revisions; there is no delete or history-prune tool. A write token is required for edit; a read token can read every revision. Existing `put` behavior and stable list ordering are preserved. Search indexes only the newest version, not past text. The archived index text is retained internally for offline recovery, not returned in get/history.

## Upgrade existing deployments

- **Cloudflare:** back up D1 and R2 first. Reapply the updated [schema.sql](../cloudflare/schema.sql) to the same database **before** the new Worker is deployed. The schema only adds an `item_history` table; applying it is idempotent and existing entries become revision 1 without rewriting the existing items. See [Cloudflare deployment](cloudflare-worker.md). If using automated builds, ensure this schema step precedes the deploy (or run it manually once before enabling this release). Do not point at a new database or bucket unless you intend to start empty.
- **Python/SQLite:** back up the database using SQLite's backup API or a consistent offline snapshot; the new server creates the history table on startup, preserving rows. [Local deployment](local.md).
- Update the stdio client if you use it; refresh/reconnect each MCP connector so `edit`, `history` and optional `get.revision` are available. An old cached tool schema will not show the new operations. Do not deploy just because testing succeeded.
- Test on a disposable deployment using a non-sensitive note. Edit once, retrieve version 1, check search now finds the new text, and verify stale edit/read-token edit fail. Only then enable on your main instance.

## Storage, reliability, and privacy

- Every successful edit archives previous bytes, metadata and search source atomically with the new current revision and search index in one SQLite transaction or [D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/).
- D1/R2 originals are not overwritten. New R2 versions use unique keys; the old key is retained with the archived revision. R2 and D1 are separate systems, not a distributed transaction. A confirmed rejected write removes its staged object on a best-effort basis; a failed/ambiguous upload or batch response can leave an orphan. Never delete an object based only on a failed response. For manual orphan review, pause writes and compare bucket objects against **both** `items.r2_key` and `item_history.r2_key` (after backup and verification). Do not apply a blanket lifecycle expiry to the items prefix.
- Worker `stats` counts current items, archived revisions and referenced payload bytes for each binding. `d1_payload_bytes` and `r2_payload_bytes` include all retained versions; the corresponding `*_history_bytes` fields show the archival portion. The Worker checks configured caps in the D1 write transaction, including concurrent puts and edits. The caps estimate payload only, not actual DB size, FTS/index metadata or orphaned R2 bytes. Histories grow; read scans, index writes, encrypted history fetches and staged objects can consume provider quotas. Check actual provider usage in the dashboard. The SQLite backend retains history on disk and does not provide Worker-specific quotas or stats.
- [Local E2E encryption](local-stdio-e2e.md) keeps old and new contents encrypted; the same key is required to retrieve a historical original. Encryption mode cannot change through edit. Avoid key loss and understand that old ciphertext remains retained after corrections.
- History is append-only through the public MCP API, not a tamper-proof external audit log: the infrastructure owner with direct DB/bucket access can alter or delete data, and an attacker holding the write token can create new revisions or consume capacity. Keep backups. With shared write tokens you do not have per-agent attribution.
- Rolling back an application version does not roll back storage. Older Worker releases ignore history and do not account for its bytes, so avoid writing through older builds after using revisioning; retain the additive schema and backups.

## Tests

`cd cloudflare && npm test`, `cd client && npm test`, and `python -m unittest -v test_sms` at the repository root. Worker tests run the HTTP MCP handler with real SQLite-backed D1 test doubles and in-memory R2; Python tests run real SQLite and loopback MCP. Real Cloudflare staging deployment must be verified separately.
