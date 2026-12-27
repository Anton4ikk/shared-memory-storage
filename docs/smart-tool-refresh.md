# Tool catalogue refresh

SMS reports its current tool catalogue in the existing `stats` response:

- `toolset_version`: the Worker release.
- `toolset_hash`: SHA-256 of the catalogue, including tool names, descriptions, argument schemas and annotations. JSON object keys and tool names are sorted before hashing; array order is preserved.
- `tool_names`: the tool names in alphabetical order.

An agent that still has the old tool list can call `stats` and compare the names. If they differ, refresh its MCP connection. A server cannot force a host to discover or approve new tools.

The local stdio adapter fetches `tools/list` when the host first lists its tools. Authenticated Worker responses carry the `X-SMS-Toolset-Hash` header. The adapter compares it with the last successfully discovered remote catalogue. An unchanged hash adds no requests; a changed hash triggers one catalogue fetch. The adapter sends the MCP `notifications/tools/list_changed` event after initialization only if its exposed catalogue has changed.

There is no timer, polling interval, or idle traffic. Catalogue discovery has a five-second timeout. Failed discovery keeps the last good catalogue and is retried when another actual call reports a changed hash. The adapter never repeats a tool call. If the first discovery fails, the bundled catalogue remains available. A host's explicit `tools/list` request also refreshes the catalogue, including on legacy servers that do not send the header. The first listing within five seconds of a notification can reuse the just-fetched catalogue; later manual requests fetch again.

Plaintext mode discovers tools and forwards newly advertised calls to the trusted, authenticated SMS endpoint. It keeps remote schemas and annotations, and the explicit confirmation safeguard for deletion remains in force. E2E mode only exposes tools implemented by the local adapter and present on the server. An adapter's stats response includes `adapter_mode`, `adapter_toolset_hash` and `adapter_tool_names`; compare those names with the host's catalogue, not the remote names (which include tools deliberately excluded in E2E mode). It retains local descriptors and never forwards unknown tools or conversation handoff inputs.

A direct cloud connection does not use this adapter's change detection. The Worker still uses ordinary stateless HTTP MCP, so a client that caches the catalogue may need its own Refresh or reconnect control. See [Connect agents](connect-agents.md).

No additional database, background Worker, external service, or subscription is required.
