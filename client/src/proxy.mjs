import { catalogueHash } from "./catalogue.mjs";
import {
  E2E_MEDIA_TYPE,
  MAX_INDEX_CHARS,
  buildBlindIndex,
  buildBlindSearchQuery,
  decryptEnvelope,
  deriveKeys,
  encryptEnvelope,
  extractSnippet,
  isE2eEnvelope,
  isTextMediaType,
  makeNeutralName,
} from "./crypto.mjs";
import { RemoteMcpClient } from "./remote.mjs";
import { HANDOFF_TOOLS } from "./handoff.mjs";

const HEX_ID_PATTERN = /^[a-f0-9]{32}$/;
const CURSOR_PATTERN = /^[1-9][0-9]{0,15}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

export const TOOLS = [
  {
    name: "put",
    description:
      "Save UTF-8 text or original file bytes to SMS Shared Memory (общая память, межагентная память) for use by other agents, not the host's personal memory. Optional index_text is searchable for binary files.",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          minLength: 1,
          maxLength: 255,
          description: "Short human-readable name for the note or file.",
        },
        text: {
          type: "string",
          description: "UTF-8 text content. Provide either text or data_base64.",
        },
        data_base64: {
          type: "string",
          description: "Standard base64 encoded file bytes. Provide either text or data_base64.",
        },
        media_type: {
          type: "string",
          maxLength: 127,
          description: "Optional MIME media type (printable ASCII).",
        },
        index_text: {
          type: "string",
          maxLength: MAX_INDEX_CHARS,
          description: "Optional searchable text indexed for keyword search (useful for binary files).",
        },
      },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "search",
    description:
      "Search SMS Shared Memory (общая память, межагентная память), not personal memory or chat history, for saved files and notes by words. Returns matching IDs and short snippets.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          minLength: 1,
          maxLength: 512,
          description: "1 to 16 search words.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 25,
          default: 10,
          description: "Maximum number of results to return (1 to 25).",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get",
    description:
      "Read an original from SMS Shared Memory or a specified historical revision as base64 with its name and media type.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          pattern: "^[a-f0-9]{32}$",
          description: "32-character lowercase hex entry ID.",
        },
        revision: { type: "integer", minimum: 1, description: "Optional historical revision; omit for current." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "list",
    description:
      "List SMS Shared Memory entries newest first, without their contents. Page with next_cursor. Cloudflare Worker backend only.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 25,
          default: 10,
          description: "Maximum number of entries to return (1 to 25).",
        },
        cursor: {
          type: "string",
          pattern: "^[1-9][0-9]{0,15}$",
          description: "next_cursor from a previous list call, to fetch older entries.",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "stats",
    description:
      "Return SMS storage counts, D1 and R2 payload sizes, observed D1 database size, configured storage limits, and current tool catalogue version, hash and names. If the names differ from your cached tools, refresh the MCP connection.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
    },
  },
];

const revisionSchema = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
TOOLS.push({
  name: "edit",
  description: "Edit an existing SMS Shared Memory entry with a non-empty original and retain every previous revision. Read current revision first; stale edits are rejected.",
  inputSchema: {
    type: "object",
    properties: {
      ...TOOLS[0].inputSchema.properties,
      id: { type: "string", pattern: "^[a-f0-9]{32}$" },
      expected_revision: revisionSchema,
    },
    required: ["id", "expected_revision", "name"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
}, {
  name: "history",
  description: "List an SMS Shared Memory entry's current and previous revision metadata, newest first. Retrieve a version with get(id, revision).",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", pattern: "^[a-f0-9]{32}$" },
      limit: { type: "integer", minimum: 1, maximum: 25, default: 10 },
      before_revision: revisionSchema,
    },
    required: ["id"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
});

TOOLS.push({
  name: "usage",
  description: "Inspect optional Cloudflare account-wide quota estimates for the SMS host (write token only; separate analytics token required). Not a bill or exact remaining quota.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, openWorldHint: true },
});

TOOLS.push(...HANDOFF_TOOLS);

TOOLS.push(...[
  {
    name: "top",
    description: "Find the heaviest Shared Memory entries by retained payload bytes, including history, compressed deltas and R2 checkpoints. Metadata only; does not download files.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 25, default: 10 } }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "delete",
    description: "Permanently delete exactly one Shared Memory entry and every revision. Obtain explicit user approval for the specific ID and revision before calling. Retry the same ID and revision if R2 cleanup remains pending. Does not delete other referenced entries.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", pattern: "^[a-f0-9]{32}$" },
        expected_revision: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
        confirm: { type: "boolean", description: "Must be true after the user explicitly confirms permanent deletion of this entry and all revisions." },
      },
      required: ["id", "expected_revision", "confirm"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
]);

function hasControlChars(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 32 || code === 127) {
      return true;
    }
  }
  return false;
}

function isPrintableAscii(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 32 || code > 126) {
      return false;
    }
  }
  return true;
}

function decodeStrictBase64ToBuffer(input) {
  if (typeof input !== "string" || input.length % 4 !== 0 || !BASE64_PATTERN.test(input)) {
    throw new Error("data_base64 must contain valid standard base64.");
  }
  const buf = Buffer.from(input, "base64");
  if (buf.toString("base64") !== input) {
    throw new Error("data_base64 must contain valid standard base64.");
  }
  return buf;
}

/**
 * Validates environment configuration.
 * Fail-closed: if SMS_E2E_KEY is present in env at all (even empty or whitespace),
 * it MUST be valid key material or startup throws and refuses to run.
 */
export function loadConfigFromEnv(env = process.env) {
  const rawUrl = typeof env.SMS_URL === "string" ? env.SMS_URL.trim() : "";
  if (!rawUrl) {
    throw new Error("SMS_URL environment variable is required.");
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error("SMS_URL must be a valid http:// or https:// URL.");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("SMS_URL must use http:// or https://.");
  }

  const token = typeof env.SMS_TOKEN === "string" ? env.SMS_TOKEN.trim() : "";
  if (!token) {
    throw new Error("SMS_TOKEN environment variable is required.");
  }

  const hasE2eKeyVar =
    Object.prototype.hasOwnProperty.call(env, "SMS_E2E_KEY") && env.SMS_E2E_KEY !== undefined;

  if (!hasE2eKeyVar) {
    return {
      url: rawUrl,
      token,
      mode: "plaintext",
      keys: null,
    };
  }

  const keys = deriveKeys(env.SMS_E2E_KEY);
  return {
    url: rawUrl,
    token,
    mode: "e2e",
    keys,
  };
}

export class SharedMemoryProxy {
  constructor({ url, token, mode, keys, fetchImpl }) {
    this.mode = mode;
    this.keys = keys || null;
    this.remote = new RemoteMcpClient({ url, token, fetchImpl });
    this.catalogue = mode === "e2e" ? TOOLS.filter(t => !["sms_handoff", "sms_resume"].includes(t.name)) : TOOLS;

    if (this.mode === "e2e" && (!this.keys?.encKey || !this.keys?.idxKey)) {
      throw new Error("E2E mode requires valid derived encryption and index keys.");
    }
  }

  static fromEnv(env = process.env, { fetchImpl } = {}) {
    const config = loadConfigFromEnv(env);
    return new SharedMemoryProxy({ ...config, fetchImpl });
  }

  async discoverTools(signal) {
    const remoteTools = await this.remote.listTools({ signal });
    if (this.mode === "e2e") {
      // Only local implementations may handle encrypted inputs. Never copy a
      // remote schema that could route plaintext through a new argument.
      return this.catalogueForE2e(remoteTools);
    }
    // Preserve remote schemas and annotations. The local delete guard still
    // applies, and the host must authorize writes even for new tools.
    return remoteTools.map(tool => tool.name === "delete"
      ? { ...tool, annotations: { ...tool.annotations, readOnlyHint: false, destructiveHint: true } }
      : tool);
  }

  catalogueForE2e(remoteTools) {
    const names = new Set(remoteTools.map(tool => tool.name));
    return TOOLS.filter(tool => names.has(tool.name) && !["sms_handoff", "sms_resume"].includes(tool.name));
  }

  async callTool(name, args = {}) {
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
      throw new Error("Tool arguments must be an object.");
    }

    if (this.mode === "e2e" && ["sms_handoff", "sms_resume"].includes(name)) throw new Error("Conversation handoff is not supported in E2E mode. Use encrypted put/edit/search instead.");
    if (!this.catalogue.some(tool => tool.name === name)) throw new Error(`Unknown or unavailable tool: ${String(name)}`);
    switch (name) {
      case "put":
        return this.put(args);
      case "search":
        return this.search(args);
      case "get":
        return this.get(args);
      case "list":
        return this.list(args);
      case "stats":
        return this.stats(args);
      case "top":
        return this.remote.callTool("top", args);
      case "delete":
        if (args.confirm !== true || typeof args.id !== "string" || !HEX_ID_PATTERN.test(args.id) || !Number.isSafeInteger(args.expected_revision) || args.expected_revision < 1 || Object.keys(args).some(key=>!["id","expected_revision","confirm"].includes(key))) {
          throw new Error("Provide an entry ID, expected_revision, and explicit confirm=true for permanent deletion.");
        }
        return this.remote.callTool("delete", args);
      case "usage":
        return this.remote.callTool("usage", args);
      case "edit":
        return this.edit(args);
      case "history":
        return this.history(args);
      case "sms_handoff":
      case "sms_resume":
        if (this.mode === "e2e") throw new Error("Conversation handoff is not supported in E2E mode. Use encrypted put/edit/search instead.");
        return this.remote.callTool(name,args);
      default:
        if (this.mode === "plaintext") return this.remote.callTool(name, args);
        throw new Error(`Unknown tool: ${String(name)}`);
    }
  }

  async put(args) {
    if (this.mode !== "e2e") return this.remote.callTool("put", args);
    return this.writeEncrypted("put", args);
  }

  async edit(args) {
    if (this.mode !== "e2e") return this.remote.callTool("edit", args);
    if (typeof args.id !== "string" || !HEX_ID_PATTERN.test(args.id) ||
        !Number.isSafeInteger(args.expected_revision) || args.expected_revision < 1) {
      throw new Error("Provide an entry ID and positive expected_revision.");
    }
    const current = await this.remote.callTool("get", { id: args.id });
    if (current.revision !== args.expected_revision) throw new Error("Revision conflict. Read current entry and retry.");
    if (current.media_type !== E2E_MEDIA_TYPE) {
      throw new Error("Cannot change a plaintext entry's encryption mode; use a plaintext client for that entry.");
    }
    // Prove the existing envelope decrypts with this key before sending a replacement.
    decryptEnvelope(Buffer.from(current.data_base64, "base64"), this.keys.encKey);
    return this.writeEncrypted("edit", args);
  }

  async writeEncrypted(tool, args) {
    const name = args.name;
    if (
      typeof name !== "string" ||
      name.length < 1 ||
      name.length > 255 ||
      name.trim().length === 0 ||
      hasControlChars(name)
    ) {
      throw new Error("Provide a non-empty name without control characters.");
    }

    const hasText = args.text !== undefined && args.text !== null;
    const hasBase64 = args.data_base64 !== undefined && args.data_base64 !== null;
    if (hasText === hasBase64) {
      throw new Error("Provide exactly one of text or data_base64.");
    }

    let rawData;
    let defaultMediaType;
    if (hasText) {
      if (typeof args.text !== "string") {
        throw new Error("text must be a string.");
      }
      rawData = Buffer.from(args.text, "utf8");
      defaultMediaType = "text/plain; charset=utf-8";
    } else {
      if (typeof args.data_base64 !== "string") {
        throw new Error("data_base64 must be a string.");
      }
      rawData = decodeStrictBase64ToBuffer(args.data_base64);
      defaultMediaType = "application/octet-stream";
    }

    if (tool === "edit" && (rawData.byteLength === 0 || (hasText && args.text.trim().length === 0))) {
      throw new Error("An edit must contain a non-empty original.");
    }

    let realMediaType = defaultMediaType;
    if (args.media_type !== undefined && args.media_type !== null) {
      if (
        typeof args.media_type !== "string" ||
        args.media_type.length === 0 ||
        args.media_type.length > 127 ||
        !isPrintableAscii(args.media_type)
      ) {
        throw new Error("media_type must be printable ASCII.");
      }
      realMediaType = args.media_type;
    }

    if (tool === "edit" && isTextMediaType(realMediaType) && rawData.toString("utf8").trim().length === 0) {
      throw new Error("An edit must contain a non-empty original.");
    }

    let indexSource = "";
    if (args.index_text !== undefined && args.index_text !== null) {
      if (typeof args.index_text !== "string" || args.index_text.length > MAX_INDEX_CHARS) {
        throw new Error(`index_text must be a string of at most ${MAX_INDEX_CHARS} characters.`);
      }
      indexSource = args.index_text;
    } else if (hasText) {
      indexSource = args.text;
    }

    const blindIndex = buildBlindIndex([name, indexSource], this.keys.idxKey, MAX_INDEX_CHARS);
    const envelope = encryptEnvelope(
      { name, media_type: realMediaType, data: rawData },
      this.keys.encKey,
    );

    const remoteResult = await this.remote.callTool(tool, {
      ...(tool === "edit" ? { id: args.id, expected_revision: args.expected_revision } : {}),
      name: makeNeutralName(),
      media_type: E2E_MEDIA_TYPE,
      data_base64: envelope.toString("base64"),
      index_text: blindIndex,
    });

    const out = {
      id: remoteResult.id,
      name,
      media_type: realMediaType,
      bytes: rawData.byteLength,
      encrypted: true,
    };
    if (remoteResult.storage !== undefined) {
      out.storage = remoteResult.storage;
    }
    if (remoteResult.revision !== undefined) out.revision = remoteResult.revision;
    if (remoteResult.warning !== undefined) {
      out.warning = remoteResult.warning;
    }
    return out;
  }

  async search(args) {
    if (this.mode !== "e2e") {
      return this.remote.callTool("search", args);
    }

    const { hashedQuery, queryTokens } = buildBlindSearchQuery(args.query, this.keys.idxKey);
    const remoteArgs = { query: hashedQuery };
    if (args.limit !== undefined && args.limit !== null) {
      if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 25) {
        throw new Error("limit must be an integer between 1 and 25.");
      }
      remoteArgs.limit = args.limit;
    }

    const remoteResult = await this.remote.callTool("search", remoteArgs);
    const rawItems = Array.isArray(remoteResult?.items) ? remoteResult.items : [];

    const items = [];
    for (const item of rawItems) {
      if (!item || typeof item.id !== "string" || !HEX_ID_PATTERN.test(item.id)) {
        continue;
      }
      const fetched = await this.remote.callTool("get", { id: item.id, ...(item.revision !== undefined ? { revision: item.revision } : {}) });
      const rawBytes = Buffer.from(fetched.data_base64 || "", "base64");
      const decrypted = decryptEnvelope(rawBytes, this.keys.encKey);

      let snippet = "";
      if (isTextMediaType(decrypted.media_type)) {
        snippet = extractSnippet(decrypted.data.toString("utf8"), queryTokens);
      }

      const outItem = {
        id: item.id,
        name: decrypted.name,
        media_type: decrypted.media_type,
        bytes: decrypted.data.byteLength,
        snippet,
        encrypted: true,
      };
      if (item.storage !== undefined) {
        outItem.storage = item.storage;
      } else if (fetched.storage !== undefined) {
        outItem.storage = fetched.storage;
      }
      if (fetched.revision !== undefined) outItem.revision = fetched.revision;
      if (fetched.version_at !== undefined) outItem.version_at = fetched.version_at;
      items.push(outItem);
    }

    return { items };
  }

  async get(args) {
    if (this.mode !== "e2e") {
      return this.remote.callTool("get", args);
    }

    const id = args.id;
    if (typeof id !== "string" || !HEX_ID_PATTERN.test(id)) {
      throw new Error("id must be a 32-character lowercase hex string.");
    }

    if (args.revision !== undefined && (!Number.isSafeInteger(args.revision) || args.revision < 1)) {
      throw new Error("revision must be a positive safe integer.");
    }
    const remoteResult = await this.remote.callTool("get", { id, ...(args.revision !== undefined ? { revision: args.revision } : {}) });
    const rawBytes = Buffer.from(remoteResult.data_base64 || "", "base64");

    if (remoteResult.media_type === E2E_MEDIA_TYPE || isE2eEnvelope(rawBytes)) {
      const decrypted = decryptEnvelope(rawBytes, this.keys.encKey);
      const out = {
        id: remoteResult.id,
        name: decrypted.name,
        media_type: decrypted.media_type,
        bytes: decrypted.data.byteLength,
        created_at: remoteResult.created_at,
        data_base64: decrypted.data.toString("base64"),
        encrypted: true,
      };
      if (remoteResult.storage !== undefined) {
        out.storage = remoteResult.storage;
      }
      if (remoteResult.revision !== undefined) out.revision = remoteResult.revision;
      if (remoteResult.version_at !== undefined) out.version_at = remoteResult.version_at;
      return out;
    }

    return remoteResult;
  }

  async list(args) {
    const remoteArgs = {};
    if (args.limit !== undefined && args.limit !== null) {
      if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 25) {
        throw new Error("limit must be an integer between 1 and 25.");
      }
      remoteArgs.limit = args.limit;
    }
    if (args.cursor !== undefined && args.cursor !== null) {
      if (typeof args.cursor !== "string" || !CURSOR_PATTERN.test(args.cursor)) {
        throw new Error("cursor must be the next_cursor value from a previous list call.");
      }
      remoteArgs.cursor = args.cursor;
    }

    const remoteResult = await this.remote.callTool("list", remoteArgs);
    if (this.mode !== "e2e") {
      return remoteResult;
    }

    // The server only sees neutral names for encrypted entries, so the real
    // name, media type and size come from decrypting each envelope here.
    const rawItems = Array.isArray(remoteResult?.items) ? remoteResult.items : [];
    const items = [];
    for (const item of rawItems) {
      if (!item || typeof item.id !== "string" || !HEX_ID_PATTERN.test(item.id)) {
        continue;
      }
      if (item.media_type !== E2E_MEDIA_TYPE) {
        items.push(item);
        continue;
      }
      const fetched = await this.remote.callTool("get", { id: item.id });
      const decrypted = decryptEnvelope(
        Buffer.from(fetched.data_base64 || "", "base64"),
        this.keys.encKey,
      );
      const outItem = {
        id: item.id,
        name: decrypted.name,
        media_type: decrypted.media_type,
        bytes: decrypted.data.byteLength,
        created_at: item.created_at,
        encrypted: true,
      };
      if (item.storage !== undefined) {
        outItem.storage = item.storage;
      }
      items.push(outItem);
    }

    return { items, next_cursor: remoteResult?.next_cursor ?? null };
  }

  async history(args) {
    const result = await this.remote.callTool("history", args);
    if (this.mode !== "e2e") return result;
    const revisions = [];
    for (const item of result.revisions) {
      if (item.media_type !== E2E_MEDIA_TYPE) {
        revisions.push(item);
        continue;
      }
      const fetched = await this.get({ id: item.id, revision: item.revision });
      if (!fetched.encrypted) throw new Error("Expected an encrypted historical revision.");
      revisions.push({ ...item, name: fetched.name, media_type: fetched.media_type, bytes: fetched.bytes, encrypted: true });
    }
    return { revisions, next_before_revision: result.next_before_revision };
  }

  async stats() {
    const remote = await this.remote.callTool("stats", {});
    return { ...remote, adapter_mode: this.mode, adapter_toolset_hash: await catalogueHash(this.catalogue), adapter_tool_names: this.catalogue.map(t=>t.name).sort() };
  }
}
