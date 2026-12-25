import test from "node:test";
import assert from "node:assert/strict";
import { cloudflareUsage, FREE_LIMITS } from "../src/usage.js";

const day = new Date("2026-12-25T13:00:00Z");
function cfg(n) { return { SMS_CF_ACCOUNT_ID: n.toString(16).padStart(32,"0"), SMS_CF_ANALYTICS_TOKEN: "dummy-secret-token-" + n }; }
const rows = {
  workersInvocationsAdaptive: [{ sum: { requests: 85600, errors: 2 } }],
  d1AnalyticsAdaptiveGroups: [{ sum: { rowsRead: 4_800_000, rowsWritten: 100_000 } }],
  d1StorageAdaptiveGroups: [{ dimensions: {databaseId: "private-db1"}, max: {databaseSizeBytes: 123000000} }, { dimensions: {databaseId: "private-db2"}, max: {databaseSizeBytes: 200000000} }],
  r2OperationsAdaptiveGroups: [
    { dimensions: {actionType: "PutObject"}, sum: {requests: 17} },
    { dimensions: {actionType: "get_object"}, sum: {requests: 25} },
    { dimensions: {actionType: "DeleteObject"}, sum: {requests: 3} },
    { dimensions: {actionType: "unknown"}, sum: {requests: 11} },
  ],
  r2StorageAdaptiveGroups: [{ dimensions: {bucketName: "secret bucket"}, max: {payloadSize: 2000000000, metadataSize: 100} }],
};
function makeFetcher(overrides = {}) {
  const calls = [];
  const fetcher = async (url, opts) => {
    const body = JSON.parse(opts.body);
    const node = Object.keys(rows).find(name => body.query.includes(name + "("));
    assert.equal(url, "https://api.cloudflare.com/client/v4/graphql");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.method, "POST");
    assert.ok(opts.signal instanceof AbortSignal);
    assert.ok(node);
    calls.push({ node, opts, body });
    if (typeof overrides[node] === "function") return overrides[node]();
    return Response.json({ data: {viewer: {accounts: [{[node]: overrides[node] ?? rows[node]}]}}, errors: null });
  };
  return { calls, fetcher };
}

test("usage aggregates provider rows, windows, thresholds, unknown billing and no names/secrets", async () => {
  const { calls, fetcher } = makeFetcher();
  const env = cfg(1);
  const got = await cloudflareUsage(env, fetcher, day);
  assert.equal(got.status, "estimated");
  assert.equal(calls.length, 5);
  assert.ok(calls.every(c => c.opts.headers.authorization === "Bearer " + env.SMS_CF_ANALYTICS_TOKEN));
  assert.ok(calls.every(c => c.body.variables.account === env.SMS_CF_ACCOUNT_ID));
  assert.equal(calls.find(c=>c.node==="workersInvocationsAdaptive").body.variables.start,"2026-12-25T00:00:00.000Z");
  assert.equal(calls.find(c=>c.node==="d1AnalyticsAdaptiveGroups").body.variables.day,"2026-12-25");
  assert.equal(calls.find(c=>c.node==="r2OperationsAdaptiveGroups").body.variables.start,"2026-12-01T00:00:00.000Z");
  assert.equal(got.workers.values.requests.percent_of_free_reference, 85.6);
  assert.equal(got.workers.values.requests.warning, "high");
  assert.equal(got.d1_rows.values.rows_read.warning, "critical");
  assert.equal(got.d1_rows.values.rows_written.warning, "at_or_over");
  assert.equal(got.free_reference_limits.d1_account_bytes, 5_000_000_000);
  assert.equal(got.d1_storage.values.observed_database_peak_bytes_sum, 323000000);
  assert.equal(got.d1_storage.values.current_account_bytes,null);
  assert.equal(got.r2_ops.values.classified_class_a_estimate,17);
  assert.equal(got.r2_ops.values.classified_class_b_estimate,25);
  assert.equal(got.r2_ops.values.unclassified_operations,11);
  assert.equal(got.r2_ops.values.standard_billed_class_a,null);
  assert.equal(got.r2_storage.values.billed_standard_gb_month,null);
  assert.equal(got.r2_storage.values.observed_bucket_peak_payload_bytes_sum,2_000_000_000);
  assert.doesNotMatch(JSON.stringify(got), /private-db|secret bucket|dummy-secret-token/);
});

test("only successful aggregates cached per account and credential, expiry and UTC rollover", async () => {
  const { calls, fetcher } = makeFetcher();
  const env = cfg(2);
  await cloudflareUsage(env, fetcher, day);
  const warm = await cloudflareUsage(env, fetcher, new Date(day.getTime()+1000));
  assert.equal(calls.length,5);
  assert.equal(warm.workers.cached,true);
  assert.equal(warm.workers.as_of,day.toISOString());
  await cloudflareUsage({...env,SMS_CF_ANALYTICS_TOKEN:"different"},fetcher,day);
  await cloudflareUsage(cfg(3),fetcher,day);
  assert.equal(calls.length,15);
  await cloudflareUsage(env,fetcher,new Date(day.getTime()+300001));
  assert.equal(calls.length,20);
  const before = new Date("2027-01-31T23:59:59Z");
  await cloudflareUsage(cfg(4),fetcher,before);
  await cloudflareUsage(cfg(4),fetcher,new Date(before.getTime()+2000));
  assert.equal(calls.length,30);
});

test("provider failures are sanitized, not cached, and don't suppress other datasets", async () => {
  const env=cfg(5);
  const { calls, fetcher }=makeFetcher({
    d1AnalyticsAdaptiveGroups: ()=>Response.json({errors:[{message:"private token dummy-secret-token-5"}]}),
    r2StorageAdaptiveGroups: ()=>new Response("billing secret", {status:403}),
  });
  const got=await cloudflareUsage(env,fetcher,day);
  assert.equal(got.status,"partial");
  assert.equal(got.d1_rows.values,null);
  assert.equal(got.r2_storage.status,"unavailable");
  assert.equal(got.workers.status,"estimated");
  assert.doesNotMatch(JSON.stringify(got),/private token|billing secret|dummy-secret-token/);
  await cloudflareUsage(env,fetcher,new Date(day.getTime()+1000));
  assert.equal(calls.length,7);
});

test("empty, malformed, oversized groups not silently zeroed; disabled config makes no calls", async () => {
  const { calls, fetcher }=makeFetcher({
    workersInvocationsAdaptive: [],
    d1AnalyticsAdaptiveGroups: [{ sum:{rowsRead:null,rowsWritten:0} }],
    d1StorageAdaptiveGroups: Array.from({length:1000},(_,i)=>({ dimensions:{databaseId:String(i)},max:{databaseSizeBytes:1} })),
    r2OperationsAdaptiveGroups: ()=>new Response("x".repeat(513*1024)),
    r2StorageAdaptiveGroups: ()=>{throw Error("transport secret");},
  });
  const got=await cloudflareUsage(cfg(6),fetcher,day);
  assert.equal(got.status,"unavailable");
  assert.equal(got.workers.values,null);
  assert.equal(got.d1_rows.values,null);
  assert.equal(got.r2_ops.values,null);
  assert.equal((await cloudflareUsage({},fetcher,day)).status,"not_configured");
  assert.equal((await cloudflareUsage({...cfg(7),SMS_CF_ACCOUNT_ID:"invalid"},fetcher,day)).status,"not_configured");
  assert.equal(calls.length,5);
});
