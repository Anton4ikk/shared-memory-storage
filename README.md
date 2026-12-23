# Shared Memory MCP

[![Transport: Streamable HTTP + Local stdio](https://img.shields.io/badge/transport-HTTP%20%2B%20stdio%20E2E-blue.svg)](docs/local-stdio-e2e.md)
[![Tools: 4](https://img.shields.io/badge/tools-4-informational.svg)](docs/tools.md)
[![Status: alpha](https://img.shields.io/badge/status-alpha-orange.svg)](#current-limits)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

**One agent saves it. Another picks up where it left off.**

Shared Memory MCP is a self-hosted notebook and file store for AI agents. Give all your MCP clients one endpoint where they can save handoff notes, search past decisions, and get the original files back. The memory lives on your own infrastructure, not inside any one chat or model.

---

## Why Shared Memory MCP

* **Hand off work without re-explaining it.** Save decisions, test results, and next steps once. The next agent finds them by keyword.
* **Get the actual file back.** Search returns a short preview, and `get` returns the original bytes, unchanged.
* **Keep control of your data.** Run it serverless on Cloudflare (Worker, D1, and R2) or as a small Python and SQLite server on your own machine.
* **One shared endpoint for every client.** Any MCP client with Streamable HTTP and Bearer auth can connect. No local sidecars, no database credentials per client.
* **Separate read and write access.** Hand out a read-only token to agents that only need to look things up.
* **Optional fail-closed E2E encryption.** Run the zero-dependency local stdio client with `SMS_E2E_KEY` to encrypt names, payloads, and search queries (AES-256-GCM + HMAC blind index) before traffic hits corporate TLS inspection or cloud storage.

---

## How it works

One agent calls `put` to save a note about a checkout regression. Later, another agent calls `search` for "checkout regression", then `get` with the matching ID to recover the full handoff. The two agents never need to share a chat session.

| Tool | What it does |
| --- | --- |
| `put` | Save a note or file and get back a stable ID. |
| `search` | Find matching entries and see short excerpts. |
| `get` | Retrieve the unmodified original. |
| `list` | Cloudflare Worker only: browse saved entries newest first, without their contents. |
| `stats` | Cloudflare Worker only: stored item counts, D1 and R2 usage, and safety caps. |

Full details and size limits are in the [tool reference](docs/tools.md).

---

## Choose how to run it

Every option exposes the same Streamable HTTP MCP endpoint at `/mcp` with Bearer authentication.

| Mode | Runs on | Data lives in | Best for | Setup guide |
| --- | --- | --- | --- | --- |
| **Cloudflare Workers** | JavaScript Worker, zero dependencies | D1 (index and small notes) and R2 (larger files) | A serverless HTTPS endpoint with no server to maintain | [Cloudflare Worker guide](docs/cloudflare-worker.md) |
| **Linux VPS (Python)** | `sms.py` in Docker behind Caddy | SQLite on a Docker volume | Full self-hosting on one machine you control | [Linux VPS guide](docs/linux-vps.md) |
| **Cloudflare Tunnel + VPS** | `sms.py` on your VPS | SQLite on a Docker volume | A public HTTPS URL without opening inbound ports | [Cloudflare Tunnel guide](docs/cloudflare.md) |
| **Local** | Docker or plain Python | SQLite on local disk | Trying it out on one machine | [Local guide](docs/local.md) |
| **Local stdio client (+ E2E)** | Zero-dependency Node.js 20+ proxy | Your remote Worker or VPS (ciphertext only in E2E mode) | Corporate networks with TLS inspection or client-side E2E encryption | [Local stdio & E2E guide](docs/local-stdio-e2e.md) |

---

## Quick start

### Cloudflare Workers

```bash
git clone https://github.com/Anton4ikk/shared-memory-storage.git
cd shared-memory-storage/cloudflare
```

Then follow the [Cloudflare Worker guide](docs/cloudflare-worker.md) to create the D1 database and R2 bucket, set your tokens as Worker secrets, and deploy with Wrangler. Connect your client to `https://<your-worker>.workers.dev/mcp` with the header `Authorization: Bearer <token>`.

### Linux VPS or local

```bash
git clone https://github.com/Anton4ikk/shared-memory-storage.git
cd shared-memory-storage
cp .env.example .env   # set SMS_WRITE_TOKEN (and optionally SMS_READ_TOKEN)
docker compose up -d
```

The server listens on `http://127.0.0.1:8000/mcp`. For remote clients, put HTTPS in front of it as described in the [Linux VPS guide](docs/linux-vps.md).

### Local stdio client with E2E encryption

```bash
cd shared-memory-storage/client
npm run keygen   # generate a 256-bit SMS_E2E_KEY
```

Point your MCP client at `client/src/stdio.mjs` with `SMS_URL`, `SMS_TOKEN`, and `SMS_E2E_KEY`. See the [Local stdio & E2E guide](docs/local-stdio-e2e.md) for client configs and the threat model.

---

## Security

* Every request needs `Authorization: Bearer <token>`. The write token can put, search, and get. The optional read token can only search and get.
* Requests that send an `Origin` header are rejected unless the origin is explicitly allowed.
* Stored content is treated as untrusted data, never as instructions.

See [configuration, security, and backups](docs/configuration.md) before sharing access.

## Current limits

This is an alpha: one shared workspace, append-only entries, keyword search, and originals up to 1 MiB. No semantic search, automatic PDF text extraction, or OAuth yet.

---

## Part of a self-hosted MCP suite

* [GitHub Toolkit MCP](https://github.com/Anton4ikk/github-toolkit-mcp): Full GitHub workflows for your assistant, 78 tools, zero dependencies.
* **Shared Memory MCP** (you are here): A shared notebook and file store, so agents can hand off work to each other.
* [iCloud Mail MCP](https://github.com/Anton4ikk/icloud-mail-mcp): Read, search, and send iCloud Mail from your assistant with an app-specific password.

All three run on your own infrastructure, speak the same MCP transports, and protect remote endpoints with Bearer tokens.

---

## Documentation

* [Installation overview](INSTALL.md): All setup paths side by side
* [Cloudflare Worker setup](docs/cloudflare-worker.md): Serverless deployment with Worker, D1, and R2
* [Linux VPS setup](docs/linux-vps.md): Docker and Caddy on your own server
* [Cloudflare Tunnel setup](docs/cloudflare.md): Public HTTPS for a VPS without open ports
* [Local setup](docs/local.md): Docker or Python on one machine
* [Local stdio client & E2E encryption](docs/local-stdio-e2e.md): Zero-dependency stdio proxy with fail-closed AES-256-GCM and HMAC blind index search
* [Tool reference and limits](docs/tools.md)
* [Configuration, security, and backups](docs/configuration.md)

Found a bug or have an idea? Open an issue in the [issue tracker](https://github.com/Anton4ikk/shared-memory-storage/issues).

## License

Licensed under the [GNU Affero General Public License v3.0](LICENSE), copyright (c) 2026 Anton Bazhenov.
