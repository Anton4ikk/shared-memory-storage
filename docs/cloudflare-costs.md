# $0/month cloud memory: costs and limits

[Home](../README.md) · [Deploy](cloudflare-worker.md) · [Automatic updates](cloudflare-updates.md)

SMS is open-source software. Deployment on Cloudflare requires no paid Workers plan, external memory or embedding service, VPS or domain purchase. Hosting can cost $0/month within the applicable free allowances.

## Cloudflare free usage at a glance

Verified against Cloudflare documentation on 25 December 2026; values may change. The allowances are shared with other applicable workloads in your account, not reserved exclusively for SMS.

| Component | Free usage | Why it matters |
| --- | --- | --- |
| [Workers Free](https://developers.cloudflare.com/workers/platform/pricing/) | 100,000 requests/day; 10 ms CPU per invocation | Every MCP HTTP request counts, including initialization and polling. CPU limits also apply to large payloads and encoding. |
| [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) | 5 million rows read/day; 100,000 rows written/day | Queries, scans, FTS and index writes consume quota, not simply one unit per note. |
| [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) | 500 MB per DB; 5 GB aggregate account storage; at most 10 databases | Metadata, payloads and indexes all consume storage. Free Time Travel retention is 7 days. |
| [R2 Standard](https://developers.cloudflare.com/r2/pricing/) | 10 GB-month storage, 1 million Class A ops and 10 million Class B ops/month; no R2 egress charge | Larger files are stored here; puts are Class A operations and gets are Class B operations. |
| [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/) (optional) | 3,000 build minutes/month | Automatic deploys from Git can fit within Free too. |

Keep Workers Free. Requests to Workers or D1 can fail when quotas run out.

R2 Standard includes free usage in a metered subscription. Cloudflare requires a [billing profile and payment method](https://developers.cloudflare.com/billing/get-started/create-billing-profile/) to activate it, and can charge for usage over the free allowance. Infrequent Access storage is not covered by the Standard free tier. See [R2 activation](https://developers.cloudflare.com/r2/get-started/).

For example, 1 GB of R2 Standard data, 10,000 Class A operations and 100,000 Class B operations over a month are within these allowances. Workers and D1 have separate quotas.

The R2 Standard storage overage rate changes from $0.015 to $0.0185/GB-month for subscriptions started or restarted on/after January 1, 2027; existing pay-as-you-go subscriptions keep the old rate until March 15, 2027. Free usage stays the same according to [R2 pricing](https://developers.cloudflare.com/r2/pricing/). Check the live price page for rates and rounding of storage and operations.

## Application safeguards versus actual billing

The Worker has conservative defaults to limit **tracked payload bytes**. Query `stats` from any authorized client to see tracked counts, observed physical D1 bytes (via result metadata when available), and active limits.

| SMS setting | Warning | Refusal threshold |
| --- | ---: | ---: |
| D1 inline payload total | 350 MiB | 450 MiB |
| R2 payload total | 1.5 GiB | 2 GiB |

Individual payloads default to 1 MiB maximum. Payloads up to 64 KiB stay in D1; larger ones go to R2. Searchable index input is limited to 65,536 characters. The Worker also enforces a 2 MiB request-body limit; base64 and JSON overhead count toward it, and the optional encrypted client adds an envelope.

A put at the warning level returns a warning string. A put estimated to exceed a configured cap refuses the operation. These safeguards do not cap account-wide spending:

- D1's physical footprint includes metadata, duplicate searchable text, FTS index pages and database overhead, not just original bytes. It can reach 500 MB before SMS reaches the default 450 MiB payload cap.
- Concurrent writes can race the current usage estimate. Operations may also leave residual data if cross-service cleanup fails. SMS's counters do not track objects outside its own D1 index.
- Each put and edit scans current and historical payloads for totals, so a growing store can consume D1 read-row quota more quickly; `stats` polls also read rows. Historical data remains recoverable and counts at its physically retained size (snapshots and delta bytes). Compaction shifts small R2 revision patches into D1 and increases reconstruction reads/CPU; see [history](edit-history.md#compact-histories-060). Cold migration checks use a few D1 calls per binding; warm requests skip them. Avoid unnecessary `stats` polling and excessive tiny entries. The [local tool catalogue refresh](smart-tool-refresh.md) calls `tools/list`, not `stats`, and does not read D1 or R2.
- Other Workers, databases and buckets share Cloudflare allowances; retrieval operations and builds are separate from stored payload totals.
- Provider prices, free allowances and the behavior of paid plans may change.

To minimize cost, use Workers Free, R2 Standard and the default or lower D1/R2 caps in `wrangler.toml`. Leave headroom for database overhead. Compare `stats` against Cloudflare metrics before raising a cap.

## How to watch your usage

1. **Worker:** Workers & Pages → your Worker → Metrics. Watch requests and CPU limits.
2. **D1:** Storage & databases → D1 → your database → Metrics. Watch rows read/written and database size.
3. **R2:** Storage & databases → R2 → Overview. Check storage class, stored data and operation volumes.
4. **Billing:** Manage Account → Billing → Billable Usage → Create budget alert. Choose a low dollar threshold and your email. [Budget alerts](https://developers.cloudflare.com/billing/manage/budget-alerts/) are available to pay-as-you-go accounts; Cloudflare may also offer product-specific notifications. Alerts inform you; they don't guarantee blocking or a zero invoice. [Workers spending limits](https://developers.cloudflare.com/billing/manage/spend-management/) do not cover R2.
5. **SMS:** ask an authorized client to call `stats` when needed. For optional account-wide quota estimates, enable [`usage`](cloudflare-usage.md) with a separate read-only Cloudflare analytics token; it is restricted to the SMS write token. Use [Storage Manager](storage-manager.md) to identify the largest entries and explicitly delete an individual entry and all revisions after backup and approval. Pending R2 cleanup remains counted against the payload cap. Entries and histories are not automatically expired.

If you approach a quota, pause automated clients or reduce polling, investigate the real usage in Cloudflare, and decide before changing plans. Do not remove authentication or expose the bucket publicly.

If R2 activation or any risk of overages is unacceptable, choose the [local Python/SQLite installation](local.md), or host it on a machine you already control. A VPS and its network may have independent costs.

## Other costs

The free hosting estimate covers SMS within the Cloudflare allowances. AI clients, model subscriptions, inference, Internet access and optional domains have separate costs. Some consumer clients require a paid plan to connect an MCP server; see [client compatibility](connect-agents.md).

[Back to deployment](cloudflare-worker.md)
