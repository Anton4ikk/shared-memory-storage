# Tool catalogue refresh

SMS reports its current tool catalogue in the existing `stats` response:

- `toolset_version`: the Worker release.
- `toolset_hash`: SHA-256 of the catalogue, including tool names, descriptions, argument schemas and annotations. JSON object keys and tool names are sorted before hashing; array order is preserved.
- `tool_names`: the tool names in alphabetical order.

An agent that still has the old tool list can call `stats` and compare the names. If they differ, refresh its MCP connection. A server cannot force a host to discover or approve new tools.

The local stdio adapter fetches `tools/list` when the host first lists its tools. Authenticated Worker responses carry the `X-SMS-Toolset-Hash` header. The adapter compares it with the last successfully discovered remote catalogue. An unchanged hash adds no requests; a changed hash triggers one catalogue fetch. The adapter sends the MCP `notifications/tools/list_changed` event after initialization only if its exposed catalogue has changed.

There is no timer, polling interval, or idle traffic. Catalogue discovery has a five-second timeout. Failed discovery keeps the last good catalogue and is retried when another actual call reports a changed hash. The adapter never repeats a tool call. If the first discovery fails, the bundled catalogue remains available. A host's explicit `tools/list` request also refreshes the catalogue, including on legacy servers that do not send the header. The first listing within five seconds of a notification can reuse the just-fetched catalogue; later manual requests fetch again.

Plaintext mode discovers tools and forwards newly advertised calls to the trusted, authenticated SMS endpoint. It keeps remote schemas and annotations, and the explicit confirmation safeguard for deletion remains in force. E2E mode only exposes tools implemented by the local adapter and present on the server. An adapter's stats response includes `adapter_mode`, `adapter_toolset_hash` and `adapter_tool_names`; compare those names with the host's catalogue, not the remote names (which include tools deliberately excluded in E2E mode). It retains local descriptors and never forwards unknown tools or conversation handoff inputs.

## Direct remote connections

Starting with Worker 0.9.0, an MCP client accepting `text/event-stream` gets a signed catalogue watermark in its `Mcp-Session-Id` during initialization. The Worker advertises `tools.listChanged: true`. When the client sends that session ID after the catalogue changes, the next successful tool call or ping returns the standard `notifications/tools/list_changed` message followed by the original JSON-RPC response in a finite SSE response. The client can then fetch `tools/list`. An explicit listing of the new catalogue also acknowledges the change.

The Worker does not run a background poll, keep a stream open while idle, or repeat tool calls. JSON-only clients, clients without the session ID, and clients on the original stateless transport still work. Existing connections need one fresh initialization after introducing this feature; later changes can be discovered on use if the host handles notifications.

An auxiliary D1 table is created automatically only when an older signed catalogue watermark is encountered. It holds a random session identifier, the catalogue hash and an expiry, never note content or bearer credentials. It suppresses repeated notifications across concurrent requests and Worker restarts; up to 4,096 receipts are retained for 30 days and expired receipts are removed opportunistically, not on a timer. The table is independent of the stored-note schema and requires no new binding or manual migration. A receipt failure leaves the RPC response intact. Notification delivery is best effort; after a lost response, an expired receipt, a full table, or an incompatible client, manual refresh remains available.

Use a complete Worker rollout rather than splitting traffic between incompatible tool catalogues. If you roll back or restore a previously advertised catalogue hash, reconnect clients: the signed watermark and per-hash receipts deliberately suppress repeated notifications for an already seen hash.

This is on-use refresh, not a notification while a client is offline or idle. No long-lived SSE or Durable Object is required. The Worker negotiates the 2025 MCP protocol versions; support for the newer subscription-stream protocol is not claimed. A host must actually handle notifications arriving in POST SSE responses and authorize any new tools. [Claude Code](https://code.claude.com/docs/en/mcp#dynamic-tool-updates) documents dynamic updates; [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/tools/mcp-client.ts) and [VS Code](https://github.com/microsoft/vscode/issues/254684) also implement change-notification handling. That does not establish support in Claude's hosted connectors, Dot or Grok Bot. See [Connect agents](connect-agents.md).

No additional database, background Worker, external service, or credentials are required.
