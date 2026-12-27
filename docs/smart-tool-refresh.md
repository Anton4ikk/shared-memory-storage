# Tool catalogue refresh

SMS reports its current tool catalogue in the existing `stats` response:

- `toolset_version`: the Worker release.
- `toolset_hash`: SHA-256 of the catalogue, including tool names, descriptions, argument schemas and annotations. JSON object keys and tool names are sorted before hashing; array order is preserved.
- `tool_names`: the tool names in alphabetical order.

An agent that still has the old tool list can call `stats` and compare the names. If they differ, refresh its MCP connection. A server cannot force a host to discover or approve new tools.

The local stdio adapter requests `tools/list` when the host first lists its tools. While running, it checks again every 15 minutes. A supported catalogue change sends the standard MCP `notifications/tools/list_changed` event after initialization. Clients that honor this event can fetch the new catalogue without restarting. The default interval amounts to at most 96 periodic requests per 24 hours per running adapter, plus initial discovery; checks use no D1 or R2 calls.

Set `SMS_TOOL_REFRESH_INTERVAL_MS=0` to disable periodic checks (initial discovery still runs), or set a number of milliseconds from 1000 to 2147483647. Each check has a five-second timeout; failed checks retain the preceding catalogue. Initial failure falls back to the adapter's bundled catalogue. No polling happens after stdio closes.

Plaintext mode discovers tools and forwards newly advertised calls to the trusted, authenticated SMS endpoint. It keeps remote schemas and annotations, and the explicit confirmation safeguard for deletion remains in force. E2E mode only exposes tools implemented by the local adapter and present on the server. An adapter's stats response includes `adapter_mode`, `adapter_toolset_hash` and `adapter_tool_names`; compare those names with the host's catalogue, not the remote names (which include tools deliberately excluded in E2E mode). It retains local descriptors and never forwards unknown tools or conversation handoff inputs.

A direct cloud connection does not run the local adapter's polling loop. The Worker still uses ordinary stateless HTTP MCP, so a client that caches the catalogue may need its own Refresh or reconnect control. See [Connect agents](connect-agents.md).

No additional database, background Worker, external service, or subscription is required.
