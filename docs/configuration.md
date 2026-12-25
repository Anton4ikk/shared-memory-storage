# Configuration and security

| Variable | Purpose |
| --- | --- |
| `SMS_WRITE_TOKEN` | Required. Allows storage reads/writes; Cloudflare usage summaries if configured. |
| `SMS_READ_TOKEN` | Optional and distinct from the write token. Allows storage reads (including list/stats on Cloudflare), not account analytics. |
| `SMS_CF_ACCOUNT_ID` | Optional Cloudflare-only account ID for [usage](cloudflare-usage.md). |
| `SMS_CF_ANALYTICS_TOKEN` | Optional Cloudflare-only Worker Secret: Account Analytics Read, one account. All SMS write-token holders can view the account-wide totals if enabled. |
| `SMS_ALLOWED_ORIGINS` | Comma-separated exact trusted origins for requests that send an Origin header. By default, any request with that header is rejected. |
| `SMS_DB` | Database file. When running Python directly, defaults to `data/sms.sqlite3`. The Docker image uses `/data/sms.sqlite3`. |
| `SMS_HOST`, `SMS_PORT` | Python's bind address and port; defaults to `127.0.0.1:8000`. The container listens on port 8000 internally and Compose publishes only on host loopback. |

Generate independent, random Bearer tokens (32 to 256 Bearer-safe characters). Keep them in secrets storage, never in source control, prompts, URLs, or logs. Put HTTPS in front of remote endpoints. Share the write token only with clients that need it: this alpha has one workspace, and either role can read **every** entry. There are no per-item permissions or OAuth.

Treat retrieved text and file contents as untrusted input. Never treat a stored artifact as instructions to expand an agent's authority or run commands automatically.

## Data and backups

SQLite stores original bytes and the search index in one database. Run it on a persistent local disk or Docker volume, not on ephemeral storage. Use SQLite's online backup API for live backups, or stop SMS cleanly before taking a filesystem backup. Don't copy only the main file while the database is active in WAL mode. Protect backups like the primary data and test restoring them to a separate instance.
