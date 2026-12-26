# Storage Manager

[Home](../README.md) · [MCP tools](tools.md) · [History](edit-history.md) · [Cloudflare costs](cloudflare-costs.md)

## See which entries use the most space

Ask an agent to call `top({})`. It returns the ten heaviest entries by their **retained payload bytes**, including the current revision, historical full snapshots and lossless delta/checkpoint bytes. Use `limit` (1–25) for a different number. Metadata includes ID, name, current revision, current logical size, revision count, total logical version bytes and retained bytes. The Worker separates D1 from R2 payloads; SQLite reports `sqlite_payload_bytes`.

This is not the physical database size, bill or exact reclaimable disk size. SQLite pages can be reused after deletion; file size need not shrink. D1 storage includes metadata, indexes, search and other overhead; inspect actual provider usage. The Worker also lists pending R2 deletion IDs and remaining bytes (see below). `stats.r2_payload_bytes` includes those pending objects conservatively until deletion is acknowledged. Orphaned objects from interrupted uploads outside this queue are still excluded; use the [backup and recovery guide](cloudflare-updates.md).

## Delete exactly one entry and its entire history

1. Inspect `top`, then use `get` and/or `history` if needed to identify the exact item and current revision.
2. Ask the owner to explicitly approve this individual ID/revision and permanent deletion of every revision. Never infer consent from a request to list heavy entries.
3. After approval, an agent with the write token can call:

```json
{"id":"0123456789abcdef0123456789abcdef","expected_revision":2,"confirm":true}
```

This example ID is not a real record. Deletion is **irreversible through SMS**. It removes the original, every revision, all delta/checkpoint records and the search index for that entry. It does not follow named links, embedded IDs, or references to other independent entries. A concurrent edit invalidates the expected revision; inspect the new revision and obtain fresh approval. Read-only tokens cannot delete. There is no bulk, automatic, or scheduled deletion tool. A write token is the authorization; `confirm` is an additional explicit safeguard, not a separate credential.

### If the Worker reports pending cleanup

The Worker uses a D1 transaction to remove the item and history, create a tiny deletion receipt (ID, revision, date and internal attempt ID), and queue only the entry's owned R2 keys before touching R2. The entry becomes inaccessible immediately after that transaction, even if R2 is missing or unavailable. Cleanup removes at most ten queued objects per call, with durable acknowledgement per key. A temporary provider error, lost response, interrupted request or dozens of checkpoints can leave `cleanup_pending: true`, with `pending_r2_objects` and `pending_r2_bytes`.

Call `delete` again with **the same ID, expected revision, and confirm=true** to resume the already-approved operation. Repeating a completed delete with those same arguments is harmless. `top` lists pending deletion IDs/revisions if the original response was lost. Pending objects still count against application R2 capacity until acknowledged. If repeated cleanup fails, check the bucket binding and dashboard; do not delete arbitrary bucket keys. The Worker doesn't scan the bucket or automatically delete anything later.

Migration version 4 is additive and automatic on the next authorized valid storage call. Back up D1, the R2 bucket, encryption keys and the deletion receipts/pending queue together. Pause writers during version-changing deployments and verify the upgraded Worker before resuming. Older Workers may not understand or enforce the v4 queue/capacity semantics; cold instances reject the newer migration markers. Roll forward, and never deploy a Worker older than 0.7.0 against a v4 database or restore only D1 while deleting objects it may reference. Backups and D1 Time Travel may retain deleted data; restoring D1 alone does not recreate deleted R2 objects. This is application-level deletion, not a secure physical erasure guarantee.

## SQLite and encrypted stdio

The SQLite backend removes all versions/index rows in one transaction and keeps a small ID/revision deletion receipt. There is no R2 cleanup. SQLite WAL, snapshots and backups may retain old bytes; deletion is not secure erasure.

The local stdio adapter exposes `top` and `delete` in both modes. In E2E mode `top` deliberately returns server-visible opaque names, sizes including ciphertext overhead, and IDs without downloading/decrypting all files. Use the keyed `get` against a specific ID to confirm the content locally. Deletion needs only the write token, exact ID, revision, and explicit confirmation; the server cannot authenticate a client-side encryption key or recover deleted ciphertext. Use separate credentials/instances for different trust domains.

[Back to tools](tools.md)
