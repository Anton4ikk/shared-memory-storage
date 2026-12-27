# Local stdio MCP client and E2E encryption

The dependency-free Node.js (20+) adapter in `client/` runs locally. It connects a stdio MCP host to a remote SMS endpoint (Cloudflare Worker or Python server) over HTTPS.

It supports two modes on the same backend:

* **Plaintext mode** (`SMS_E2E_KEY` not set): stdio-to-HTTP proxy for the tools discovered on the configured, trusted endpoint. Compatible remote agents can also connect directly to `/mcp`.
* **Fail-closed E2E encrypted mode** (`SMS_E2E_KEY` set): encrypts entry names, media types, and payloads locally with AES-256-GCM before anything leaves your machine, and uses an HMAC-SHA256 Blind Index so keyword search keeps working without sending plaintext words over the network.

---

## Threat model and limits

Use E2E mode to keep note contents encrypted in transit through TLS inspection proxies and at the remote storage provider.

### What a TLS-inspecting proxy or remote server sees in E2E mode

* Neutral entry names (`enc-<12-hex>`) and a fixed envelope media type (`application/vnd.sms-e2e+bin`).
* Base64-encoded ciphertext (AES-256-GCM with a fresh 12-byte random IV per entry).
* Sorted, deduplicated 16-hex-char HMAC-SHA256 tokens in `index_text` and `search` queries.
* 32-char hex entry IDs on `get`, payload sizes, and request timing.

### What the proxy and remote server do NOT see in E2E mode

* Real entry names or file extensions.
* Real MIME media types.
* Note text, binary file contents, or search query words.
* Word order or document structure (blind index hashes are deduplicated and sorted before upload).

### Limits to keep in mind

* **Managed-device EDR/DLP:** Client-side encryption keeps contents unreadable to the network and remote server. Endpoint monitoring on the same laptop may still see plaintext.
* **Token frequency:** Because blind index tokens are deterministic per key, an observer can notice if the exact same hash appears in multiple entries or repeated searches.
* **Exact keyword matching:** Blind index search matches normalized Unicode words (case-insensitive, Latin, Cyrillic, and digits). It does not support substring, prefix, or semantic search.
* **Bearer token on TLS-inspecting proxies:** The `Authorization: Bearer <token>` header is still visible to a TLS-inspecting proxy, though an attacker with only the Bearer token cannot decrypt E2E entries or compute valid search hashes without `SMS_E2E_KEY`.

---

## Fail-closed behavior

When `SMS_E2E_KEY` is set in the environment, all plaintext upload and plaintext search paths are disabled by default:

* There is no `encrypt: false` flag and no fallback to plaintext search.
* If `SMS_E2E_KEY` is present in the environment but empty, whitespace-only, or too short (< 16 bytes for hex/base64, or < 32 characters for a passphrase), the client refuses to start and exits with a non-zero status code.
* If decryption fails during `get` or `search` (wrong key or tampered ciphertext), the client returns an error instead of leaking raw ciphertext or hashes.

---

## Plaintext and encrypted agents

Multiple agents can share one Shared Memory deployment at the same time:

| Agent type | Sees plaintext entries | Sees E2E entries (same key) |
| --- | --- | --- |
| Cloud MCP agent (direct HTTPS to `/mcp`) | Put, search, get, edit, history | Cannot search or decrypt; can see opaque revision metadata |
| Local stdio without `SMS_E2E_KEY` | Put, search, get, edit, history | Cannot search or decrypt; can see opaque revision metadata |
| Local stdio with `SMS_E2E_KEY` | Can read via `get(id)`; never searches or writes plaintext | Full encrypted put/edit, blind-index search, decrypted get/history |

To share encrypted memory across multiple trusted machines or local agents, give each the same `SMS_E2E_KEY`. The adapter refreshes its tool catalogue while running, but E2E mode exposes only tools with built-in local support and never forwards unknown tools. In Cloudflare `stats`, use `adapter_tool_names` and `adapter_toolset_hash` to inspect the local catalogue. Set `SMS_TOOL_REFRESH_INTERVAL_MS=0` to disable periodic checks. See [Smart Tool Refresh](smart-tool-refresh.md).

---

## Setup

### 1. Generate a 256-bit E2E key

Requires Node.js 20 or newer. No `npm install` is needed.

```bash
git clone https://github.com/Anton4ikk/shared-memory-storage.git
cd shared-memory-storage/client
npm run keygen
```

Save the 64-character hex output in your password manager. If you lose `SMS_E2E_KEY`, existing encrypted entries cannot be recovered.

### 2. Configure your MCP client

Point your MCP client (Cursor, Claude Desktop, Claude Code, or any stdio MCP host) to `client/src/stdio.mjs`.

#### E2E encrypted mode (recommended for corporate networks)

```json
{
  "mcpServers": {
    "shared-memory": {
      "command": "node",
      "args": ["/path/to/shared-memory-storage/client/src/stdio.mjs"],
      "env": {
        "SMS_URL": "https://your-worker.your-subdomain.workers.dev/mcp",
        "SMS_TOKEN": "your-write-or-read-bearer-token",
        "SMS_E2E_KEY": "paste-your-64-char-hex-key-here"
      }
    }
  }
}
```

#### Plaintext stdio mode (omit `SMS_E2E_KEY`)

```json
{
  "mcpServers": {
    "shared-memory": {
      "command": "node",
      "args": ["/path/to/shared-memory-storage/client/src/stdio.mjs"],
      "env": {
        "SMS_URL": "https://your-worker.your-subdomain.workers.dev/mcp",
        "SMS_TOKEN": "your-write-or-read-bearer-token"
      }
    }
  }
}
```

---

## Cryptographic details

* **Key derivation:** HKDF-SHA256 derives two separate 32-byte keys from `SMS_E2E_KEY` with salt `shared-memory-storage-e2e-v1`:
  * `encKey` (info: `sms-e2e-v1-enc`) for AES-256-GCM envelope encryption.
  * `idxKey` (info: `sms-e2e-v1-idx`) for HMAC-SHA256 blind index tokens.
* **Envelope format (`application/vnd.sms-e2e+bin`):**
  * 8-byte magic header `SMSE2E01` (also bound as AES-GCM AAD).
  * 12-byte random IV and 16-byte GCM authentication tag.
  * Encrypted payload containing a 4-byte length prefix, UTF-8 JSON metadata (`{ "v": 1, "name": "...", "media_type": "..." }`), and the raw original bytes.
* **Blind index:**
  * Text is NFC-normalized, lowercased, and split into Unicode word tokens (`[\p{L}\p{N}\p{M}]+`).
  * Each unique token is hashed with `HMAC-SHA256(idxKey, token)`, truncated to 16 hex characters (64 bits), deduplicated, sorted lexicographically, and capped within the 65,536-character index limit.

---

## Running tests

```bash
cd shared-memory-storage/client
npm test
```


### Editing encrypted entries

The keyed local client fetches the current revision, checks that the original decrypts with its key, then encrypts the replacement name, media type, bytes and blind index before sending an `edit`. The ID is unchanged; every prior ciphertext remains available with `get({id, revision})`. The Worker and SQLite server reject encryption-mode changes. A plaintext edit cannot turn an encrypted record into a plaintext record. A writer with the token can still submit syntactically valid but unauthenticated ciphertext; the server cannot verify it without the encryption key. The keyed client rejects wrong-key or corrupted envelopes. The old ciphertext remains recoverable from history with the correct key.

Edit plaintext entries with the plaintext client. The keyed client rejects the edit rather than changing encryption mode or sending cleartext. `history` fetches each encrypted revision on its page to decrypt its displayed name and type locally. This uses additional requests but no plaintext leaves the client. Never disclose your key to agents or tools.

See [Editing with durable history](edit-history.md) for deployment and recovery steps.

The Cloudflare-only `usage` tool forwards the aggregate response as-is in both plaintext and E2E modes, without decrypting records or sending note data. It requires the remote optional analytics setup and SMS write token; see [Cloudflare usage](cloudflare-usage.md). Python/SQLite does not implement it.
