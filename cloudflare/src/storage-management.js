import { ensureSchema } from "./migrations.js";

export const managementTools = [
  {
    name: "top",
    description: "Find the heaviest Shared Memory entries by retained payload bytes, including history, compressed deltas and R2 checkpoints. Metadata only; does not download files.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 25, default: 10 } }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "delete",
    description: "Permanently delete exactly one Shared Memory entry and every revision. Obtain explicit user approval for the specific ID and revision before calling. Retry the same ID and revision if R2 cleanup remains pending. Does not delete other referenced entries.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", pattern: "^[a-f0-9]{32}$" },
        expected_revision: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
        confirm: { type: "boolean", description: "Must be true after the user explicitly confirms permanent deletion of this entry and all revisions." },
      },
      required: ["id", "expected_revision", "confirm"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
];


const CLEANUP_LIMIT = 10;

/** Reuse the same payload accounting as stats and storage capacity. */
export async function listHeaviest(env, limit, payloadRows, currentRevision) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw new Error("limit must be an integer between 1 and 25.");
  await ensureSchema(env.DB);
  const { results = [] } = await env.DB.prepare(
    `WITH sizes AS (
      SELECT id, SUM(bytes) AS retained_payload_bytes, SUM(logical_bytes) AS logical_payload_bytes,
        SUM(CASE WHEN storage='d1' THEN bytes ELSE 0 END) AS d1_payload_bytes,
        SUM(CASE WHEN storage='r2' THEN bytes ELSE 0 END) AS r2_payload_bytes,
        SUM(archived) AS historical_revisions
      FROM (${payloadRows}) GROUP BY id
    )
    SELECT i.id,i.name,i.media_type,i.bytes AS current_bytes,${currentRevision} AS revision,
      s.retained_payload_bytes,s.logical_payload_bytes,s.d1_payload_bytes,s.r2_payload_bytes,s.historical_revisions
    FROM sizes s JOIN items i ON i.id=s.id
    ORDER BY retained_payload_bytes DESC,i.id LIMIT ?`,
  ).bind(limit).all();
  const items = results.map(row => {
    const { id, name, media_type, revision, current_bytes, historical_revisions, retained_payload_bytes,
      logical_payload_bytes, d1_payload_bytes, r2_payload_bytes } = row;
    return { id,name,media_type,revision,current_bytes,historical_revisions,retained_payload_bytes,
      logical_payload_bytes,d1_payload_bytes,r2_payload_bytes };
  });
  const pending = await pendingCleanup(env.DB);
  const { results: pending_deletions = [] } = await env.DB.prepare(
    "SELECT d.id,d.revision,d.deleted_at,COUNT(*) AS pending_r2_objects,SUM(q.bytes) AS pending_r2_bytes FROM item_deletions d JOIN item_delete_r2 q ON q.id=d.id GROUP BY d.id ORDER BY pending_r2_bytes DESC,d.id LIMIT ?",
  ).bind(limit).all();
  return { items, ...pending, pending_deletions };
}

export async function pendingCleanup(db, id = null) {
  const row = id === null
    ? await db.prepare("SELECT COUNT(*) AS pending_r2_objects, COALESCE(SUM(bytes),0) AS pending_r2_bytes FROM item_delete_r2").first()
    : await db.prepare("SELECT COUNT(*) AS pending_r2_objects, COALESCE(SUM(bytes),0) AS pending_r2_bytes FROM item_delete_r2 WHERE id=?").bind(id).first();
  return { pending_r2_objects: Number(row.pending_r2_objects), pending_r2_bytes: Number(row.pending_r2_bytes) };
}

/** A single D1 transaction detaches all versions and queues only their own R2 keys.
 * An R2 object is removed only after metadata is committed. A lost response,
 * process restart, or R2 failure leaves a durable queue and retryable tombstone.
 */
export async function deleteEntry(env, id, revision, attemptId, currentRevision) {
  await ensureSchema(env.DB);
  const db = env.DB;
  const gate = "EXISTS (SELECT 1 FROM item_deletions WHERE id=? AND operation_id=?)";
  let prior = await db.prepare("SELECT revision,deleted_at FROM item_deletions WHERE id=?").bind(id).first();
  if (!prior) {
    await db.batch([
      db.prepare(`INSERT OR IGNORE INTO item_deletions(id,revision,deleted_at,operation_id)
        SELECT i.id,?, ?,? FROM items i WHERE i.id=? AND ${currentRevision}=?`)
        .bind(revision,new Date().toISOString(),attemptId,id,revision),
      db.prepare(`INSERT INTO item_delete_r2(id,r2_key,bytes)
        SELECT id,r2_key,bytes FROM items WHERE id=? AND storage='r2' AND r2_key IS NOT NULL AND ${gate}
        UNION ALL
        SELECT id,r2_key,bytes FROM item_history WHERE id=? AND storage='r2' AND r2_key IS NOT NULL AND ${gate}`)
        .bind(id,id,attemptId,id,id,attemptId),
      db.prepare(`DELETE FROM items_search WHERE rowid=(SELECT rowid FROM items WHERE id=?) AND ${gate}`).bind(id,id,attemptId),
      db.prepare(`DELETE FROM item_forward_delta WHERE id=? AND ${gate}`).bind(id,id,attemptId),
      db.prepare(`DELETE FROM item_history_delta WHERE id=? AND ${gate}`).bind(id,id,attemptId),
      db.prepare(`DELETE FROM item_history WHERE id=? AND ${gate}`).bind(id,id,attemptId),
      db.prepare(`DELETE FROM items WHERE id=? AND ${gate}`).bind(id,id,attemptId),
    ]);
    prior = await db.prepare("SELECT revision,deleted_at FROM item_deletions WHERE id=?").bind(id).first();
  }
  if (!prior) {
    const current = await db.prepare("SELECT 1 FROM items WHERE id=?").bind(id).first();
    throw new Error(current ? "Revision conflict. Read current entry and confirm again." : "No entry with that ID.");
  }
  if (Number(prior.revision) !== revision) throw new Error("Revision conflict. Retry only with the confirmed deleted revision.");

  // Do not fetch bodies or scan the bucket. An acknowledged delete is idempotent;
  // if D1 acknowledgement fails, deleting that same immutable key again is safe.
  // Limit each call to ten keys: retry with identical ID/revision to finish.
  let cleanupError = false;
  const { results = [] } = await db.prepare("SELECT r2_key FROM item_delete_r2 WHERE id=? ORDER BY r2_key LIMIT ?").bind(id,CLEANUP_LIMIT).all();
  for (const { r2_key } of results) {
    try {
      if (!env.BUCKET) throw new Error("R2 bucket unavailable.");
      // Defend against malformed legacy metadata; normal keys are immutable and
      // owned by this exact ID. Never delete an unrelated bucket object.
      if (r2_key !== "items/"+id && !new RegExp("^items/"+id+"/[a-f0-9]{32}$").test(r2_key)) {
        throw new Error("Unexpected R2 key ownership.");
      }
      await env.BUCKET.delete(r2_key);
      await db.prepare("DELETE FROM item_delete_r2 WHERE id=? AND r2_key=?").bind(id,r2_key).run();
    } catch {
      cleanupError = true;
      break;
    }
  }
  const pending = await pendingCleanup(db,id);
  const cleanup_pending = pending.pending_r2_objects > 0;
  return { id, revision, deleted: true, deleted_at: prior.deleted_at, cleanup_pending, ...pending,
    ...(cleanup_pending ? { warning: cleanupError
      ? "Entry and history are deleted from D1; R2 cleanup is pending. Retry delete with the same ID, revision and confirmation."
      : "Entry and history are deleted from D1; more R2 objects remain. Retry delete with the same ID, revision and confirmation." } : {}) };
}
