# Deploy your own Shared Memory on Cloudflare

[Home](../README.md) · [Free-tier costs](cloudflare-costs.md) · [Connect agents](connect-agents.md) · [Automatic updates](cloudflare-updates.md)

**One Cloudflare account, three resources, one HTTPS MCP URL.** You do not need a rented server, Docker, an external database, an extra domain or an embedding API.

```text
Agent -> Worker (/mcp) -> D1: metadata, FTS5 index, inline payloads <= 64 KiB
                      -> R2: larger originals
```

All resources belong to your Cloudflare account. The Worker (`cloudflare/src/worker.js`) is JavaScript without runtime package dependencies. It exposes a stateless JSON-RPC endpoint at `POST /mcp`, with Bearer authentication.

## Before you start

- A [Cloudflare account](https://dash.cloudflare.com/sign-up), verified email and access to its dashboard. Keep Workers on **Free** initially.
- [Git](https://git-scm.com/downloads), [Node.js](https://nodejs.org/en/download) 24 LTS, npm and OpenSSL. Node 24 also supports the built-in SQLite used by the local Worker tests.
- A client with custom Streamable HTTP MCP support and Bearer authentication, or the [local stdio adapter](local-stdio-e2e.md).

The service can cost $0/month at personal scale, but Cloudflare does not promise unlimited storage or traffic. R2 requires a billing profile and active usage-based subscription; use Standard, not Infrequent Access. Read [free-tier costs and safety limits](cloudflare-costs.md).

If you already deploy SMS, skip resource creation and first read [safe updates](cloudflare-updates.md). Never point a new installation at someone else's existing database or bucket.

## 1. Activate R2 and check the Workers plan

1. Sign in to the [Cloudflare Dashboard](https://dash.cloudflare.com/) and select the account where your memory will live.
2. Open **Workers & Pages**. Keep the Workers Free plan; SMS does not require the $5/month Workers Paid plan.
3. Open **Storage & databases → R2 → Overview**. If prompted, complete R2's checkout and add a primary payment method to your billing profile. This enables R2's free Standard usage plus billable overages. Do not select Infrequent Access.
4. Under **Workers & Pages** register a free `workers.dev` subdomain if Cloudflare prompts for one. You do not need to buy a domain.

Official Cloudflare instructions: [R2 activation](https://developers.cloudflare.com/r2/get-started/) and [billing profile](https://developers.cloudflare.com/billing/get-started/create-billing-profile/).

## 2. Download SMS and log in

Open a terminal. The shell commands below use Bash syntax (on macOS, you can enter `bash` first). Fork the [repository](https://github.com/Anton4ikk/shared-memory-storage) into your own GitHub account **before** cloning if you plan to configure automatic updates later; substitute the URL of your fork.

```bash
git clone https://github.com/Anton4ikk/shared-memory-storage.git
cd shared-memory-storage/cloudflare

node --version
npx wrangler --version
npx wrangler login
npx wrangler whoami
```

Wrangler is Cloudflare's CLI. When npm asks whether to install Wrangler for this command, confirm only if it is the official `wrangler` package. The login opens your browser; approve access to your Cloudflare account. Ensure `whoami` lists the correct account. If you have multiple accounts, explicitly select yours when asked; you can also set `account_id` in your local Wrangler configuration.

## 3. Create D1 and R2 resources

Still in the `cloudflare/` folder, run:

```bash
npx wrangler d1 create sms-db
npx wrangler r2 bucket create sms-storage
```

Use new names if these already exist in your account. The R2 default is Standard; verify the storage class in the dashboard and leave public bucket access disabled. There is no need to issue an S3 key or make R2 public.

Wrangler prints a D1 database ID, for example `11111111-2222-3333-4444-555555555555` (an illustrative value only). Copy your real ID. Find it again under **Storage & databases → D1 → sms-db**, or use `npx wrangler d1 list`.

## 4. Set the Worker name and bindings

Open `cloudflare/wrangler.toml` in a text editor.

- Leave `main` and `compatibility_date` as supplied by the release.
- Choose a new Worker name, for example `sms-mcp`. If that name already exists in your account, use a unique name so you don't overwrite it.
- Replace `REPLACE_WITH_D1_DATABASE_ID` with the actual ID from step 3.
- If you changed the resource names, update `database_name` and `bucket_name` too.
- Keep the binding names `DB` and `BUCKET` exactly as written.

The relevant configuration should look like this:

```toml
name = "sms-mcp"
main = "src/worker.js"
# Keep the release's compatibility_date line here.

[[d1_databases]]
binding = "DB"
database_name = "sms-db"
database_id = "YOUR_ACTUAL_DATABASE_ID"

[[r2_buckets]]
binding = "BUCKET"
bucket_name = "sms-storage"
```

These bindings let the Worker access your storage internally. Never put passwords, Bearer tokens or encryption keys in `wrangler.toml`.

## 5. D1 initializes automatically

You can skip manual schema initialization. After the Worker is deployed and its tokens are set, the first authenticated, valid storage call initializes or upgrades the existing D1 schema automatically. The entry table, full-text index and revision history are created additively without rewriting stored entries. A successful `stats` call in step 7 confirms readiness.

For optional manual initialization of a fresh database, see [automatic database migrations](cloudflare-updates.md#4-automatic-database-migrations).

## 6. Deploy and configure private access

Deploy with Wrangler:

```bash
npx wrangler deploy
```

This creates the Worker and prints its URL, e.g. `https://sms-mcp.my-subdomain.workers.dev`. Before the secrets are set, a fresh Worker fails closed: authenticated operations cannot succeed.

Generate a random write token and save it in your password manager. Optionally generate a second, distinct token for read-only access. Each invocation produces a new 64-character hex token:

```bash
openssl rand -hex 32
openssl rand -hex 32
```

Now add your tokens as Worker secrets. Paste the corresponding token when Wrangler prompts; do not put it in source control.

```bash
npx wrangler secret put SMS_WRITE_TOKEN
# Optional: add the separately generated read token.
npx wrangler secret put SMS_READ_TOKEN
```

Alternatively use **Workers & Pages → your Worker → Settings → Variables and Secrets**, choose secret rather than plaintext variable, and deploy the updated secret configuration. See [Cloudflare's guide to Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/).

The required endpoint is the URL printed by Wrangler **plus /mcp**, for example:

```text
https://sms-mcp.my-subdomain.workers.dev/mcp
```

A browser tab visiting this address with GET will return 405: this is an MCP POST endpoint, not a website or a public file browser.

## 7. Check that the endpoint works

In the same terminal, use your real full MCP URL (including /mcp) and enter a token when prompted. These checks do not write dummy entries to your memory. The first valid storage call may apply an additive schema migration. Do not run them with shell tracing enabled.

```bash
SMS_URL="https://sms-mcp.my-subdomain.workers.dev/mcp"

# Without a token, expect HTTP 401.
curl -i -X POST "$SMS_URL" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"ping"}'

# Read token preferred, write token also works for these checks.
read -r -s -p "SMS token: " SMS_TOKEN
printf '\n'

# List tools.
curl -sS -X POST "$SMS_URL" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $SMS_TOKEN" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

# Confirm D1 and examine current storage usage.
curl -sS -X POST "$SMS_URL" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $SMS_TOKEN" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"stats","arguments":{}}}'

unset SMS_TOKEN
```

The response to the second request should include tools such as `put`, `search`, `get`, `list`, `stats`, `edit` and `history`. A successful third request contains current item counts and storage limits. Because tool errors can appear in JSON with HTTP 200, inspect the JSON for any errors as well as the HTTP status.

For a real handoff test, see [connect agents](connect-agents.md). Run that test in a disposable deployment or use a harmless note you intentionally want to keep: current entries are not automatically deleted.

## 8. Connect agents and check your usage

- In your compatible client, configure Streamable HTTP, the full `/mcp` URL and `Authorization: Bearer <your token>`.
- Give a write token only to an agent that should save information. A read-only token is sufficient for retrieval.
- See [client-specific options and caveats](connect-agents.md); keep tokens in the client's own secrets configuration, not the conversation.
- Check **Workers & Pages → your Worker → Metrics**, **D1 → your database → Metrics** and **R2 → Overview** regularly, and configure available usage and billing notifications. See [costs and quotas](cloudflare-costs.md).

You are done. No repository connection is required to run the service. If you want automatic code deployment when your own GitHub main branch changes, follow [automatic updates](cloudflare-updates.md).

## Configuration reference

| Binding | Type | Purpose |
| --- | --- | --- |
| `DB` | D1 Database | Metadata, FTS5 search, inline payloads up to 64 KiB by default. |
| `BUCKET` | R2 Bucket | Larger originals; use Standard storage and private bucket access. |

| Secret / variable | Default | Description |
| --- | --- | --- |
| `SMS_WRITE_TOKEN` | required | 32–256 Bearer-safe characters; read and write access. Worker fails closed if missing. |
| `SMS_READ_TOKEN` | optional | Distinct read-only Bearer token. |
| `SMS_ALLOWED_ORIGINS` | empty | Exact comma-separated allowed Origin header values. Non-browser clients typically omit Origin. This is an allowlist, not a general browser CORS implementation. |
| `SMS_MAX_BYTES` | 1048576 (1 MiB) | Maximum decoded bytes per item. |
| `SMS_INLINE_MAX_BYTES` | 65536 (64 KiB) | Payloads at or below this size stay in D1; larger ones go to R2. |
| `SMS_D1_WARN_BYTES` | 367001600 (350 MiB) | Warn about tracked D1 payloads. |
| `SMS_D1_MAX_BYTES` | 471859200 (450 MiB) | Refuse new writes estimated to exceed this D1 payload cap. |
| `SMS_R2_WARN_BYTES` | 1610612736 (1.5 GiB) | Warn about tracked R2 payloads. |
| `SMS_R2_MAX_BYTES` | 2147483648 (2 GiB) | Refuse new writes estimated to exceed this R2 payload cap. |

Defaults are built into the Worker. Only non-secret overrides belong in the `[vars]` section of `wrangler.toml`. See [Cloudflare billing limits and why the caps are not spending guarantees](cloudflare-costs.md).

## Troubleshooting

| Symptom | First check |
| --- | --- |
| 401 | Wrong/missing Bearer token. |
| 403 Origin not allowed | The client supplies an Origin header that is not allowlisted. Add only its exact trusted origin if needed. |
| 500 Server auth not configured | Missing or invalid write/read secret; both must be valid and distinct. |
| 404 or 405 | Use the exact `/mcp` endpoint via POST, not a browser GET or an SSE-only client. |
| D1 table not found | Step 5 may have initialized local D1. Check account, binding ID and `--remote`. |
| R2 not found | Check R2 activation, bucket name and `BUCKET` binding. |
| Tool not visible in client | Refresh/reconnect its MCP connection and check the supported transport and authentication. |
| Resource/quota error | Inspect Cloudflare's metrics and SMS `stats`; see [costs](cloudflare-costs.md). Do not increase caps blindly. |

## Development tests

The cloud Worker tests use in-process SQLite and require Node.js 24+; no live Cloudflare data is needed.

```bash
# From the repository root:
cd cloudflare
npm test
```

[Back to installation options](../INSTALL.md)


Optional: set up the [account-wide Cloudflare usage tool](cloudflare-usage.md) using a separately scoped read-only analytics token. Not required for storage or automatic upgrades.
