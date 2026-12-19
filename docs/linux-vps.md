# Linux VPS with an HTTPS reverse proxy

This is the default deployment for remote clients: one Linux VPS, one public HTTPS endpoint, no Worker, tunnel, or separate database server.

```text
Agent → https://sms.example.com/mcp → Caddy on VPS → 127.0.0.1:8000 → SMS → SQLite on VPS disk
```

1. Install Docker with Compose and [Caddy](https://caddyserver.com/docs/install) on the VPS. Follow the [Docker Compose instructions](local.md#docker-compose) in the repository.
2. Point a DNS record like `sms.example.com` at the VPS. If using Cloudflare DNS for this setup, use **DNS only** for the direct Caddy path.
3. In the VPS provider's firewall and the host firewall (if enabled), allow inbound TCP **443** for HTTPS and **80** for Caddy's default HTTP redirects and certificate validation. Keep your management access intact. **Do not open 8000** or publish the container to all interfaces. SQLite is a file and has no port.
4. Configure Caddy with your real hostname:

```caddyfile
sms.example.com {
    @mcp path /mcp
    reverse_proxy @mcp 127.0.0.1:8000
    respond 404
}
```

Validate and reload your Caddy configuration. [Caddy handles certificates and HTTPS redirects](https://caddyserver.com/docs/automatic-https) when DNS and inbound connectivity are in place. If you already run an HTTPS proxy, use it instead of installing a second one; preserve the `Authorization` header and MCP requests.

Connect clients to `https://sms.example.com/mcp` with their Bearer token. From a separate network, check that the public route rejects unauthenticated requests:

```sh
curl -sS -o /dev/null -w '%{http_code}\n' https://sms.example.com/mcp
```

Expect `401`. Then confirm an authenticated MCP client can list tools. Use a second client to test `put` → `search` → `get`. [Plan backups](configuration.md#data-and-backups) before storing anything important.

Don't want inbound web ports on the VPS? Use the [Cloudflare Tunnel path](cloudflare.md).
