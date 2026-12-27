import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

// These bindings are local Miniflare resources, never a cloud account.
const WRITER = "dummy-write-token-00000000000000000000000000000000";
const READER = "dummy-read-token-000000000000000000000000000000000";
const TEXT_ID = "a".repeat(32);
const BINARY_ID = "b".repeat(32);
const CREATED = "2026-01-01T00:00:00.000Z";
const ORIGINAL = Buffer.from(Array.from({ length: 70000 }, (_, i) => i % 251));
const NOTE = Buffer.from("legacy note for migration");
const UPDATED = Buffer.from("new file version".repeat(5000));

function start(persist, modulesRoot = fileURLToPath(new URL("../src/", import.meta.url))) {
  // Keep the entry point first and include new source modules as the Worker grows.
  const entry = join(modulesRoot, "worker.js");
  const dependencies = readdirSync(modulesRoot, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile() && /\.m?js$/.test(file.name))
    .map((file) => join(file.parentPath, file.name))
    .filter((file) => file !== entry).sort();
  return new Miniflare(convertV4MiniflareOptions({
    modules: [entry, ...dependencies].map((path) => ({ type: "ESModule", path })),
    modulesRoot,
    compatibilityDate: "2026-12-01",
    d1Databases: { DB: "00000000-0000-4000-8000-000000000001" },
    r2Buckets: { BUCKET: "sms-disposable-local" },
    resourcePersistencePath: persist,
    bindings: { SMS_WRITE_TOKEN: WRITER, SMS_READ_TOKEN: READER },
    host: "127.0.0.1",
  }));
}

async function withWorker(persist, callback, modulesRoot) {
  const mf = start(persist, modulesRoot);
  try {
    return await callback(mf);
  } finally {
    await mf.dispose();
  }
}

async function rpc(mf, method, params, token = READER) {
  const res = await mf.dispatchFetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
  });
  const body = await res.json();
  return { status: res.status, body };
}

async function call(mf, name, args = {}, token = READER) {
  const { status, body } = await rpc(mf, "tools/call", { name, arguments: args }, token);
  assert.equal(status, 200);
  assert.ok(body.result, JSON.stringify(body));
  return body.result;
}

async function tool(...args) {
  const result = await call(...args);
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  assert.ok(result.structuredContent);
  return result.structuredContent;
}

async function migrationMarkers(db) {
  const { results } = await db.prepare("SELECT version FROM sms_schema_migrations ORDER BY version").all();
  return results.map((r) => r.version);
}

async function hasMarkerTable(db) {
  return !!(await db.prepare("SELECT name FROM sqlite_master WHERE name='sms_schema_migrations'").first());
}

async function seedLegacy(mf) {
  // Seed storage in precisely the pre-v0.4.0 shape; never use the new schema here.
  const db = await mf.getD1Database("DB");
  const sql = await readFile(new URL("./fixtures/d1-v1.sql", import.meta.url), "utf8");
  const statements = sql.split("\n").filter((line) => !line.startsWith("--")).join("\n")
    .split(";").map((part) => part.trim()).filter(Boolean);
  await db.batch(statements.map((statement) => db.prepare(statement)));
  const bucket = await mf.getR2Bucket("BUCKET");
  const r2key = "items/" + BINARY_ID;
  await bucket.put(r2key, ORIGINAL, { httpMetadata: { contentType: "application/octet-stream" } });
  // Nonconsecutive row IDs also catch regressions in the FTS shadow-table join.
  const row = "INSERT INTO items(rowid,id,name,media_type,bytes,storage,data,r2_key,created_at) VALUES (?,?,?,?,?,?,?,?,?)";
  const fts = "INSERT INTO items_search(rowid,name,body) VALUES (?,?,?)";
  await db.batch([
    db.prepare(row).bind(7, TEXT_ID, "legacy.txt", "text/plain; charset=utf-8", NOTE.length, "d1", new Uint8Array(NOTE), null, CREATED),
    db.prepare(fts).bind(7, "legacy.txt", NOTE.toString()),
    db.prepare(row).bind(42, BINARY_ID, "legacy.bin", "application/octet-stream", ORIGINAL.length, "r2", null, r2key, CREATED),
    db.prepare(fts).bind(42, "legacy.bin", "legacy binary"),
  ]);
  assert.equal(await hasMarkerTable(db), false);
}

test("actual workerd upgrades legacy D1/R2 and preserves history across restart", { timeout: 60000 }, async (t) => {
  const persist = await mkdtemp(join(tmpdir(), "sms-workerd-legacy-"));
  t.after(() => rm(persist, { recursive: true, force: true }));
  await withWorker(persist, seedLegacy);
  await withWorker(persist, async (mf) => {
    const db = await mf.getD1Database("DB");
    for (const method of ["ping", "tools/list"]) {
      const { status, body } = await rpc(mf, method);
      assert.equal(status, 200);
      assert.ok(body.result);
    }
    const unauthorized = await rpc(mf, "tools/call", { name: "stats" }, null);
    assert.equal(unauthorized.status, 401);
    assert.equal(await hasMarkerTable(db), false, "discovery/auth failure must not migrate");

    const stats = await tool(mf, "stats");
    assert.equal(stats.total_items, 2);
    assert.equal(stats.historical_revisions, 0);
    assert.equal(stats.d1_payload_bytes, NOTE.length);
    assert.equal(stats.r2_payload_bytes, ORIGINAL.length);
    assert.deepEqual(await migrationMarkers(db), [1, 2, 3, 4]);
    assert.deepEqual(Buffer.from((await tool(mf, "get", { id: TEXT_ID })).data_base64, "base64"), NOTE);
    assert.deepEqual(Buffer.from((await tool(mf, "get", { id: BINARY_ID })).data_base64, "base64"), ORIGINAL);
    assert.deepEqual((await tool(mf, "search", { query: "legacy binary" })).items.map((i) => i.id), [BINARY_ID]);

    const args = { id: BINARY_ID, expected_revision: 1, name: "updated.bin", data_base64: UPDATED.toString("base64"), index_text: "updated binary" };
    assert.equal((await call(mf, "edit", args)).isError, true, "read-only token cannot edit");
    assert.equal((await tool(mf, "edit", args, WRITER)).revision, 2);
    assert.equal((await call(mf, "edit", args, WRITER)).isError, true, "stale edit rejected");
    assert.deepEqual((await tool(mf, "history", { id: BINARY_ID })).revisions.map((r) => r.revision), [2, 1]);
    assert.deepEqual(Buffer.from((await tool(mf, "get", { id: BINARY_ID, revision: 1 })).data_base64, "base64"), ORIGINAL);
    assert.deepEqual(Buffer.from((await tool(mf, "get", { id: BINARY_ID })).data_base64, "base64"), UPDATED);
    assert.deepEqual((await tool(mf, "search", { query: "legacy binary" })).items, []);
    assert.deepEqual((await tool(mf, "search", { query: "updated binary" })).items.map((i) => i.id), [BINARY_ID]);
    assert.equal((await tool(mf, "stats")).r2_history_bytes, ORIGINAL.length);
  });
  await withWorker(persist, async (mf) => {
    const db = await mf.getD1Database("DB");
    assert.equal((await tool(mf, "stats")).historical_revisions, 1);
    assert.deepEqual(await migrationMarkers(db), [1, 2, 3, 4]);
    assert.deepEqual(Buffer.from((await tool(mf, "get", { id: BINARY_ID, revision: 1 })).data_base64, "base64"), ORIGINAL);
    assert.deepEqual(Buffer.from((await tool(mf, "get", { id: BINARY_ID })).data_base64, "base64"), UPDATED);
  });
});

test("actual workerd bootstraps fresh D1 once for concurrent first calls", { timeout: 60000 }, async (t) => {
  const persist = await mkdtemp(join(tmpdir(), "sms-workerd-fresh-"));
  t.after(() => rm(persist, { recursive: true, force: true }));
  await withWorker(persist, async (mf) => {
    const db = await mf.getD1Database("DB");
    assert.equal(await hasMarkerTable(db), false);
    const results = await Promise.all(Array.from({ length: 8 }, () => tool(mf, "stats")));
    assert.ok(results.every((r) => r.total_items === 0 && r.historical_revisions === 0));
    assert.deepEqual(await migrationMarkers(db), [1, 2, 3, 4]);
    const entry = await tool(mf, "put", { name: "first.txt", text: "fresh database" }, WRITER);
    assert.equal(entry.revision, 1);
    assert.equal((await tool(mf, "stats")).total_items, 1);
    assert.equal(Buffer.from((await tool(mf, "get", { id: entry.id })).data_base64, "base64").toString(), "fresh database");
  });
});


test("actual workerd compacts large R2 diffs and restores every original after restart", { timeout: 60000 }, async t=>{
  const persist=await mkdtemp(join(tmpdir(),"sms-workerd-delta-"));
  t.after(()=>rm(persist,{recursive:true,force:true}));
  const versions=[Buffer.alloc(100000,65)];
  let id;
  await withWorker(persist,async mf=>{
    id=(await tool(mf,"put",{name:"large",data_base64:versions[0].toString("base64")},WRITER)).id;
    for(let i=1;i<=5;i++){
      const bytes=Buffer.from(versions[i-1]); bytes[i*17]=66+i; versions.push(bytes);
      await tool(mf,"edit",{id,expected_revision:i,name:"large",data_base64:bytes.toString("base64")},WRITER);
    }
    const stats=await tool(mf,"stats");
    assert.equal(stats.logical_payload_bytes,600000);
    assert.equal(stats.r2_payload_bytes,200000);
    assert.equal(stats.d1_payload_bytes,36);
  });
  await withWorker(persist,async mf=>{
    for(let i=0;i<versions.length;i++){
      const got=await tool(mf,"get",{id,revision:i+1});
      assert.deepEqual(Buffer.from(got.data_base64,"base64"),versions[i]);
    }
    assert.deepEqual(Buffer.from((await tool(mf,"get",{id})).data_base64,"base64"),versions.at(-1));
  });
});

test("workerd compact handoff survives restart and preserves prior author", {timeout:60000},async t=>{
  const persist=await mkdtemp(join(tmpdir(),"sms-handoff-"));
  t.after(()=>rm(persist,{recursive:true,force:true}));
  const args={project:"checkout",author:"Claude",goal:"Cross-agent continuation",expected_revision:0,results:["API passed"],next_steps:["Mobile smoke"]};
  let saved;
  await withWorker(persist,async mf=>{
    const candidates=await Promise.all([call(mf,"sms_handoff",args,WRITER),call(mf,"sms_handoff",args,WRITER)]);
    assert.equal(candidates.filter(r=>!r.isError).length,1);
    saved=candidates.find(r=>!r.isError).structuredContent;
    const updated=await tool(mf,"sms_handoff",{...args,author:"Grok",next_steps:["Mobile smoke passed"],id:saved.id,expected_revision:1},WRITER);
    assert.equal(updated.revision,2);
  });
  await withWorker(persist,async mf=>{
    const current=await tool(mf,"sms_resume",{project:args.project});
    assert.equal(current.handoff.author,"Grok");
    assert.equal(current.revision,2);
    assert.equal(current.id,saved.id);
    const old=await tool(mf,"get",{id:saved.id,revision:1});
    assert.equal(JSON.parse(Buffer.from(old.data_base64,"base64").toString()).author,"Claude");
    assert.equal((await call(mf,"sms_handoff",{...args,id:saved.id,expected_revision:2},READER)).isError,true);
    assert.equal((await tool(mf,"stats")).r2_payload_bytes,0);
    assert.equal((await tool(mf,"delete",{id:saved.id,expected_revision:2,confirm:true},WRITER)).deleted,true);
    assert.equal((await tool(mf,"sms_resume",{project:args.project})).found,false);
    const recreated=await tool(mf,"sms_handoff",args,WRITER);
    assert.notEqual(recreated.id,saved.id);
    assert.equal((await tool(mf,"delete",{id:saved.id,expected_revision:2,confirm:true},WRITER)).deleted,true);
    assert.equal((await tool(mf,"sms_resume",{project:args.project})).id,recreated.id);
    assert.equal((await call(mf,"get",{id:saved.id,revision:1})).isError,true);
  });
});


test("actual workerd top and delete compact R2 and D1 histories after restart", { timeout: 60000 }, async t=>{
  const persist=await mkdtemp(join(tmpdir(),"sms-storage-delete-"));
  t.after(()=>rm(persist,{recursive:true,force:true}));
  let id,inline;
  await withWorker(persist,async mf=>{
    id=(await tool(mf,"put",{name:"large",text:"B".repeat(100000)},WRITER)).id;
    inline=(await tool(mf,"put",{name:"small",text:"A".repeat(1000)},WRITER)).id;
    await tool(mf,"edit",{id,expected_revision:1,name:"large",text:"B".repeat(99999)+"C"},WRITER);
    await tool(mf,"edit",{id:inline,expected_revision:1,name:"small",text:"A".repeat(999)+"C"},WRITER);
    // Construct an exact v3 shape with real compact histories, then cold-start.
    const db=await mf.getD1Database("DB");
    await db.batch([db.prepare("DROP TABLE item_delete_r2"),db.prepare("DROP TABLE item_deletions"),db.prepare("DELETE FROM sms_schema_migrations WHERE version=4")]);
  });
  await withWorker(persist,async mf=>{
    const db=await mf.getD1Database("DB");
    assert.deepEqual(await migrationMarkers(db),[1,2,3]);
    const top=await tool(mf,"top");
    assert.deepEqual(await migrationMarkers(db),[1,2,3,4]);
    assert.deepEqual(top.items.map(r=>r.id),[id,inline]);
    assert.equal(top.items[0].retained_payload_bytes,100009);
    assert.equal(top.items[0].logical_payload_bytes,200000);
    const failure=await call(mf,"delete",{id,expected_revision:2,confirm:true});
    assert.equal(failure.isError,true);
    assert.equal((await call(mf,"delete",{id,expected_revision:1,confirm:true},WRITER)).isError,true);
    assert.equal((await tool(mf,"delete",{id,expected_revision:2,confirm:true},WRITER)).cleanup_pending,false);
    assert.equal((await tool(mf,"delete",{id:inline,expected_revision:2,confirm:true},WRITER)).deleted,true);
    assert.equal((await mf.getR2Bucket("BUCKET").then(b=>b.list())).objects.length,0);
  });
  await withWorker(persist,async mf=>{
    assert.equal((await tool(mf,"delete",{id,expected_revision:2,confirm:true},WRITER)).deleted,true);
    assert.equal((await call(mf,"get",{id,revision:1})).isError,true);
    assert.equal((await call(mf,"get",{id:inline})).isError,true);
    assert.deepEqual((await tool(mf,"top")).items,[]);
    const stats=await tool(mf,"stats");
    assert.equal(stats.r2_payload_bytes,0);
    assert.equal(stats.d1_payload_bytes,0);
    assert.equal(stats.pending_r2_objects,0);
  });
});

test("remote catalogue change across actual workerd deployments notifies once and preserves the RPC", {timeout: 60000}, async (t) => {
  const persist = await mkdtemp(join(tmpdir(),"sms-workerd-catalogue-"));
  const oldRoot = await mkdtemp(join(tmpdir(),"sms-worker-old-catalogue-"));
  t.after(async()=>{ await rm(persist,{recursive:true,force:true}); await rm(oldRoot,{recursive:true,force:true}); });
  await cp(fileURLToPath(new URL("../src/",import.meta.url)),oldRoot,{recursive:true});
  const oldPath = join(oldRoot,"worker.js");
  const source = await readFile(oldPath,"utf8");
  const oldSource = source.replace("Short human-readable name for the note or file.","Earlier form of the tool description.");
  assert.notEqual(source,oldSource);
  await writeFile(oldPath,oldSource);
  const headers = { "Content-Type":"application/json", Accept:"application/json, text/event-stream", Authorization:"Bearer "+WRITER };
  let session, oldHash;
  async function send(mf, method, params={}, extra={}) {
    return mf.dispatchFetch("http://localhost/mcp",{method:"POST",headers:{...headers,...extra},body:JSON.stringify({jsonrpc:"2.0",id:9,method,params})});
  }
  await withWorker(persist,async mf=>{
    const init=await send(mf,"initialize",{protocolVersion:"2025-11-25"});
    session=init.headers.get("mcp-session-id");
    oldHash=init.headers.get("x-sms-toolset-hash");
    assert.ok(session);
    assert.equal((await init.json()).result.capabilities.tools.listChanged,true);
    const list=await send(mf,"tools/list",{},{"mcp-session-id":session});
    assert.equal(list.headers.get("x-sms-toolset-hash"),oldHash);
    assert.ok((await list.json()).result.tools);
    const db=await mf.getD1Database("DB");
    assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE name='sms_catalogue_receipts'").first(),null);
  },oldRoot);
  await withWorker(persist,async mf=>{
    const r=await send(mf,"tools/call",{name:"put",arguments:{name:"once.txt",text:"once"}},{"mcp-session-id":session});
    assert.equal(r.status,200);
    assert.notEqual(r.headers.get("x-sms-toolset-hash"),oldHash);
    assert.match(r.headers.get("content-type"),/text\/event-stream/);
    const events=(await r.text()).split("\n\n").filter(Boolean).map(block=>JSON.parse(block.split("\n").find(x=>x.startsWith("data: ")).slice(6)));
    assert.equal(events[0].method,"notifications/tools/list_changed");
    assert.equal(events[1].id,9);
    assert.ok(events[1].result.structuredContent.id);
    const list=await send(mf,"tools/list",{},{"mcp-session-id":session});
    assert.ok((await list.json()).result.tools);
    const ping=await send(mf,"ping",{},{"mcp-session-id":session});
    assert.equal((await ping.json()).id,9);
    const db=await mf.getD1Database("DB");
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sms_catalogue_receipts").first()).n,1);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM items").first()).n,1);
    assert.deepEqual(await migrationMarkers(db),[1,2,3,4],"receipt table does not raise storage schema version");
  });
  await withWorker(persist,async mf=>{
    const ping=await send(mf,"ping",{},{"mcp-session-id":session});
    assert.equal((await ping.json()).id,9,"old session receipt survives restart");
  });
});
