import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/worker.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schemaSql = fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8");

const WRITE_TOKEN = "w".repeat(48);
const READ_TOKEN = "r".repeat(48);

function createMockD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(schemaSql);

  function normalizeRow(row) {
    if (!row) return null;
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      // Simulate Cloudflare D1 returning BLOB columns as Array<number>
      if (v instanceof Uint8Array) {
        out[k] = Array.from(v);
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  return {
    _db: db,
    prepare(sql) {
      let bound = [];
      const stmt = {
        bind(...params) {
          bound = params.map((p) => (p === undefined ? null : p));
          return stmt;
        },
        async first() {
          const row = db.prepare(sql).get(...bound);
          return normalizeRow(row);
        },
        async all() {
          const rows = db.prepare(sql).all(...bound).map(normalizeRow);
          return { success: true, results: rows };
        },
        async run() {
          const info = db.prepare(sql).run(...bound);
          return {
            success: true,
            meta: {
              changes: Number(info.changes ?? 0),
              last_row_id: Number(info.lastInsertRowid ?? 0),
            },
          };
        },
      };
      return stmt;
    },
  };
}

function createMockR2() {
  const store = new Map();
  return {
    _store: store,
    async put(key, value, options) {
      const bytes = value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(value);
      store.set(key, { bytes, options });
    },
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        async arrayBuffer() {
          return entry.bytes.buffer.slice(
            entry.bytes.byteOffset,
            entry.bytes.byteOffset + entry.bytes.byteLength,
          );
        },
      };
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function makeEnv(overrides = {}) {
  return {
    DB: createMockD1(),
    BUCKET: createMockR2(),
    SMS_WRITE_TOKEN: WRITE_TOKEN,
    SMS_READ_TOKEN: READ_TOKEN,
    ...overrides,
  };
}

async function rpc(env, body, { token = WRITE_TOKEN, method = "POST", url = "https://sms.test/mcp", headers = {} } = {}) {
  const reqHeaders = new Headers({
    "content-type": "application/json",
    ...headers,
  });
  if (token !== null) {
    reqHeaders.set("authorization", `Bearer ${token}`);
  }
  const req = new Request(url, {
    method,
    headers: reqHeaders,
    body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });
  const res = await worker.fetch(req, env);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

test("HTTP routing, method, auth, origin, and fail-closed checks", async () => {
  const env = makeEnv({ SMS_ALLOWED_ORIGINS: "https://allowed.example" });

  // 404 on non-/mcp
  const notFound = await rpc(env, { jsonrpc: "2.0", id: 1, method: "ping" }, { url: "https://sms.test/" });
  assert.equal(notFound.status, 404);

  // 405 on GET /mcp
  const methodNotAllowed = await rpc(env, null, { method: "GET" });
  assert.equal(methodNotAllowed.status, 405);
  assert.equal(methodNotAllowed.headers.get("allow"), "POST");

  // 401 when missing token
  const noAuth = await rpc(env, { jsonrpc: "2.0", id: 1, method: "ping" }, { token: null });
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.headers.get("www-authenticate"), 'Bearer realm="sms"');

  // 401 when wrong token
  const badAuth = await rpc(env, { jsonrpc: "2.0", id: 1, method: "ping" }, { token: "x".repeat(48) });
  assert.equal(badAuth.status, 401);

  // 403 when disallowed origin
  const badOrigin = await rpc(
    env,
    { jsonrpc: "2.0", id: 1, method: "ping" },
    { headers: { origin: "https://evil.example" } },
  );
  assert.equal(badOrigin.status, 403);

  // 200 when allowed origin
  const goodOrigin = await rpc(
    env,
    { jsonrpc: "2.0", id: 1, method: "ping" },
    { headers: { origin: "https://allowed.example" } },
  );
  assert.equal(goodOrigin.status, 200);

  // 500 fail-closed when SMS_WRITE_TOKEN missing
  const missingSecret = await rpc(makeEnv({ SMS_WRITE_TOKEN: "" }), { jsonrpc: "2.0", id: 1, method: "ping" });
  assert.equal(missingSecret.status, 500);

  // 500 fail-closed when read token equals write token
  const sameSecret = await rpc(makeEnv({ SMS_READ_TOKEN: WRITE_TOKEN }), { jsonrpc: "2.0", id: 1, method: "ping" });
  assert.equal(sameSecret.status, 500);
});

test("MCP protocol methods: initialize, notifications/initialized, tools/list", async () => {
  const env = makeEnv();

  const init = await rpc(env, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26" },
  });
  assert.equal(init.status, 200);
  assert.equal(init.json.result.protocolVersion, "2025-03-26");
  assert.equal(init.json.result.serverInfo.name, "Shared Memory Storage");

  const notif = await rpc(env, {
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert.equal(notif.status, 202);

  const list = await rpc(env, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
  });
  assert.equal(list.status, 200);
  const names = list.json.result.tools.map((t) => t.name);
  assert.deepEqual(names, ["put", "search", "get", "list", "stats"]);
});

test("put small text -> D1, Unicode/Russian FTS5 search, get exact bytes", async () => {
  const env = makeEnv();
  const sampleText = "Регрессия оплаты на checkout: проверь webhook и Redis cache.";

  const putRes = await rpc(env, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "put",
      arguments: {
        name: "handoff-checkout.md",
        text: sampleText,
      },
    },
  });
  assert.equal(putRes.status, 200);
  assert.equal(putRes.json.result.isError, undefined);
  const saved = putRes.json.result.structuredContent;
  assert.equal(saved.storage, "d1");
  assert.equal(saved.bytes, Buffer.byteLength(sampleText, "utf8"));
  assert.equal(env.BUCKET._store.size, 0);

  // Search in Russian + English
  const searchRes = await rpc(env, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "search",
      arguments: { query: "Регрессия checkout" },
    },
  });
  assert.equal(searchRes.status, 200);
  const items = searchRes.json.result.structuredContent.items;
  assert.equal(items.length, 1);
  assert.equal(items[0].id, saved.id);
  assert.equal(items[0].storage, "d1");

  // Get exact bytes
  const getRes = await rpc(env, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "get",
      arguments: { id: saved.id },
    },
  });
  assert.equal(getRes.status, 200);
  const fetched = getRes.json.result.structuredContent;
  assert.equal(fetched.storage, "d1");
  assert.equal(Buffer.from(fetched.data_base64, "base64").toString("utf8"), sampleText);
});

test("put >64 KiB binary -> R2, search via index_text, get exact bytes from R2", async () => {
  const env = makeEnv();
  const payload = Buffer.alloc(70 * 1024);
  for (let i = 0; i < payload.length; i += 1) {
    payload[i] = i % 251;
  }

  const putRes = await rpc(env, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "put",
      arguments: {
        name: "trace-dump.bin",
        data_base64: payload.toString("base64"),
        media_type: "application/octet-stream",
        index_text: "network packet capture from staging node alpha",
      },
    },
  });
  assert.equal(putRes.status, 200);
  const saved = putRes.json.result.structuredContent;
  assert.equal(saved.storage, "r2");
  assert.equal(saved.bytes, payload.length);
  assert.equal(env.BUCKET._store.size, 1);
  assert.ok(env.BUCKET._store.has(`items/${saved.id}`));

  const searchRes = await rpc(env, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "search",
      arguments: { query: "staging alpha" },
    },
  });
  assert.equal(searchRes.json.result.structuredContent.items.length, 1);
  assert.equal(searchRes.json.result.structuredContent.items[0].storage, "r2");

  const getRes = await rpc(env, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "get",
      arguments: { id: saved.id },
    },
  });
  const fetched = getRes.json.result.structuredContent;
  assert.equal(fetched.storage, "r2");
  assert.equal(fetched.bytes, payload.length);
  assert.deepEqual(Buffer.from(fetched.data_base64, "base64"), payload);
});

async function callTool(env, name, args, opts) {
  const res = await rpc(
    env,
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    opts,
  );
  return res.json.result;
}

test("list pages entries newest first with a cursor and never returns contents", async () => {
  const env = makeEnv();

  const empty = await callTool(env, "list", {});
  assert.deepEqual(empty.structuredContent, { items: [], next_cursor: null });

  const ids = [];
  for (let i = 1; i <= 5; i += 1) {
    const put = await callTool(env, "put", { name: `note-${i}.txt`, text: `secret body ${i}` });
    ids.push(put.structuredContent.id);
  }

  const first = await callTool(env, "list", { limit: 2 });
  assert.deepEqual(
    first.structuredContent.items.map((item) => item.name),
    ["note-5.txt", "note-4.txt"],
  );
  assert.equal(typeof first.structuredContent.next_cursor, "string");
  const listed = first.structuredContent.items[0];
  assert.equal(listed.id, ids[4]);
  assert.equal(listed.media_type, "text/plain; charset=utf-8");
  assert.equal(listed.bytes, "secret body 5".length);
  assert.equal(listed.storage, "d1");
  assert.match(listed.created_at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(listed.data_base64, undefined);
  assert.doesNotMatch(first.content[0].text, /secret body/);

  const second = await callTool(env, "list", {
    limit: 2,
    cursor: first.structuredContent.next_cursor,
  });
  assert.deepEqual(
    second.structuredContent.items.map((item) => item.name),
    ["note-3.txt", "note-2.txt"],
  );

  const last = await callTool(env, "list", {
    limit: 2,
    cursor: second.structuredContent.next_cursor,
  });
  assert.deepEqual(last.structuredContent.items.map((item) => item.name), ["note-1.txt"]);
  assert.equal(last.structuredContent.next_cursor, null);

  const exact = await callTool(env, "list", { limit: 5 });
  assert.equal(exact.structuredContent.items.length, 5);
  assert.equal(exact.structuredContent.next_cursor, null);

  const defaults = await callTool(env, "list", {});
  assert.equal(defaults.structuredContent.items.length, 5);

  const readOnly = await callTool(env, "list", {}, { token: READ_TOKEN });
  assert.equal(readOnly.isError, undefined);
  assert.equal(readOnly.structuredContent.items.length, 5);

  for (const bad of [{ limit: 0 }, { limit: 26 }, { limit: 1.5 }, { cursor: "0" }, { cursor: "abc" }, { cursor: 5 }]) {
    const res = await callTool(env, "list", bad);
    assert.equal(res.isError, true, JSON.stringify(bad));
  }
});

test("read-only token can search, get, and stats, but cannot put", async () => {
  const env = makeEnv();

  const putWrite = await rpc(env, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "put", arguments: { name: "note.txt", text: "shared architecture decision" } },
  });
  const savedId = putWrite.json.result.structuredContent.id;

  const putRead = await rpc(
    env,
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "put", arguments: { name: "blocked.txt", text: "nope" } },
    },
    { token: READ_TOKEN },
  );
  assert.equal(putRead.json.result.isError, true);
  assert.match(putRead.json.result.content[0].text, /Write token required./);

  const searchRead = await rpc(
    env,
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "search", arguments: { query: "architecture" } },
    },
    { token: READ_TOKEN },
  );
  assert.equal(searchRead.json.result.structuredContent.items.length, 1);

  const getRead = await rpc(
    env,
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "get", arguments: { id: savedId } },
    },
    { token: READ_TOKEN },
  );
  assert.equal(getRead.json.result.structuredContent.id, savedId);

  const statsRead = await rpc(
    env,
    {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "stats", arguments: {} },
    },
    { token: READ_TOKEN },
  );
  assert.equal(statsRead.json.result.structuredContent.total_items, 1);
  assert.equal(statsRead.json.result.structuredContent.d1_items, 1);
  assert.equal(statsRead.json.result.structuredContent.r2_items, 0);
});

test("soft warnings and hard safety caps for D1 and R2 + stats accuracy", async () => {
  const env = makeEnv({
    SMS_INLINE_MAX_BYTES: "100",
    SMS_D1_WARN_BYTES: "60",
    SMS_D1_MAX_BYTES: "120",
    SMS_R2_WARN_BYTES: "150",
    SMS_R2_MAX_BYTES: "300",
  });

  // D1 warning at 80 bytes (>= 60, <= 120)
  const d1Warn = await rpc(env, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "d1-warn.txt", arguments: undefined },
  });
  assert.equal(d1Warn.json.result.isError, true);

  const d1OkWarn = await rpc(env, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "put", arguments: { name: "d1-warn.txt", text: "a".repeat(80) } },
  });
  assert.equal(d1OkWarn.json.result.isError, undefined);
  assert.equal(d1OkWarn.json.result.structuredContent.storage, "d1");
  assert.match(d1OkWarn.json.result.structuredContent.warning, /D1 payload usage is high/);

  // D1 hard cap (80 + 50 > 120)
  const d1Blocked = await rpc(env, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "put", arguments: { name: "d1-cap.txt", text: "b".repeat(50) } },
  });
  assert.equal(d1Blocked.json.result.isError, true);
  assert.match(d1Blocked.json.result.content[0].text, /D1 payload cap reached/);

  // R2 warning at 200 bytes (> 100 inline, >= 150 warn, <= 300 max)
  const r2Warn = await rpc(env, {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: {
      name: "put",
      arguments: {
        name: "r2-warn.bin",
        data_base64: Buffer.alloc(200, 7).toString("base64"),
      },
    },
  });
  assert.equal(r2Warn.json.result.isError, undefined);
  assert.equal(r2Warn.json.result.structuredContent.storage, "r2");
  assert.match(r2Warn.json.result.structuredContent.warning, /R2 payload usage is high/);

  // R2 hard cap (200 + 150 > 300)
  const r2Blocked = await rpc(env, {
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: {
      name: "put",
      arguments: {
        name: "r2-cap.bin",
        data_base64: Buffer.alloc(150, 9).toString("base64"),
      },
    },
  });
  assert.equal(r2Blocked.json.result.isError, true);
  assert.match(r2Blocked.json.result.content[0].text, /R2 payload cap reached/);

  // Stats reflects exact counts & limits
  const stats = await rpc(env, {
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: { name: "stats", arguments: {} },
  });
  const s = stats.json.result.structuredContent;
  assert.equal(s.total_items, 2);
  assert.equal(s.d1_items, 1);
  assert.equal(s.r2_items, 1);
  assert.equal(s.d1_payload_bytes, 80);
  assert.equal(s.r2_payload_bytes, 200);
  assert.equal(s.limits.inline_max_bytes, 100);
  assert.equal(s.limits.d1_max_bytes, 120);
  assert.equal(s.limits.r2_max_bytes, 300);
});
