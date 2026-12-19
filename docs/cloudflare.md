# Cloudflare HTTPS endpoint + Linux VPS

## Alternative: Tunnel to the existing MCP server

Start with the [single Linux VPS and HTTPS proxy](linux-vps.md) unless you specifically want to keep inbound web ports closed. This path replaces the public-facing proxy with Cloudflare Tunnel.

```text
Agent → Cloudflare HTTPS → Cloudflare Tunnel → Python MCP on VPS → SQLite on VPS disk
```

This configuration uses the current SMS server as-is. The VPS initiates the tunnel outbound, and SQLite is never exposed to the network. A Worker isn't needed just to get a public HTTPS URL.

1. Run SMS on the Linux VPS using [Docker Compose](local.md#docker-compose). Keep the port bound to `127.0.0.1:8000`.
2. Run `cloudflared` as a service on the **VPS host** and create a named tunnel. Follow Cloudflare's [published-application setup](https://developers.cloudflare.com/tunnel/get-started/).
3. In the tunnel, publish a hostname such as `sms.example.com` with origin service `http://127.0.0.1:8000`. Do not open the SMS port publicly.
4. Bypass caching for `/mcp`. Avoid interactive challenges or login redirects on the MCP route unless the client can complete them. SMS's own Bearer authentication remains required; a tunnel is not client authentication.
5. Connect an external MCP client to `https://sms.example.com/mcp` with the SMS Bearer token. Verify unauthenticated requests return 401, then test a write from one client and retrieval from another. Test read-only access separately.

This is an infrastructure setup for the existing server, not a bundled Cloudflare deployment. Verify it from your actual client before relying on it. If Cloudflare Access is enabled with service-token authentication, the caller also needs the Access credentials via its supported headers; those don't replace the SMS token.

## Proposed native Worker architecture

```text
Agent → Cloudflare Worker (MCP) → authenticated service on Linux VPS → SQLite
```

**Not implemented.** Use this split when the Worker needs to own something concrete, such as a shared authentication layer or the public MCP interface for multiple backends. If you only need one remote endpoint, Tunnel alone has fewer components.

For a native Worker while keeping SQLite, put the storage operations behind a private, authenticated VPS service. The Worker can call that service over HTTPS using Cloudflare connectivity; don't try to mount or expose the SQLite file across the network. Keep the service URL fixed, use separate service credentials, and keep client authorization distinct from Worker-to-origin authorization. [Workers VPC Services](https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/) is one possible private-connectivity option.

Before making this the default, verify MCP initialization, tool discovery, cross-client reads and writes, role enforcement, and round-trip of a maximum-size file on the intended edge path. OAuth and compatibility with OAuth-only clients are separate work.
