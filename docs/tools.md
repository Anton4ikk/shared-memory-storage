# Tool reference

| Tool | Main inputs | Output | Permissions |
| --- | --- | --- | --- |
| `put` | `name`, exactly one of `text` (UTF-8) or `data_base64` (standard base64); optional `media_type`, `index_text` | New `id`, name, media type, byte count | Write |
| `search` | `query`, optional `limit` (default 10, maximum 25) | Ranked matches with IDs and short excerpts | Read or write |
| `get` | `id` | Name, media type, byte count, creation time, original bytes as `data_base64` | Read or write |
| `list` | optional `limit` (default 10, maximum 25), optional `cursor` | Entries newest first with ID, name, media type, byte count, storage and creation time, plus `next_cursor` (`null` on the last page). Never returns contents | Read or write; Cloudflare Worker only |

Example handoff:

1. `put({"name":"qa-handoff.md","text":"Checkout regression only affects guest users after a retry."})`
2. In another MCP client, call `search({"query":"checkout regression"})`.
3. Call `get` with the returned ID. Decode `data_base64` to recover the original bytes.

Search uses Unicode keywords; all words in a multiword query must match. Text input is indexed automatically; binary uploads are searchable by name, or by content if the caller also provides extracted `index_text`. Indexing is capped at 65,536 characters; an original can be up to 1 MiB. Entries are append-only for now: `put` always returns a new ID.

To browse without a query, call `list`, then pass its `next_cursor` back as `cursor` for older entries. With the local stdio client in E2E mode, `list` decrypts each entry's real name locally, so it fetches every encrypted entry on the page once.
