import { catalogueHash } from "./catalogue.mjs";
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

export class RemoteMcpClient {
  constructor({ url, token, fetchImpl = globalThis.fetch }) {
    this.url = url;
    this.token = token;
    this.fetchImpl = fetchImpl;
    this.nextId = 1;
    this.sessionId = null;
    this.observedHash = null;
    this.observedSequence = 0;
    this.remoteCatalogueHash = null;
    this.lastListHeader = null;
  }

  async rpc(method, params = {}, { signal } = {}) {
    const id = this.nextId++;
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${this.token}`,
    };
    if (this.sessionId) {
      headers["mcp-session-id"] = this.sessionId;
    }

    const response = await this.fetchImpl(this.url, {
      method: "POST",
      headers,
      signal,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params,
      }),
    });

    const header = response.headers.get("x-sms-toolset-hash");
    const hash = /^[a-f0-9]{64}$/.test(header ?? "") ? header : null;
    if (method === "tools/list") this.lastListHeader = hash;
    else if (response.ok) {
      this.observedHash = hash;
      this.observedSequence++;
    }
    const returnedSession = response.headers.get("mcp-session-id");
    if (returnedSession) {
      this.sessionId = returnedSession;
    }

    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try {
        const bodyText = await response.text();
        if (bodyText) {
          detail += `: ${bodyText.slice(0, 300)}`;
        }
      } catch {
        // ignore body read error
      }
      throw new Error(`Remote MCP request failed (${detail})`);
    }

    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    let payload;
    if (contentType.includes("text/event-stream")) {
      const sseText = await response.text();
      payload = parseSseJsonRpc(sseText, id);
    } else {
      payload = await response.json();
    }

    if (!payload || typeof payload !== "object" || payload.id !== id) {
      throw new Error("Remote MCP server returned an invalid JSON-RPC response.");
    }
    if (payload.error) {
      throw new Error(payload.error.message || `Remote RPC error ${payload.error.code}`);
    }
    return payload.result;
  }

  async listTools({ signal } = {}) {
    const tools = [], names = new Set(), cursors = new Set();
    let cursor, advertisedHash;
    for (let page = 0; page < 16; page++) {
      const result = await this.rpc("tools/list", cursor ? { cursor } : {}, { signal });
      if (page === 0) advertisedHash = this.lastListHeader;
      else if (advertisedHash !== this.lastListHeader) throw new Error("Remote tool catalogue changed during discovery.");
      if (!Array.isArray(result?.tools)) throw new Error("Invalid remote tool catalogue.");
      for (const tool of result.tools) {
        if (!tool || typeof tool.name !== "string" || !/^[A-Za-z0-9_.-]{1,128}$/.test(tool.name) ||
            !tool.inputSchema || tool.inputSchema.type !== "object" || names.has(tool.name) || tools.length >= 256) {
          throw new Error("Invalid remote tool catalogue.");
        }
        names.add(tool.name);
        tools.push(tool);
      }
      if (!result.nextCursor) {
        const hash = await catalogueHash(tools);
        if (advertisedHash && advertisedHash !== hash) throw new Error("Remote tool catalogue hash mismatch.");
        this.remoteCatalogueHash = hash;
        return tools;
      }
      if (typeof result.nextCursor !== "string" || cursors.has(result.nextCursor)) throw new Error("Invalid catalogue pagination.");
      cursor = result.nextCursor;
      cursors.add(cursor);
    }
    throw new Error("Too many catalogue pages.");
  }

  async initialize(protocolVersion = DEFAULT_PROTOCOL_VERSION) {
    return this.rpc("initialize", {
      protocolVersion,
      capabilities: {},
      clientInfo: {
        name: "shared-memory-storage-stdio",
        version: "0.1.0",
      },
    });
  }

  async callTool(name, args = {}) {
    const result = await this.rpc("tools/call", {
      name,
      arguments: args,
    });

    if (result?.isError) {
      const errText =
        result.content?.find((c) => c?.type === "text")?.text ||
        "Remote tool call failed.";
      throw new Error(errText);
    }

    if (result?.structuredContent !== undefined) {
      return result.structuredContent;
    }

    const textPart = result?.content?.find((c) => c?.type === "text")?.text;
    if (typeof textPart === "string") {
      try {
        return JSON.parse(textPart);
      } catch {
        return { text: textPart };
      }
    }

    throw new Error(`Unexpected response format from remote tool ${name}.`);
  }
}

function parseSseJsonRpc(sseText, expectedId) {
  let lastMessage = null;
  const blocks = sseText.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) {
      continue;
    }
    const raw = dataLines.join("\n").trim();
    if (!raw) {
      continue;
    }
    try {
      const parsed = JSON.parse(raw);
      lastMessage = parsed;
      if (parsed && parsed.id === expectedId) {
        return parsed;
      }
    } catch {
      // ignore non-JSON SSE events
    }
  }
  if (!lastMessage) {
    throw new Error("Remote MCP SSE stream contained no JSON-RPC message.");
  }
  return lastMessage;
}
