# Shared Memory Storage (SMS)

**One agent saves it. Another picks up where it left off.**

Shared Memory Storage is a self-hosted notebook and file store for AI agents. Give your MCP clients one endpoint where they can save handoff notes, search past decisions, and retrieve the original files. The memory lives on your own infrastructure, not in any one chat or model.

## Why SMS

- **Hand off work without re-explaining it.** Save decisions, test results, and next steps once. The next agent can find them by keyword.
- **Get the actual file back.** Search returns a short preview; Get returns the original bytes, unchanged.
- **Keep control of the data.** Run everything in SQLite on your own server or serverless on Cloudflare (Worker + D1 + R2). Give agents a read-only token when they don't need to write.
- **Connect to one shared endpoint.** Use MCP clients that support Streamable HTTP and Bearer authentication. No local sidecar or database credentials per client.

## What it looks like

One agent calls `put` to save a note about a checkout regression. Another agent calls `search` for "checkout regression," then `get` with the matching ID to recover the full handoff. The agents don't need to share a chat session.

| Tool | What it does |
| --- | --- |
| `put` | Save a note or file and receive a stable ID. |
| `search` | Find matching entries and see short excerpts. |
| `get` | Retrieve the unmodified original. |
| `stats` | *(Cloudflare Worker)* Inspect stored item counts, D1/R2 usage, and safety caps. |

## Choose how to run it

Pick either a single Linux VPS (Python + SQLite) or a serverless Cloudflare deployment (Worker + D1 + R2). Both expose the same Streamable HTTP MCP interface at `/mcp`.

| Deployment | Best for | Guide |
| --- | --- | --- |
| **Cloudflare Worker + D1 + R2** | Serverless HTTPS endpoint with no VPS or Docker to maintain | [Cloudflare Worker setup](docs/cloudflare-worker.md) |
| **Linux VPS + HTTPS proxy** | One machine for Python MCP, SQLite, and HTTPS | [Linux VPS setup](docs/linux-vps.md) |
| **Cloudflare Tunnel + Linux VPS** | Public HTTPS URL for a VPS without opening inbound web ports | [Cloudflare Tunnel setup](docs/cloudflare.md) |
| **Local Docker or Python** | Trying SMS on one machine | [Local setup](docs/local.md) |

See the [installation overview](INSTALL.md) to compare the options.

**Current alpha:** one shared workspace, append-only entries, keyword search, and originals up to 1 MiB. No semantic search, automatic PDF text extraction, or OAuth yet. Client compatibility depends on Streamable HTTP and Bearer header support.

## Documentation

- [Installation](INSTALL.md)
- [Cloudflare Worker + D1 + R2](docs/cloudflare-worker.md)
- [Tool reference and limits](docs/tools.md)
- [Configuration, security, and backups](docs/configuration.md)
- [Report an issue](https://github.com/Anton4ikk/shared-memory-storage/issues)
