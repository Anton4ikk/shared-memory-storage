# Install Shared Memory Storage

For remote clients, start with the [single Linux VPS setup](docs/linux-vps.md). It needs one host and one HTTPS endpoint; the database stays on disk next to the server.

All supported paths run the same Python MCP server and keep a SQLite database on the machine running it. All expose the same three tools via Streamable HTTP at `/mcp`.

| Path | Endpoint | Where data lives |
| --- | --- | --- |
| [Local: Docker or Python](docs/local.md) | `http://127.0.0.1:8000/mcp` | Local disk or Docker volume |
| [Linux VPS with Caddy](docs/linux-vps.md) | `https://sms.example.com/mcp` | VPS Docker volume |
| [Cloudflare Tunnel to Linux VPS](docs/cloudflare.md) | `https://sms.example.com/mcp` | VPS Docker volume |

For hosted agents, use HTTPS and a client that accepts `Authorization: Bearer <token>`. A loopback URL is not reachable by cloud clients. See [configuration](docs/configuration.md) before sharing access.

The Cloudflare path above runs **MCP on the VPS**, not inside a Worker. A Worker can be added later if it needs to own the public MCP interface. See the [architecture note](docs/cloudflare.md#proposed-native-worker-architecture).
