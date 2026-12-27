# Shared Memory MCP

[![Hosting: $0 within free limits](https://img.shields.io/badge/hosting-%240%20within%20free%20limits-brightgreen.svg)](docs/cloudflare-costs.md)
[![Transport: HTTP + stdio](https://img.shields.io/badge/transport-HTTP%20%2B%20stdio-blue.svg)](docs/connect-agents.md)
[![MCP tools](https://img.shields.io/badge/MCP-tools-informational.svg)](docs/tools.md)
[![Status: alpha](https://img.shields.io/badge/status-alpha-orange.svg)](#current-limits)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

**One memory for your AI agents. Yours to keep. $0/month to host within Cloudflare's free allowances.**

Your GPT, Claude, Grok and Gemini agents don't have to start from scratch. Give their MCP-compatible clients a shared memory where one saves a decision, another retrieves the original file, and the next continues the work. No shared chat, single model provider, or extra memory subscription required.

[**Deploy on Cloudflare →**](docs/cloudflare-worker.md) · [Connect your agents](docs/connect-agents.md) · [Compare hosting options](INSTALL.md)

## Why Shared Memory MCP?

- **Free personal cloud memory.** Run it on Cloudflare Workers Free with D1 and R2 Standard free usage. No VPS, Docker host, paid database, or custom domain required. Check [allowances and billing](docs/cloudflare-costs.md): R2 activation needs a billing profile and overages can cost money.
- **SMS-aware tool discovery.** Tool descriptions and MCP server instructions distinguish SMS (“общая память”) from a model’s private memory. A compatible host can use this guidance; [set a host instruction](docs/connect-agents.md#make-agents-recognize-shared-memory) if needed.
- **No model lock-in.** Connect any client that supports stateless Streamable HTTP MCP and a fixed Bearer credential, or use the local stdio adapter. Switch the model without moving your shared notes.
- **Keep your own data.** Your Worker, your database, your bucket, your secrets. No project-operated SaaS, central SMS account, telemetry service, or external embedding API. You decide which agents receive access.
- **Automatic updates if you want them.** Authorize Cloudflare Builds for your own repository, then deploy changes automatically when its main branch updates. Compatible D1 schema migrations run automatically on the next authenticated storage call. [Here's how to stay up to date](docs/cloudflare-updates.md).
- **Save originals, not just summaries.** Keep handoff notes, bug evidence, decisions, small files and source excerpts. Correct a shared record without losing previous versions; compact deltas avoid duplicating near-identical originals: [versioned edits and history](docs/edit-history.md).
- **Conversation Handoff.** Continue a project in another agent using a compact summary (up to 4 KiB), caller-declared author, dates and version history. [Handoff guide](docs/conversation-handoff.md).
- **Storage Manager.** Find the entries that occupy the most retained payload space and explicitly delete one entry and all of its revisions when needed. [Storage guide](docs/storage-manager.md).
- **Optional local encryption and read-only access.** Independent read/write credentials; the local stdio client offers end-to-end encryption for entries shared between trusted local agents using the same key.

Model subscriptions and API usage are separate. Not every consumer chatbot accepts arbitrary MCP servers or fixed Bearer tokens. See [client requirements](docs/connect-agents.md) before configuring an agent.

## One endpoint, many agents

The agent's host selects tools in response to your request; SMS is not the host's own chat memory.

```mermaid
flowchart TB
    subgraph AGENTS["AI agents (compatible MCP hosts)"]
        direction LR
        GPT["GPT / Codex"]
        CLAUDE["Claude"]
        GROK["Grok"]
        GEMINI["Gemini"]
    end
    GPT --> DISCOVERY
    CLAUDE --> DISCOVERY
    GROK --> DISCOVERY
    GEMINI --> DISCOVERY
    DISCOVERY["SMS-aware tool selection<br/>MCP instructions + descriptions"]
    DISCOVERY -->|"Authenticated HTTPS /mcp"| WORKER
    subgraph CLOUD["Your Cloudflare account"]
        direction TB
        WORKER["SMS Worker<br/>Authenticated MCP endpoint"]
        WORKER --> MEMORY["Memory<br/>Search · versioned notes"]
        WORKER --> HANDOFF["Conversation Handoff<br/>Project state · author · date"]
        WORKER --> MANAGER["Storage Manager<br/>Top entries · confirmed deletion"]
        MEMORY --> D1[("D1<br/>Notes · handoffs · search index<br/>Metadata · compact history · deletion queue")]
        MEMORY --> R2[("R2<br/>Larger originals<br/>History checkpoints")]
        HANDOFF --> D1
        MANAGER --> D1
        MANAGER -->|"Queued cleanup"| R2
    end
    classDef agent fill:#164e63,stroke:#22d3ee,color:#fff;
    classDef server fill:#1e40af,stroke:#60a5fa,color:#fff;
    classDef storage fill:#065f46,stroke:#34d399,color:#fff;
    class GPT,CLAUDE,GROK,GEMINI agent;
    class DISCOVERY,WORKER,MEMORY,HANDOFF,MANAGER server;
    class D1,R2 storage;
```

Tool selection is a client-side behavior, not an extra proxy or AI service. Each agent connects directly to the same endpoint; a host that ignores MCP guidance may still need a user instruction.

D1 holds metadata, keyword search and payloads up to 64 KiB by default. Larger originals use R2, with a default 1 MiB per-entry limit. No file is sent to a separate SMS backend.

Hosting in your Cloudflare account means that you own and control the resources, not that only you can ever see the data. Cloudflare processes plaintext entries, and any authorized agent/model may read and process the contents it retrieves. If you need the storage provider not to see original contents, use the [local encrypted mode](docs/local-stdio-e2e.md); direct cloud agents cannot decrypt those entries.

## How it works

1. Ask Claude to save a compact SMS conversation handoff for the project `checkout`: goal, decisions, results, open questions, next steps and references.
2. Open Codex or a different compatible agent and ask it to resume `checkout` from SMS.
3. It reads the latest state, retrieves referenced originals when needed, and continues. Save new state only when it changes, and act on retrieved contents only under the user’s authorization.
4. Check `top` to see which entries retain the most data; permanently delete only an individually confirmed ID and revision.

See [Conversation Handoff](docs/conversation-handoff.md) and [Storage Manager](docs/storage-manager.md).

### Core tools

| Tool | What it does |
| --- | --- |
| `put` | Save a note or original file, get a stable ID. |
| `search` | Find matching entries by keyword, with short excerpts. |
| `get` | Retrieve the original bytes for the current or a previous revision. |
| `edit` | Replace an entry without losing its previous versions. |
| `history` | Browse the complete revision history. |
| `list` | Cloudflare Worker: browse entries without downloading contents. |
| `stats` | Cloudflare Worker: inspect payload totals, observed physical D1 size and configured safety caps. |
| `usage` | Optional owner-access Cloudflare account-wide usage estimates; requires an independent read-only analytics token. [Setup](docs/cloudflare-usage.md) |
| `sms_handoff` | Save compact conversation state across agents, with author, dates and history (plaintext). |
| `sms_resume` | Read the latest state of a project and continue (plaintext). [Conversation Handoff](docs/conversation-handoff.md) |
| `top` | Find the ten heaviest entries including retained history and deltas. |
| `delete` | Explicitly delete one entry and its full history. [Storage Manager](docs/storage-manager.md) |

See the [tool reference](docs/tools.md) for all supported tools and limits.

## Choose where your memory lives

| Mode | Storage | Why choose it |
| --- | --- | --- |
| [**Cloudflare Workers (recommended)**](docs/cloudflare-worker.md) | D1 + R2 in your account | Your free-tier serverless HTTPS endpoint; no server maintenance. |
| [Linux VPS](docs/linux-vps.md) | SQLite in a Docker volume | Everything on one machine you control. |
| [Cloudflare Tunnel + VPS](docs/cloudflare.md) | SQLite on your VPS | Public HTTPS without an inbound firewall port. |
| [Local](docs/local.md) | SQLite on disk | Try it privately on your computer. |
| [Local stdio client (+ E2E)](docs/local-stdio-e2e.md) | Existing Worker or VPS | Local agent bridge and optional client-side encryption. |

All server options expose `/mcp` over Streamable HTTP with Bearer authentication. For public access use HTTPS. The local adapter is an optional client, not another storage service.

## Quick start

### Cloudflare: start at $0/month

1. Create your own Cloudflare account and enable R2 Standard storage.
2. Create a D1 database, R2 bucket and Worker using the step-by-step guide.
3. Store your access tokens as Worker secrets.
4. Connect your agents to the resulting `https://<worker>.<subdomain>.workers.dev/mcp` endpoint.

[**Full deployment guide →**](docs/cloudflare-worker.md) · [Free-tier limits →](docs/cloudflare-costs.md) · [Automatic updates →](docs/cloudflare-updates.md)

### Linux VPS or local

```bash
git clone https://github.com/Anton4ikk/shared-memory-storage.git
cd shared-memory-storage
cp .env.example .env
# Set SMS_WRITE_TOKEN and optionally SMS_READ_TOKEN in .env.
docker compose up -d
```

The Python server listens on `http://127.0.0.1:8000/mcp`. For remote clients, follow the [Linux VPS HTTPS guide](docs/linux-vps.md). See [installation options](INSTALL.md) for other paths.

## Security

- Every request must authenticate with a Bearer token. The optional read-only token cannot write. Give it to agents that only need to retrieve memory.
- A token grants access to the whole workspace; there are no per-item permissions.
- Requests with an unapproved Origin header are rejected. Never remove authentication to make a client connect.
- Keep secrets out of Git, prompts and logs. Treat stored content as untrusted data.
- The [local encrypted adapter](docs/local-stdio-e2e.md) protects names, contents and keyword text before they reach remote storage, but not against a compromised local machine or an agent receiving plaintext.

See [configuration, security and backups](docs/configuration.md).

## Current limits

This is alpha software, designed for personal and small shared workspaces. Entries have stable IDs, keyword search and originals up to 1 MiB by default. Storage does not auto-expire; see the [tool reference](docs/tools.md) for available operations. No semantic search, automatic PDF text extraction, OAuth, or automatic import of chat histories. Agents must explicitly use the MCP tools to share relevant context.

Cloudflare usage limits and application payload safeguards are different: see [costs and quotas](docs/cloudflare-costs.md) to understand both.

## Part of a self-hosted MCP suite

- [GitHub Toolkit MCP](https://github.com/Anton4ikk/github-toolkit-mcp): GitHub workflows for your assistant.
- **Shared Memory MCP** (you are here): One shared memory for agents.
- [iCloud Mail MCP](https://github.com/Anton4ikk/icloud-mail-mcp): Read, search and send iCloud Mail from your assistant.

## Documentation

- [Installation overview](INSTALL.md)
- [Deploy on Cloudflare Workers, D1 and R2](docs/cloudflare-worker.md)
- [Cloudflare free-tier costs, limits and safeguards](docs/cloudflare-costs.md)
- [Automatic Cloudflare deployments and safe updates](docs/cloudflare-updates.md)
- [Connect your agents](docs/connect-agents.md)
- [Linux VPS](docs/linux-vps.md) · [Cloudflare Tunnel](docs/cloudflare.md) · [Local](docs/local.md)
- [Local stdio client and E2E encryption](docs/local-stdio-e2e.md)
- [Editing with durable history](docs/edit-history.md)
- [Conversation Handoff](docs/conversation-handoff.md) · [Storage Manager](docs/storage-manager.md)
- [Tools and limits](docs/tools.md) · [Configuration, security and backups](docs/configuration.md)
- [Tests and pull-request checks](docs/testing.md)

Found a bug or have an idea? Open an [issue](https://github.com/Anton4ikk/shared-memory-storage/issues).

## License

Licensed under the [GNU Affero General Public License v3.0](LICENSE), copyright (c) 2026 Anton Bazhenov.
