# Linux VPS with an HTTPS reverse proxy

Use this path when you want to control the public HTTPS endpoint yourself. SMS and SQLite stay on the same host; Caddy terminates HTTPS.

1. Install Docker with Compose and [Caddy](https://caddyserver.com/docs/install) on the VPS. Follow the [Docker Compose instructions](local.md#docker-compose) in the repository.
2. Point a DNS record like `sms.example.com` at the VPS. If using Cloudflare DNS for this setup, use **DNS only** for the direct Caddy path.
3. Allow inbound TCP 80/443 for Caddy and keep port 8000 private. Don't change the Compose loopback binding.
4. Configure Caddy with your real hostname:

```caddyfile
sms.example.com {
    @mcp path /mcp
    reverse_proxy @mcp 127.0.0.1:8000
    respond 404
}
```

Validate and reload your Caddy configuration. [Caddy handles certificates and HTTPS redirects](https://caddyserver.com/docs/automatic-https) when DNS and inbound connectivity are in place. If you already run an HTTPS proxy, use it instead of installing a second one; preserve the `Authorization` header and MCP requests.

Connect clients to `https://sms.example.com/mcp` with their Bearer token. From a separate network, confirm that a request without credentials receives 401 and an authenticated MCP client can list tools. Use a second client to test `put` → `search` → `get`. [Plan backups](configuration.md#data-and-backups) before storing anything important.

Don't want inbound web ports on the VPS? Use the [Cloudflare Tunnel path](cloudflare.md).
