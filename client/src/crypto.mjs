import crypto from "node:crypto";

export const E2E_MEDIA_TYPE = "application/vnd.sms-e2e+bin";
export const ENVELOPE_MAGIC = Buffer.from("SMSE2E01", "ascii");
export const MAX_INDEX_CHARS = 65_536;
export const MAX_SEARCH_WORDS = 16;

const HKDF_SALT = Buffer.from("shared-memory-storage-e2e-v1", "utf8");
const HKDF_INFO_ENC = Buffer.from("sms-e2e-v1-enc", "utf8");
const HKDF_INFO_IDX = Buffer.from("sms-e2e-v1-idx", "utf8");
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MIN_KEY_BYTES = 16;
const MIN_PASSPHRASE_CHARS = 32;
const TOKEN_REGEX = /[\p{L}\p{N}\p{M}]+/gu;
const HEX_PATTERN = /^[0-9a-fA-F]+$/;
const BASE64_STD_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64_URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;

export function generateKeyHex() {
  return crypto.randomBytes(32).toString("hex");
}

function decodeStrictBase64(raw) {
  const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  if (!BASE64_STD_PATTERN.test(padded)) {
    throw new Error("SMS_E2E_KEY is not valid base64.");
  }
  const buf = Buffer.from(padded, "base64");
  const reencoded = buf.toString("base64").replace(/=+$/, "");
  if (reencoded !== normalized.replace(/=+$/, "")) {
    throw new Error("SMS_E2E_KEY is not valid base64.");
  }
  return buf;
}

/**
 * Parse and strictly validate SMS_E2E_KEY material.
 * Accepts:
 * - 64-char hex (32 bytes, recommended) or any even-length hex >= 32 chars (16+ bytes)
 * - explicit "base64:<value>" or base64/base64url encoding >= 16 bytes
 * - high-entropy UTF-8 passphrase >= 32 characters
 *
 * Throws on any empty, whitespace-only, or weak key (fail-closed).
 */
export function parseAndValidateKey(rawKey) {
  if (typeof rawKey !== "string") {
    throw new Error("SMS_E2E_KEY must be a non-empty string.");
  }
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) {
    throw new Error(
      "SMS_E2E_KEY is set but empty. Refusing to start (fail-closed E2E mode never falls back to plaintext).",
    );
  }

  // Explicit base64 prefix
  if (trimmed.startsWith("base64:")) {
    const payload = trimmed.slice("base64:".length);
    if (!payload || !BASE64_URL_PATTERN.test(payload) && !BASE64_STD_PATTERN.test(payload)) {
      throw new Error("SMS_E2E_KEY with base64: prefix is not valid base64.");
    }
    const decoded = decodeStrictBase64(payload);
    if (decoded.length < MIN_KEY_BYTES) {
      throw new Error(
        `SMS_E2E_KEY base64 key must decode to at least ${MIN_KEY_BYTES} bytes (32 bytes recommended).`,
      );
    }
    return decoded;
  }

  // Hex key (even length, all hex digits)
  if (HEX_PATTERN.test(trimmed) && trimmed.length % 2 === 0) {
    const decoded = Buffer.from(trimmed, "hex");
    if (decoded.length < MIN_KEY_BYTES) {
      throw new Error(
        `SMS_E2E_KEY hex key must be at least ${MIN_KEY_BYTES * 2} hex characters (64 hex characters / 32 bytes recommended).`,
      );
    }
    return decoded;
  }

  // Base64 with explicit padding or standard 16/32-byte base64url length
  const looksBase64 =
    (trimmed.includes("=") && (BASE64_STD_PATTERN.test(trimmed) || BASE64_URL_PATTERN.test(trimmed))) ||
    ((trimmed.length === 22 || trimmed.length === 43 || trimmed.length === 44) &&
      (BASE64_STD_PATTERN.test(trimmed) || BASE64_URL_PATTERN.test(trimmed)));

  if (looksBase64) {
    try {
      const decoded = decodeStrictBase64(trimmed);
      if (decoded.length < MIN_KEY_BYTES) {
        throw new Error(
          `SMS_E2E_KEY base64 key must decode to at least ${MIN_KEY_BYTES} bytes (32 bytes recommended).`,
        );
      }
      return decoded;
    } catch (err) {
      if (err instanceof Error && err.message.includes("at least")) {
        throw err;
      }
      // Fall through to passphrase validation if it was not actually base64
    }
  }

  // High-entropy passphrase fallback
  if (trimmed.length < MIN_PASSPHRASE_CHARS) {
    throw new Error(
      `SMS_E2E_KEY must be a 64-char hex key, base64 key (>= ${MIN_KEY_BYTES} bytes), or a passphrase of at least ${MIN_PASSPHRASE_CHARS} characters.`,
    );
  }
  return Buffer.from(trimmed, "utf8");
}

export function deriveKeys(rawKey) {
  const keyMaterial = Buffer.isBuffer(rawKey) ? rawKey : parseAndValidateKey(rawKey);
  const encKey = Buffer.from(crypto.hkdfSync("sha256", keyMaterial, HKDF_SALT, HKDF_INFO_ENC, 32));
  const idxKey = Buffer.from(crypto.hkdfSync("sha256", keyMaterial, HKDF_SALT, HKDF_INFO_IDX, 32));
  return { encKey, idxKey };
}

export function isE2eEnvelope(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buf.length < ENVELOPE_MAGIC.length + IV_BYTES + TAG_BYTES + 4) {
    return false;
  }
  return buf.subarray(0, ENVELOPE_MAGIC.length).equals(ENVELOPE_MAGIC);
}

/**
 * Encrypts { name, media_type, data } into a binary AES-256-GCM envelope:
 * [8B magic "SMSE2E01"][12B random IV][16B GCM auth tag][ciphertext]
 * where plaintext is: [4B uint32BE headerLen][UTF-8 JSON { v: 1, name, media_type }][raw data]
 */
export function encryptEnvelope({ name, media_type, data }, encKey) {
  const dataBuf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const headerJson = Buffer.from(
    JSON.stringify({ v: 1, name, media_type }),
    "utf8",
  );
  const lenPrefix = Buffer.alloc(4);
  lenPrefix.writeUInt32BE(headerJson.length, 0);
  const plaintext = Buffer.concat([lenPrefix, headerJson, dataBuf]);

  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", encKey, iv);
  cipher.setAAD(ENVELOPE_MAGIC);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return Buffer.concat([ENVELOPE_MAGIC, iv, authTag, ciphertext]);
}

export function decryptEnvelope(envelopeBytes, encKey) {
  const buf = Buffer.isBuffer(envelopeBytes) ? envelopeBytes : Buffer.from(envelopeBytes);
  const minLen = ENVELOPE_MAGIC.length + IV_BYTES + TAG_BYTES + 4;
  if (buf.length < minLen || !buf.subarray(0, ENVELOPE_MAGIC.length).equals(ENVELOPE_MAGIC)) {
    throw new Error("Invalid E2E envelope header.");
  }

  const ivStart = ENVELOPE_MAGIC.length;
  const tagStart = ivStart + IV_BYTES;
  const ctStart = tagStart + TAG_BYTES;

  const iv = buf.subarray(ivStart, tagStart);
  const authTag = buf.subarray(tagStart, ctStart);
  const ciphertext = buf.subarray(ctStart);

  let plaintext;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", encKey, iv);
    decipher.setAAD(ENVELOPE_MAGIC);
    decipher.setAuthTag(authTag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error("Failed to decrypt E2E entry: wrong SMS_E2E_KEY or corrupted payload.");
  }

  if (plaintext.length < 4) {
    throw new Error("Corrupted E2E envelope payload.");
  }
  const headerLen = plaintext.readUInt32BE(0);
  if (headerLen === 0 || 4 + headerLen > plaintext.length) {
    throw new Error("Corrupted E2E envelope metadata length.");
  }

  let header;
  try {
    header = JSON.parse(plaintext.subarray(4, 4 + headerLen).toString("utf8"));
  } catch {
    throw new Error("Corrupted E2E envelope metadata JSON.");
  }

  if (
    !header ||
    typeof header !== "object" ||
    header.v !== 1 ||
    typeof header.name !== "string" ||
    typeof header.media_type !== "string"
  ) {
    throw new Error("Unsupported or invalid E2E envelope metadata.");
  }

  const data = plaintext.subarray(4 + headerLen);
  return {
    name: header.name,
    media_type: header.media_type,
    data,
  };
}

export function tokenize(input) {
  if (typeof input !== "string" || input.length === 0) {
    return [];
  }
  const normalized = input.normalize("NFC").toLowerCase();
  return normalized.match(TOKEN_REGEX) || [];
}

export function hmacToken(token, idxKey) {
  return crypto.createHmac("sha256", idxKey).update(token, "utf8").digest("hex").slice(0, 16);
}

/**
 * Computes a sorted, deduplicated space-separated string of 16-hex-char HMAC tokens.
 * Sorting avoids leaking word order or document structure.
 */
export function buildBlindIndex(texts, idxKey, maxChars = MAX_INDEX_CHARS) {
  const uniqueHashes = new Set();
  for (const part of texts) {
    if (typeof part !== "string" || part.length === 0) {
      continue;
    }
    for (const token of tokenize(part)) {
      uniqueHashes.add(hmacToken(token, idxKey));
    }
  }
  if (uniqueHashes.size === 0) {
    return "";
  }
  const sorted = Array.from(uniqueHashes).sort();
  let out = "";
  for (const h of sorted) {
    const nextLen = out.length === 0 ? h.length : out.length + 1 + h.length;
    if (nextLen > maxChars) {
      break;
    }
    out = out.length === 0 ? h : out + " " + h;
  }
  return out;
}

export function buildBlindSearchQuery(query, idxKey) {
  if (typeof query !== "string" || query.length < 1 || query.length > 512) {
    throw new Error("Query must be a string between 1 and 512 characters.");
  }
  const rawTokens = tokenize(query);
  const uniqueTokens = Array.from(new Set(rawTokens));
  if (uniqueTokens.length < 1 || uniqueTokens.length > MAX_SEARCH_WORDS) {
    throw new Error(`Query must contain 1 to ${MAX_SEARCH_WORDS} words.`);
  }
  const hashes = uniqueTokens.map((t) => hmacToken(t, idxKey)).sort();
  return {
    hashedQuery: hashes.join(" "),
    queryTokens: uniqueTokens,
  };
}

export function makeNeutralName() {
  return "enc-" + crypto.randomBytes(6).toString("hex");
}

export function isTextMediaType(mediaType) {
  if (typeof mediaType !== "string") {
    return false;
  }
  const lower = mediaType.toLowerCase().split(";")[0].trim();
  return (
    lower.startsWith("text/") ||
    lower === "application/json" ||
    lower === "application/xml" ||
    lower === "application/javascript" ||
    lower === "application/x-yaml" ||
    lower === "application/yaml"
  );
}

export function extractSnippet(text, queryTokens = [], maxChars = 240) {
  if (typeof text !== "string" || text.length === 0) {
    return "";
  }
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) {
    return collapsed;
  }

  const lower = collapsed.normalize("NFC").toLowerCase();
  let matchPos = -1;
  for (const tok of queryTokens) {
    const idx = lower.indexOf(tok);
    if (idx !== -1 && (matchPos === -1 || idx < matchPos)) {
      matchPos = idx;
    }
  }

  if (matchPos === -1 || matchPos < Math.floor(maxChars / 2)) {
    return collapsed.slice(0, maxChars - 4).trimEnd() + " ...";
  }

  const start = Math.max(0, matchPos - Math.floor(maxChars / 3));
  const end = Math.min(collapsed.length, start + maxChars - 8);
  const prefix = start > 0 ? "... " : "";
  const suffix = end < collapsed.length ? " ..." : "";
  return prefix + collapsed.slice(start, end).trim() + suffix;
}
