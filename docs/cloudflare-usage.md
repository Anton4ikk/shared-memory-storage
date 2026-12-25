# Optional Cloudflare account usage

[Home](../README.md) · [Costs](cloudflare-costs.md) · [Deployment](cloudflare-worker.md)

`stats` always works without any Cloudflare management API credentials in the
Worker. It reports this store's tracked payload totals, including revisions,
and the observed physical size of the bound D1 database (`d1_database_bytes`
from D1's result metadata, or null if unavailable). These are not account-wide
provider usage or billing metrics.

The optional `usage({})` tool reads aggregate Cloudflare Analytics for the
configured account. It is intentionally restricted to the SMS **write token**:
every holder of that token can view usage for unrelated projects in that
account when the feature is configured. Do not enable it for a workspace
shared with untrusted writers. Read-only token holders cannot invoke it.
No tool receives the Cloudflare token itself.

## Enable it (Cloudflare only)

1. In the Cloudflare dashboard, create an independent API token with permission
   **Account → Account Analytics → Read**, scoped to the one relevant account.
   Do not grant D1 write, R2 write, billing, global API key, or deployment rights.
   [Cloudflare token instructions](https://developers.cloudflare.com/analytics/graphql-api/getting-started/authentication/api-token-auth/).
2. Set `SMS_CF_ACCOUNT_ID` (the 32-character account ID) in Worker variables,
   or uncomment it in your local `wrangler.toml`.
3. Store the token as a **Worker Secret** named `SMS_CF_ANALYTICS_TOKEN`.
   Use the dashboard Variables and Secrets page, or run
   `npx wrangler secret put SMS_CF_ANALYTICS_TOKEN` in the Cloudflare Worker
   directory and paste the token at the prompt. Never commit it, put it in a
   note, paste it into an agent prompt, or send it to the MCP endpoint.
4. Save/deploy the Worker configuration, refresh the MCP tools list if
   necessary, and ask an authorized client to call `usage({})`.

Both settings are optional; if absent, `usage` returns `not_configured`.
To disable it, remove the secret and revoke the Cloudflare token when no
longer needed. Neither ordinary storage operations nor migrations use it.

## Interpret the results

Each dataset has its own status, time window, and requested end timestamp
(`as_of` when successful). Successful aggregates are cached for five minutes
per configuration/window per Worker isolate; cache loss on a cold isolate
is normal. Missing, truncated, unauthorized, malformed, or failed datasets
are unavailable rather than shown as zero. Analytics can be delayed or sampled,
so `as_of` is a query snapshot time, not proof all metrics through that time
have arrived. Cloudflare plan entitlements may also differ.

- Workers invocations and D1 rows: the UTC day to date; compare observed totals
  with published Free-plan daily reference limits. Percentages are estimates
  (warnings at 80%, 95%, and 100%). CPU is a per-invocation limit, not a daily quota.
- D1 storage: sum of observed per-database peaks on the UTC day, not the current
  account inventory. `stats` is more useful for the actual bound database size.
- R2 operations: counts during the **UTC calendar month to date**, classified
  where operation names match the published Class A/B/free lists. They combine
  storage classes and statuses, so cannot establish exact billed Standard
  operations. Unrecognized operations are counted separately. The calendar
  month may not match the billing cycle.
- R2 storage: sum of observed per-bucket payload and metadata peaks during the
  last 24 hours, across storage classes, not simultaneous live storage or GB-month.
  R2's 10 GB-month allowance covers Standard storage and uses average daily peaks
  across the billing period. Exact billed GB-month, exact remaining monthly
  allowance, and current inventory are not inferred from these analytics.

All limits are decimal provider bytes/GB; SMS's MiB/GiB payload caps are separate.
No prices, spend, or exact remaining quota are claimed. For the actual bill,
check [Cloudflare Billable Usage](https://developers.cloudflare.com/billing/manage/billable-usage/)
and configure budget alerts. The feature makes at most five bounded HTTPS
requests on a cold query, no background polling. It sends fixed aggregate
queries with account ID and timestamps only, never note text, names, IDs,
payloads, search terms, or arbitrary GraphQL supplied by clients. No external
SMS service or extra database is needed. It works through the local stdio
client with a Cloudflare backend, including E2E mode; Python/SQLite does not
have Cloudflare analytics.

Sources: [Workers metrics](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-workers-metrics/),
[D1 metrics](https://developers.cloudflare.com/d1/observability/metrics-analytics/),
[D1 metadata](https://developers.cloudflare.com/d1/worker-api/return-object/),
[R2 metrics](https://developers.cloudflare.com/r2/platform/metrics-analytics/),
[Analytics sampling](https://developers.cloudflare.com/analytics/graphql-api/sampling/),
[Analytics limits](https://developers.cloudflare.com/analytics/graphql-api/limits/),
[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/),
[D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/),
[R2 pricing](https://developers.cloudflare.com/r2/pricing/).
