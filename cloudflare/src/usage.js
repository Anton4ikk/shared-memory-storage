// Optional account-wide estimates from Cloudflare Analytics. Never send note data,
// accept arbitrary queries, or return the provider's raw response/errors.
const API_URL = "https://api.cloudflare.com/client/v4/graphql";
const TTL_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 5_000;
const ROW_LIMIT = 1000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_CACHE_ENTRIES = 32;
const GB = 1_000_000_000;

export const FREE_LIMITS = Object.freeze({
  workers_requests_per_day: 100_000,
  workers_cpu_ms_per_invocation: 10,
  d1_rows_read_per_day: 5_000_000,
  d1_rows_written_per_day: 100_000,
  d1_account_bytes: 5 * GB,
  d1_database_bytes: 500_000_000,
  r2_standard_gb_month: 10,
  r2_standard_class_a_per_month: 1_000_000,
  r2_standard_class_b_per_month: 10_000_000,
});

// Queries deliberately use separate provider datasets so an unavailable field,
// permission, or plan entitlement does not invalidate unrelated metrics.
const QUERIES = Object.freeze({
  workers: `query SMSWorkers($account: string!, $start: Time!, $end: Time!) {
    viewer { accounts(filter: { accountTag: $account }) {
      workersInvocationsAdaptive(limit: 1000, filter: {datetime_geq: $start, datetime_lt: $end}) {
        sum { requests errors }
      }
    } }
  }`,
  d1_rows: `query SMSD1Rows($account: string!, $day: Date!) {
    viewer { accounts(filter: { accountTag: $account }) {
      d1AnalyticsAdaptiveGroups(limit: 1000, filter: {date_geq: $day, date_leq: $day}) {
        sum { rowsRead rowsWritten }
      }
    } }
  }`,
  d1_storage: `query SMSD1Storage($account: string!, $day: Date!) {
    viewer { accounts(filter: { accountTag: $account }) {
      d1StorageAdaptiveGroups(limit: 1000, filter: {date_geq: $day, date_leq: $day}) {
        dimensions { databaseId }
        max { databaseSizeBytes }
      }
    } }
  }`,
  r2_ops: `query SMSR2Operations($account: string!, $start: Time!, $end: Time!) {
    viewer { accounts(filter: { accountTag: $account }) {
      r2OperationsAdaptiveGroups(limit: 1000, filter: {datetime_geq: $start, datetime_lt: $end}) {
        dimensions { actionType }
        sum { requests }
      }
    } }
  }`,
  r2_storage: `query SMSR2Storage($account: string!, $start: Time!, $end: Time!) {
    viewer { accounts(filter: { accountTag: $account }) {
      r2StorageAdaptiveGroups(limit: 1000, filter: {datetime_geq: $start, datetime_lt: $end}) {
        dimensions { bucketName }
        max { payloadSize metadataSize }
      }
    } }
  }`,
});

const NODES = {
  workers: "workersInvocationsAdaptive",
  d1_rows: "d1AnalyticsAdaptiveGroups",
  d1_storage: "d1StorageAdaptiveGroups",
  r2_ops: "r2OperationsAdaptiveGroups",
  r2_storage: "r2StorageAdaptiveGroups",
};

const classA = new Set("listbuckets putbucket listobjects putobject copyobject completemultipartupload createmultipartupload lifecyclestoragetiertransition listmultipartuploads uploadpart uploadpartcopy listparts putbucketencryption putbucketcors putbucketlifecycleconfiguration".split(" "));
const classB = new Set("headbucket headobject getobject usagesummary getbucketencryption getbucketlocation getbucketcors getbucketlifecycleconfiguration".split(" "));
const free = new Set("deleteobject deletebucket abortmultipartupload".split(" "));

// Per-isolate cache of completed successful aggregates only. A digest separates
// configurations without retaining the analytics token. Never share promises or
// request-scoped I/O across requests. No guarantee that the isolate persists.
const cache = new Map();

function numeric(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
}

function sum(rows, path, key) {
  let total = 0;
  if (!rows.length) return null;
  for (const row of rows) {
    const value = row?.[path]?.[key];
    if (!numeric(value)) return null;
    total += value;
  }
  return numeric(total) ? total : null;
}

function quota(value, limit) {
  const percent = numeric(value) ? Math.round(value / limit * 10000) / 100 : null;
  return { observed: value, free_reference_limit: limit, percent_of_free_reference: percent,
    warning: percent === null ? null : percent >= 100 ? "at_or_over" : percent >= 95 ? "critical" : percent >= 80 ? "high" : null };
}

function summarize(kind, rows) {
  // No rows may mean no activity, delayed analytics or inaccessible data; do
  // not present an unknown as zero. Treat a full result limit as truncated.
  if (!Array.isArray(rows) || rows.length === 0 || rows.length >= ROW_LIMIT) return null;
  switch (kind) {
    case "workers": {
      const requests = sum(rows, "sum", "requests");
      const errors = sum(rows, "sum", "errors");
      if (requests === null || errors === null) return null;
      return { requests: quota(requests, FREE_LIMITS.workers_requests_per_day), errors };
    }
    case "d1_rows": {
      const read = sum(rows, "sum", "rowsRead"), written = sum(rows, "sum", "rowsWritten");
      if (read === null || written === null) return null;
      return { rows_read: quota(read, FREE_LIMITS.d1_rows_read_per_day),
        rows_written: quota(written, FREE_LIMITS.d1_rows_written_per_day) };
    }
    case "d1_storage": {
      const bytes = sum(rows, "max", "databaseSizeBytes");
      // Sum of observed peaks per database is not a current account inventory.
      const ids = new Set(rows.map(r => r?.dimensions?.databaseId));
      if (bytes === null || ids.size !== rows.length || [...ids].some(id => typeof id !== "string" || !id)) return null;
      return { observed_database_peak_bytes_sum: bytes, observed_databases: rows.length, current_account_bytes: null };
    }
    case "r2_ops": {
      let a = 0, b = 0, unclassified = 0, freeOps = 0;
      for (const row of rows) {
        const action = row?.dimensions?.actionType;
        const count = row?.sum?.requests;
        if (typeof action !== "string" || !numeric(count)) return null;
        const normalized = action.toLowerCase().replace(/[_-]/g, "");
        if (classA.has(normalized)) a += count;
        else if (classB.has(normalized)) b += count;
        else if (free.has(normalized)) freeOps += count;
        else unclassified += count;
      }
      if (![a,b,freeOps,unclassified].every(numeric)) return null;
      // Analytics combines classes and HTTP statuses and need not equal
      // billed Standard operations. Do not compare it as actual free usage.
      return { classified_class_a_estimate: a, classified_class_b_estimate: b,
        classified_free_operations: freeOps, unclassified_operations: unclassified,
        standard_billed_class_a: null, standard_billed_class_b: null };
    }
    case "r2_storage": {
      const bytes = sum(rows, "max", "payloadSize"), metadata = sum(rows, "max", "metadataSize");
      const buckets = new Set(rows.map(r => r?.dimensions?.bucketName));
      if (bytes === null || metadata === null || buckets.size !== rows.length || [...buckets].some(id => typeof id !== "string" || !id)) return null;
      // This is a sum of per-bucket observed peaks (all storage classes), not
      // a count of GB-months, or necessarily simultaneous/live storage.
      return { observed_bucket_peak_payload_bytes_sum: bytes, observed_bucket_peak_metadata_bytes_sum: metadata,
        observed_buckets: rows.length, current_standard_storage_bytes: null, billed_standard_gb_month: null };
    }
    default: return null;
  }
}

async function boundedJSON(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing body");
  const decoder = new TextDecoder();
  let total = 0, text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("Response too large");
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally { reader.releaseLock(); }
}

async function query(kind, account, token, vars, fetcher) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetcher(API_URL, {
      method: "POST",
      redirect: "error", // never forward credentials through a redirect
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify({ query: QUERIES[kind], variables: { account, ...vars } }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const body = await boundedJSON(response);
    if (body.errors && (!Array.isArray(body.errors) || body.errors.length)) return null;
    const accounts = body.data?.viewer?.accounts;
    if (!Array.isArray(accounts) || accounts.length !== 1) return null;
    return summarize(kind, accounts[0]?.[NODES[kind]]);
  } catch {
    // No original errors, queries, account identifiers or secrets in results.
    return null;
  } finally { clearTimeout(timeout); }
}

async function configKey(account, token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(account + ":" + token));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

function stored(key, now) {
  const entry = cache.get(key);
  if (!entry || entry.expires <= now) {
    cache.delete(key);
    return null;
  }
  return entry.result;
}

function store(key, result, now) {
  cache.delete(key);
  cache.set(key, { result, expires: now + TTL_MS });
  while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
}

export async function cloudflareUsage(env, fetcher = globalThis.fetch, now = new Date()) {
  const account = typeof env.SMS_CF_ACCOUNT_ID === "string" ? env.SMS_CF_ACCOUNT_ID.trim() : "";
  const token = typeof env.SMS_CF_ANALYTICS_TOKEN === "string" ? env.SMS_CF_ANALYTICS_TOKEN.trim() : "";
  if (!account || !token) return { status: "not_configured", message: "Optional Cloudflare usage requires SMS_CF_ACCOUNT_ID and SMS_CF_ANALYTICS_TOKEN." };
  if (!/^[0-9a-f]{32}$/i.test(account) || token.length > 256 || !/^[A-Za-z0-9._~+\/-]+={0,2}$/.test(token)) {
    return { status: "not_configured", message: "Invalid optional Cloudflare analytics configuration." };
  }
  const key = await configKey(account, token);
  const end = now.toISOString();
  const day = end.slice(0, 10);
  const dayStart = day + "T00:00:00.000Z";
  const monthStart = day.slice(0, 7) + "-01T00:00:00.000Z";
  const storageStart = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const jobs = [
    ["workers", day, {start: dayStart, end}, dayStart, "utc_day"],
    ["d1_rows", day, {day}, dayStart, "utc_day"],
    ["d1_storage", day, {day}, dayStart, "utc_day_observed_peaks"],
    ["r2_ops", day.slice(0, 7), {start: monthStart, end}, monthStart, "calendar_month_to_date_utc_not_billing_cycle"],
    ["r2_storage", day, {start: storageStart, end}, storageStart, "rolling_24h_observed_peaks"],
  ];
  const entries = await Promise.all(jobs.map(async ([kind, period, vars, start, window]) => {
    const cacheKey = key + ":" + kind + ":" + period;
    const existing = stored(cacheKey, now.getTime());
    if (existing) return [kind, { ...existing, cached: true }];
    const values = await query(kind, account, token, vars, fetcher);
    if (!values) return [kind, { status: "unavailable", cached: false, window, start, end, values: null }];
    const result = { status: "estimated", cached: false, as_of: end, window, start, end, values };
    store(cacheKey, result, now.getTime());
    return [kind, result];
  }));
  const sections = Object.fromEntries(entries);
  const successful = entries.filter(([, value]) => value.status === "estimated").length;
  return {
    status: successful === jobs.length ? "estimated" : successful ? "partial" : "unavailable",
    scope: "configured_cloudflare_account_all_resources",
    free_reference_limits: FREE_LIMITS,
    ...sections,
    caveats: [
      "Analytics can be sampled, delayed or unavailable depending on plan and token permissions. Free reference limits are not your subscription or an invoice; usage may include unrelated resources.",
      "Workers counts are observed invocations. CPU free limit is per invocation, not a daily total. D1 storage sums observed peaks, not the current account inventory.",
      "R2 classes are operation-name estimates across all storage classes and statuses, not exact billed Standard usage. Calendar month may differ from the billing cycle. Current bytes and GB-month are not interchangeable. Confirm charges in Cloudflare Billing > Billable Usage.",
    ],
  };
}
