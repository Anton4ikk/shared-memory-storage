# Shared Memory Storage (SMS)

**One agent saves it. Another picks up where it left off.**

Shared Memory Storage is a self-hosted notebook and file store for AI agents. Give your MCP clients one endpoint where they can save handoff notes, search past decisions, and retrieve the original files. The memory lives on your server, not in any one chat or model.

## Why SMS

- **Hand off work without re-explaining it.** Save decisions, test results, and next steps once. The next agent can find them by keyword.
- **Get the actual file back.** Search returns a short preview; Get returns the original bytes, unchanged.
- **Keep control of the data.** Notes, files, and the search index live in a single SQLite database on your machine. Give agents a read-only token when they don't need to write.
- **Connect to one shared endpoint.** Use MCP clients that support Streamable HTTP and Bearer authentication. No local sidecar or database credentials per client.

## What it looks like

One agent calls `put` to save a note about a checkout regression. Another agent calls `search` for “checkout regression,” then `get` with the matching ID to recover the full handoff. The agents don't need to share a chat session.

| Tool | What it does |
| --- | --- |
| `put` | Save a note or file and receive a stable ID. |
| `search` | Find matching entries and see short excerpts. |
| `get` | Retrieve the unmodified original. |

## Choose how to run it

**Start with one Linux VPS.** Run the MCP server and SQLite together, and expose only the HTTPS proxy. No Worker or separate database server is needed.

| Deployment | Best for | Guide |
| --- | --- | --- |
| **Local Docker or Python** | Trying SMS on one machine | [Local setup](docs/local.md) |
| **Linux VPS + HTTPS proxy (recommended for remote access)** | One machine for MCP, SQLite, and HTTPS | [Linux VPS setup](docs/linux-vps.md) |
| **Cloudflare Tunnel + Linux VPS** | One public HTTPS URL without opening inbound web ports on the VPS | [Cloudflare setup](docs/cloudflare.md) |

See the [installation overview](INSTALL.md) to compare the options. A **native Cloudflare Worker + VPS database** is a proposed architecture, not a supported install today.

**Current alpha:** one shared workspace, append-only entries, keyword search, and originals up to 1 MiB. No semantic search, automatic PDF text extraction, or OAuth yet. Client compatibility depends on Streamable HTTP and Bearer header support.

## Documentation

- [Installation](INSTALL.md)
- [Tool reference and limits](docs/tools.md)
- [Configuration, security, and backups](docs/configuration.md)
- [Report an issue](https://github.com/Anton4ikk/shared-memory-storage/issues)
