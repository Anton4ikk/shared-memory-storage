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

Text edits reject empty or whitespace-only text and binary edits reject zero bytes. Edits cannot remove prior revisions. The separate [Storage Manager](storage-manager.md) delete tool permanently removes one whole entry and all its revisions after explicit confirmation; there is no individual history-prune tool. A write token is required for edit; a read token can read every revision. Existing `put` behavior and stable list ordering are preserved. Search indexes only the newest version, not past text. The archived index text is retained internally for offline recovery, not returned in get/history.

## Upgrade existing deployments

- **Cloudflare:** keep the existing D1/R2 bindings and backups. The Worker automatically applies versioned additive D1 migrations on its first authenticated, validated storage call. Existing entries become revision 1 without rewriting rows; no manual schema step or extra build API permission is required. If the upgrade fails, storage calls fail with a recoverable error and retry next time. See [Cloudflare updates](cloudflare-updates.md#4-automatic-database-migrations). Do not point at a new database or bucket unless you intend to start empty.
- **Python/SQLite:** back up the database using SQLite's backup API or a consistent offline snapshot; the new server creates the history table on startup, preserving rows. [Local deployment](local.md).
- Update the stdio client if you use it; [refresh/reconnect each MCP connector](connect-agents.md#refresh-mcp-tools-after-a-server-update) so `edit`, `history` and optional `get.revision` are available. An old cached tool schema will not show the new operations. Do not deploy just because testing succeeded.
- Test on a disposable deployment using a non-sensitive note. Edit once, retrieve version 1, check search now finds the new text, and verify stale edit/read-token edit fail. Only then enable on your main instance.

## Storage, reliability, and privacy

- Every successful edit archives previous bytes (a full snapshot or a lossless delta), metadata and search source atomically with the new current revision and search index in one SQLite transaction or [D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/).
- D1/R2 originals are not overwritten. Full R2 checkpoints use unique keys; compact R2 revisions use a D1 forward delta and reuse the preceding full checkpoint by reference. No previously committed R2 object is deleted for compaction. R2 and D1 are separate systems, not a distributed transaction. A confirmed rejected write removes its staged object on a best-effort basis; a failed/ambiguous upload or batch response can leave an orphan. Never delete an object based only on a failed response. For manual orphan review, pause writes and compare bucket objects against all of `items.r2_key`, `item_history.r2_key` and pending keys in `item_delete_r2.r2_key` (after backup and verification). Do not apply a blanket lifecycle expiry to the items prefix.
- Worker `stats` counts current items, archived revisions and referenced payload bytes for each binding. `d1_payload_bytes` and `r2_payload_bytes` count physically retained full originals and delta bytes (not expanded logical version sizes); the corresponding `*_history_bytes` fields show the archival portion. The Worker checks configured caps in the D1 write transaction, including concurrent puts and edits. The caps estimate payload only, not actual DB size, FTS/index metadata or orphaned R2 bytes. Histories grow; read scans, index writes, encrypted history fetches and staged objects can consume provider quotas. Check actual provider usage in the dashboard. The SQLite backend retains history on disk and does not provide Worker-specific quotas or stats.
- [Local E2E encryption](local-stdio-e2e.md) keeps old and new contents encrypted; the same key is required to retrieve a historical original. Encryption mode cannot change through edit. Avoid key loss and understand that old ciphertext remains retained after corrections.
- History is append-only during edit, not a tamper-proof external audit log: the infrastructure owner with direct DB/bucket access can alter or delete data, and a holder of the write token can edit or explicitly delete entries and all their revisions; the confirmation argument is a guardrail, not an independent authorization credential. Keep backups. With shared write tokens you do not have per-agent attribution.
- Rolling back an application version does not roll back storage. Ordered schema version markers guard older Worker releases on cold start. **Do not roll back to Worker <0.6.0 or an older Python server after writing compact revisions**: they cannot reconstruct the new encoded history. Retain the additive schema/backups and roll forward.

## Tests

`cd cloudflare && npm test`, `cd client && npm test`, and `python -m unittest -v test_sms` at the repository root. Worker tests run the HTTP MCP handler with real SQLite-backed D1 test doubles and in-memory R2; Python tests run real SQLite and loopback MCP. Real Cloudflare staging deployment must be verified separately.


## Compact histories (0.6.0)

The same MCP methods return exact original bytes, regardless of the internal representation. Compaction never deletes a note or revision.

- Inline D1 entries (up to 64 KiB for compaction) and SQLite entries use reverse byte deltas with an eight-revision checkpoint interval; the current bytes are full. A historical read applies at most seven deltas from a newer full checkpoint, or from the current revision.
- R2 entries use forward byte deltas in D1 when a replacement up to 1 MiB differs only modestly from its predecessor. Compaction never deletes the previous R2 object. The newest logical version may itself be a delta; `get` always returns decoded original bytes. Every fourth edit creates a full R2 checkpoint, so a read needs at most one R2 fetch and three patches. If a patch is not smaller, exceeds 64 KiB, or D1 payload capacity is exhausted, use a full R2 snapshot. Transitions between storage types use full snapshots.
- Byte deltas use common prefix/suffix lengths (eight bytes total) and store only the changed middle. This is lossless for arbitrary binary and UTF-8 bytes but is not a general-purpose multi-hunk diff: widely separated changes may need a full snapshot. Encrypted ciphertext remains full; never expose decoded plaintext to the server.
- Archived default search text is not stored twice when it exactly matches the decoded original's first 65,536 characters (UTF-8 replacement decoding with the original backend's string slicing semantics). The archive records `index_from_payload=1`; recover the source from reconstructed original bytes. Custom index text is retained verbatim; R2-to-D1 transitions and other noncompact cases can retain full index text. History/get still do not return internal index text.
- `stats` counts physically stored payloads: full snapshots in R2 or D1, and patches in D1. A logical R2 item with a D1 patch contributes to D1 physical item/payload totals. `logical_payload_bytes` is the expanded size; `payload_saved_bytes` is the difference. Physical metadata, FTS, retained custom indexes, and unreferenced R2 orphans still consume provider storage; tracked payload savings are not a bill estimate.
- Example: 100,000-byte record plus 12 successive single-byte replacements: 1,300,000 logical bytes, four full R2 checkpoints (400,000 bytes), nine 9-byte D1 patches (81 bytes), ~69.2% less tracked payload. A 60,000-byte inline record plus 12 one-byte replacements uses 120,099 bytes instead of 780,000 (~84.6% less). Savings vary. R2 edit/reconstruction adds reads and CPU; the Workers Free 10 ms CPU budget still applies and actual production latency is not established by local tests.
- Existing full revision rows remain untouched and readable. The additive version-3 migration runs on the first valid storage operation. For backups, include both delta tables as well as ordinary history, items, searchable data, and immutable R2 objects. Do not remove checkpoints or roll back to a reader that does not understand delta encoding.

