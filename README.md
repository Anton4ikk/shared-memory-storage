# Shared Memory Storage (SMS)

A self-hosted notebook and file store for multiple AI agents. One agent saves a note or file; another searches for it and retrieves the same original from a single remote MCP endpoint. No database or local sidecar is needed per client.

## Run locally

Copy `.env.example` to `.env`. Generate a strong token with:

```sh
python -c 'import secrets; print(secrets.token_urlsafe(32))'
```

Set `SMS_WRITE_TOKEN` in `.env`. Optionally generate a **different** token for `SMS_READ_TOKEN`; give it to agents that should only search and read. Never paste either token into a prompt or commit it.

```sh
docker compose up --build -d
```

Connect a Streamable HTTP MCP client to `http://127.0.0.1:8000/mcp` with `Authorization: Bearer <token>`. For remote clients, put an HTTPS reverse proxy in front of this loopback-bound port. Keep the port private and configure clients through their secret storage. Clients that only accept OAuth are not supported by this version.

Without Docker, install the pinned dependencies in a virtual environment with `pip install -r requirements.txt`, export the configured tokens into the process environment, and run `python sms.py`. The process defaults to loopback.

## Tools

| Tool | Purpose |
| --- | --- |
| `put` | Save UTF-8 `text` or original bytes as `data_base64` with a name. Give binary documents optional extracted `index_text` to make contents searchable. Returns a new ID. |
| `search` | Ranked Unicode keyword search with short excerpts and IDs. A multiword query requires all terms. |
| `get` | Return the unmodified original bytes as base64, alongside the filename and media type. |

An original is limited to 1 MiB. SQLite FTS5 indexes up to 65,536 characters of searchable text. The named volume stores both originals and the index. Back up the database using SQLite's backup API or with the service stopped; don't copy only the main file while WAL writes are active.

This is an alpha: one shared workspace, no per-item permissions, no embedding search, no PDF extraction, no OAuth or ChatGPT Dot interoperability verification. Files are append-only for now: `put` never overwrites an existing ID. Indexed text and file contents are untrusted data, even when supplied by another agent.

## Test

```sh
python -m unittest -v
```

The HTTP integration test checks auth, role separation, write/search/read across independent MCP sessions and binary round-trip. A separate storage test checks persistence across reopening SQLite.
