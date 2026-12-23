# Cloudflare Worker + D1 + R2

Run Shared Memory Storage completely on Cloudflare with no VPS, Docker, or long-running Python process.

```text
Agent -> Cloudflare Worker (/mcp) -> D1 (metadata, FTS5 index, small notes <= 64 KiB)
                                  -> R2 (files and payloads > 64 KiB)
```

The Worker is pure ESM JavaScript with zero external dependencies (`cloudflare/src/worker.js`). It exposes the same stateless Streamable HTTP MCP protocol at `POST /mcp` with Bearer token authentication (`write` and optional `read` roles), plus a `stats` tool for checking storage usage against built-in safety caps.

## Prerequisites

- A Cloudflare account with Workers, D1, and R2 enabled.
- Node.js 20+ (24+ includes `node:sqlite` for running the local unit tests).
- Wrangler CLI (`npx wrangler`) logged in to your Cloudflare account, or equivalent Cloudflare API access.

## 1. Create the D1 database and R2 bucket

```bash
cd cloudflare
npx wrangler d1 create sms-db
npx wrangler r2 bucket create sms-storage
```

Copy the `database_id` printed by `wrangler d1 create` into `cloudflare/wrangler.toml`.

## 2. Apply the database schema

Apply `cloudflare/schema.sql` to create the `items` table and the FTS5 virtual table `items_search`:

```bash
npx wrangler d1 execute sms-db --remote --file=./schema.sql
```

## 3. Configure secrets

Generate two distinct 32-byte random tokens (at least 32 bearer-safe characters each; `SMS_READ_TOKEN` is optional, and must differ from `SMS_WRITE_TOKEN`):

```bash
openssl rand -hex 32
openssl rand -hex 32
```

Upload them as Worker secrets:

```bash
npx wrangler secret put SMS_WRITE_TOKEN
npx wrangler secret put SMS_READ_TOKEN
```

## 4. Deploy the Worker

```bash
npx wrangler deploy
```

Your MCP endpoint will be live at `https://<worker-name>.<your-subdomain>.workers.dev/mcp` (or on a custom route/domain if you configure one in `wrangler.toml`).

## Bindings and environment variables

Required bindings in `wrangler.toml`:

| Binding | Type | Purpose |
| --- | --- | --- |
| `DB` | D1 Database | Stores item metadata, FTS5 search index, and inline payloads up to 64 KiB. |
| `BUCKET` | R2 Bucket | Stores payloads larger than 64 KiB under `items/<id>`. |

Required and optional secrets / vars:

| Name | Required | Default | Description |
| --- | --- | --- | --- |
| `SMS_WRITE_TOKEN` | Yes | none | Bearer token with read and write access (32 to 256 chars). Worker fails closed (HTTP 500) if missing. |
| `SMS_READ_TOKEN` | No | none | Optional read-only Bearer token. Must differ from `SMS_WRITE_TOKEN`. |
| `SMS_ALLOWED_ORIGINS` | No | empty | Comma-separated allowed `Origin` header values for browser clients. Non-browser clients omit `Origin`. |
| `SMS_MAX_BYTES` | No | `1048576` (1 MiB) | Maximum decoded payload size per item. |
| `SMS_INLINE_MAX_BYTES` | No | `65536` (64 KiB) | Payloads at or below this size stay inline in D1; larger payloads go to R2. |
| `SMS_D1_WARN_BYTES` | No | `367001600` (350 MiB) | Soft warning threshold for total D1 payload bytes; `put` adds a `warning` field. |
| `SMS_D1_MAX_BYTES` | No | `471859200` (450 MiB) | Hard safety cap for total D1 payload bytes (leaves headroom under the 500 MB Free D1 limit). |
| `SMS_R2_WARN_BYTES` | No | `1610612736` (1.5 GiB) | Soft warning threshold for total R2 payload bytes; `put` adds a `warning` field. |
| `SMS_R2_MAX_BYTES` | No | `2147483648` (2.0 GiB) | Hard safety cap for total R2 payload bytes (adjust to match your account's R2 budget). |

## Built-in free-tier safety caps and `stats`

Every `put` checks current tracked payload totals in D1 before writing:

- Once usage crosses the warn threshold, `put` still succeeds and includes a `warning` string in its response.
- If a write would exceed the max cap, `put` refuses the write with an error before touching R2 or D1.
- Call the read-only `stats` tool at any time to inspect `total_items`, `d1_items`, `r2_items`, `d1_payload_bytes`, `r2_payload_bytes`, and the active `limits`.

You can also enable Cloudflare account billing/usage notifications in the Cloudflare dashboard for email alerts.

## Local tests

Run the unit test suite (requires Node.js 24+ with built-in `node:sqlite`):

```bash
cd cloudflare
npm test
```

## Verify the live endpoint

Replace `<URL>` and `<WRITE_TOKEN>` with your deployed Worker URL and token:

```bash
# 1. Confirm unauthenticated requests return 401
curl -i -X POST "<URL>/mcp" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"ping"}'

# 2. List tools (expect put, search, get, list, stats)
curl -sS -X POST "<URL>/mcp" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <WRITE_TOKEN>" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

# 3. Check storage stats
curl -sS -X POST "<URL>/mcp" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <WRITE_TOKEN>" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"stats","arguments":{}}}'
```
