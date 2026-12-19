# Install Shared Memory MCP

Choose between the serverless Cloudflare Worker deployment (no VPS required) or the self-hosted Python + SQLite server. All paths expose the same Streamable HTTP MCP endpoint at `/mcp` with Bearer authentication.

| Path | Endpoint | Where data lives |
| --- | --- | --- |
| [Cloudflare Worker + D1 + R2](docs/cloudflare-worker.md) | `https://<worker>.workers.dev/mcp` | Cloudflare D1 (index + notes <= 64 KiB) and R2 (> 64 KiB) |
| [Linux VPS with Caddy](docs/linux-vps.md) | `https://sms.example.com/mcp` | VPS Docker volume (SQLite) |
| [Cloudflare Tunnel to Linux VPS](docs/cloudflare.md) | `https://sms.example.com/mcp` | VPS Docker volume (SQLite) |
| [Local: Docker or Python](docs/local.md) | `http://127.0.0.1:8000/mcp` | Local disk or Docker volume (SQLite) |
| [Local stdio client (+ E2E)](docs/local-stdio-e2e.md) | Local stdio (`node client/src/stdio.mjs`) | Remote Worker or VPS (encrypted client-side when `SMS_E2E_KEY` is set) |

For hosted agents, use HTTPS and a client that accepts `Authorization: Bearer <token>`. A loopback URL is not reachable by cloud clients. See [configuration](docs/configuration.md) before sharing access.

The self-hosted paths run the Python MCP server (`sms.py`) backed by SQLite. The [Cloudflare Worker path](docs/cloudflare-worker.md) runs a zero-dependency JavaScript Worker (`cloudflare/src/worker.js`) backed by D1 (with FTS5) and R2, and adds a read-only `stats` tool with configurable storage safety caps.

For corporate networks with TLS inspection or client-side encryption, use the [local stdio client](docs/local-stdio-e2e.md). When `SMS_E2E_KEY` is set, it runs fail-closed: entry names, media types, payloads, and search keywords are encrypted locally with AES-256-GCM and an HMAC-SHA256 blind index before leaving your machine.
