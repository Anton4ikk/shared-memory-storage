// Streamable HTTP (MCP 2025): send a list-change notification in the
// response to the next real request. No idle connection, polling or timer.
const encoder = new TextEncoder();
const receiptTTL = 30 * 24 * 60 * 60 * 1000;
const maxReceipts = 4096;
const maxCached = 256;
const completed = new WeakMap();
const schema = "CREATE TABLE IF NOT EXISTS sms_catalogue_receipts (session_nonce TEXT NOT NULL, catalogue_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(session_nonce,catalogue_hash)) WITHOUT ROWID";
const sessionPattern = /^sms1\.([a-f0-9]{64})\.([a-f0-9]{32})\.([a-f0-9]{64})$/;

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join("");
}

export function acceptsEvents(request) {
  return (request.headers.get("accept") || "").split(",").some(entry => {
    const [type, ...params] = entry.trim().toLowerCase().split(";");
    return type.trim() === "text/event-stream" && !params.some(p => /^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(p));
  });
}

async function signingKey(secret) {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

// This identifier is only a catalogue watermark, never an authorization
// credential. Every RPC still authenticates independently with the bearer.
export async function makeToolSession(hash, secret) {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const body = `sms1.${hash}.${nonce}`;
  const mac = await crypto.subtle.sign("HMAC", await signingKey(secret), encoder.encode(body));
  return `${body}.${hex(mac)}`;
}

async function staleSession(request, hash, secret) {
  const id = request.headers.get("mcp-session-id") || "";
  const match = sessionPattern.exec(id);
  if (!match || match[1] === hash) return null;
  const signature = Uint8Array.from(match[3].match(/../g), b => Number.parseInt(b, 16));
  const ok = await crypto.subtle.verify("HMAC", await signingKey(secret), signature, encoder.encode(id.slice(0, -65)));
  return ok ? match[2] : null;
}

// A small auxiliary receipt table is created only on the first stale
// session. It is not part of the stored-note schema and can be discarded
// without losing user data. Atomic D1 claims suppress duplicate notifications
// across isolate restarts and concurrent requests; no query on fresh sessions.
function remember(db, key, until) {
  const cache = completed.get(db) || new Map();
  cache.delete(key);
  cache.set(key, until);
  while (cache.size > maxCached) cache.delete(cache.keys().next().value);
  completed.set(db, cache);
}

async function claim(db, nonce, hash, now = Date.now()) {
  const key = `${nonce}.${hash}`;
  if ((completed.get(db)?.get(key) || 0) > now) return false;
  const receiptQuery = "SELECT expires_at FROM sms_catalogue_receipts WHERE session_nonce=? AND catalogue_hash=?";
  // Most stale sessions have already been notified by another isolate; an
  // indexed read avoids repeated table-wide cleanup/count queries.
  try {
    const found = await db.prepare(receiptQuery).bind(nonce, hash).first();
    if (Number(found?.expires_at) > now) {
      remember(db, key, Number(found.expires_at));
      return false;
    }
  } catch (error) {
    if (!/no such table:\s*(?:main\.)?sms_catalogue_receipts\b/i.test(String(error))) throw error;
  }
  const expiry = now + receiptTTL;
  const results = await db.batch([
    db.prepare(schema),
    db.prepare("DELETE FROM sms_catalogue_receipts WHERE expires_at <= ?").bind(now),
    db.prepare("INSERT OR IGNORE INTO sms_catalogue_receipts(session_nonce,catalogue_hash,expires_at) SELECT ?,?,? WHERE (SELECT COUNT(*) FROM sms_catalogue_receipts) < ?").bind(nonce, hash, expiry, maxReceipts),
  ]);
  if (results.length !== 3 || results.some(r => !r.success)) throw new Error("Catalogue receipt unavailable");
  const inserted = Number(results[2].meta?.changes) === 1;
  if (inserted) {
    remember(db, key, expiry);
  } else {
    // A competing request may have won, or the capped table may be full.
    const found = await db.prepare(receiptQuery).bind(nonce, hash).first();
    remember(db, key, Number(found?.expires_at) > now ? Number(found.expires_at) : now + 60_000);
  }
  return inserted;
}

export async function observeToolCatalogue({request, response, db, hash, secret, method}) {
  if (method !== "tools/list" && method !== "tools/call" && method !== "ping") return response;
  // JSON-only clients retain the old transport. A recent explicit listing
  // acknowledges the new catalogue even if the client doesn't accept SSE.
  if (!response.ok || (method !== "tools/list" && !acceptsEvents(request))) return response;
  try {
    const nonce = await staleSession(request, hash, secret);
    if (!nonce) return response;
    const freshClaim = await claim(db, nonce, hash);
    if (!freshClaim || method === "tools/list") return response;
    const headers = new Headers(response.headers);
    headers.set("content-type", "text/event-stream; charset=utf-8");
    headers.set("cache-control", "no-store");
    headers.delete("content-length");
    // Finite response: a standard JSON-RPC notification followed by the
    // original reply, both framed as SSE messages. No replay of the RPC.
    const notification = JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    // The existing JSON response is consumed once and returned unchanged as
    // the final SSE event (even for a tool error).
    const result = await response.clone().text();
    return new Response(`event: message\ndata: ${notification}\n\nevent: message\ndata: ${result}\n\n`, { status: response.status, headers });
  } catch {
    // Refresh metadata is best effort; never turn a completed RPC into a
    // failure or expose provider internals. Retry on later requests as needed.
    return response;
  }
}
