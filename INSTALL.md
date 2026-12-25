# Install Shared Memory MCP

**First time? Start with [Cloudflare Workers + D1 + R2](docs/cloudflare-worker.md).** It requires no server, custom domain, or paid Workers plan. Personal usage can stay at $0/month when all applicable free allowances are respected. R2 requires activation with billing details; [understand the limits and overages](docs/cloudflare-costs.md) before enabling it.

| Path | Endpoint | Where data lives |
| --- | --- | --- |
| [Cloudflare Worker + D1 + R2](docs/cloudflare-worker.md) | `https://<worker>.<subdomain>.workers.dev/mcp` | Cloudflare D1 (index + notes up to 64 KiB) and R2 (larger originals) |
| [Linux VPS with Caddy](docs/linux-vps.md) | `https://sms.example.com/mcp` | VPS Docker volume (SQLite) |
| [Cloudflare Tunnel to Linux VPS](docs/cloudflare.md) | `https://sms.example.com/mcp` | VPS Docker volume (SQLite) |
| [Local: Docker or Python](docs/local.md) | `http://127.0.0.1:8000/mcp` | Local disk or Docker volume (SQLite) |
| [Local stdio client (+ E2E)](docs/local-stdio-e2e.md) | Local stdio (`node client/src/stdio.mjs`) | Remote Worker or VPS (client-encrypted entries when `SMS_E2E_KEY` is set) |

For hosted agents use HTTPS and a client that accepts `Authorization: Bearer <token>`. A loopback URL is not reachable by cloud clients. See the [client compatibility guide](docs/connect-agents.md) and [configuration](docs/configuration.md).

The self-hosted paths run the Python MCP server (`sms.py`) backed by SQLite. The Cloudflare Worker (`cloudflare/src/worker.js`) uses D1 with FTS5 and R2, and includes the read-only `list` and `stats` tools. An optional [Cloudflare Builds integration](docs/cloudflare-updates.md) deploys changes from your own main branch.

For client-side encryption, use the [local stdio client](docs/local-stdio-e2e.md). If `SMS_E2E_KEY` is configured, the client encrypts original names, media types and payloads locally with AES-256-GCM and uses HMAC-SHA256 blind-index tokens for keyword search. Direct cloud agents cannot decrypt those entries.

Return to the [project overview](README.md).
