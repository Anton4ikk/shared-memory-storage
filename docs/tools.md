# Tool reference

| Tool | Main inputs | Output | Permissions |
| --- | --- | --- | --- |
| `put` | `name`, exactly one of `text` (UTF-8) or `data_base64` (standard base64); optional `media_type`, `index_text` | New `id`, name, media type, byte count | Write |
| `search` | `query`, optional `limit` (default 10, maximum 25) | Ranked matches with IDs and short excerpts | Read or write |
| `get` | `id`, optional `revision` | Original bytes as `data_base64`, name, type, byte count and revision metadata | Read or write |
| `edit` | `id`, `expected_revision`, `name`, exactly one of `text` or `data_base64`; optional `media_type`, `index_text` | Same ID, new revision and metadata; original retained in history | Write |
| `history` | `id`, optional `limit` (1–25, default 10), optional `before_revision` | Revision metadata newest first, `next_before_revision` for paging; no contents | Read or write |
| `list` | optional `limit` (default 10, maximum 25), optional `cursor` | Entries newest first with ID, name, media type, byte count, storage and creation time, plus `next_cursor` (`null` on the last page). Never returns contents | Read or write; Cloudflare Worker only |
| `top` | Optional `limit` (1–25, default 10) | Largest live entries by retained payload bytes (including revisions); pending R2 cleanup metadata on Worker | Read or write |
| `delete` | `id`, `expected_revision`, `confirm: true` | Permanently delete one entry and all revisions; retry pending cleanup with identical arguments | Write |
| `stats` | None | Store payload totals, history, observed physical D1 bytes, caps, `toolset_version`, `toolset_hash`, `tool_names` | Read or write; Cloudflare Worker only |
| `sms_handoff` | `project`, `author`, `goal`, `expected_revision`; optional `id`, decisions, results, open questions, next steps, reference IDs | Stable ID, revision, timestamps and whether changed | Write; plaintext only |
| `sms_resume` | `project` | Latest compact handoff (or `found: false`) and metadata | Read or write; plaintext only |
| `usage` | None | Optional account-wide approximate Cloudflare metrics, published Free reference limits | Write token only; Cloudflare Worker only, [setup](cloudflare-usage.md) |

See [Conversation Handoff](conversation-handoff.md) to save and resume structured project state.

Example: share a note between clients.

1. `put({"name":"qa-handoff.md","text":"Checkout regression only affects guest users after a retry."})`
2. In another MCP client, call `search({"query":"checkout regression"})`.
3. Call `get` with the returned ID. Decode `data_base64` to recover the original bytes.

Search uses Unicode keywords; all words in a multiword query must match. Text input is indexed automatically; binary uploads are searchable by name, or by content if the caller also provides extracted `index_text`. Indexing is capped at 65,536 characters; an original can be up to 1 MiB. `put` always returns a new ID. `edit` creates a new revision of an existing ID; no revision is silently removed. Search and list use only the current version. See [Editing with durable history](edit-history.md).

To browse without a query, call `list`, then pass its `next_cursor` back as `cursor` for older entries. With the local stdio client in E2E mode, `list` decrypts each entry's real name locally, so it fetches every encrypted entry on the page once.

See [Storage Manager](storage-manager.md) for sizing and explicit deletion, and [Smart Tool Refresh](smart-tool-refresh.md) for catalogue checks. Entries have no automatic expiry or bulk deletion.
