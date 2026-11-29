/**
 * A byte-level MIME splitter (docs/crypto.md 2.1). Verifying
 * `multipart/signed` needs the exact bytes of the signed part, so this scans
 * the raw message for header blocks and boundaries without decoding or
 * re-encoding anything. Lines may end in CRLF or a bare LF; the bytes of each
 * entity are kept as they are.
 */
import { fromBase64, latin1 } from "./bytes.ts";

export interface Header {
  /** As written. */
  name: string;
  /** Unfolded (line breaks removed), not decoded. */
  value: string;
}

export interface Entity {
  /** The whole entity: header block, blank line and body. */
  raw: Uint8Array;
  headers: Header[];
  body: Uint8Array;
  /** Lowercase media type; `text/plain` when absent (RFC 2045). */
  type: string;
  /** Content-Type parameters with lowercase names. */
  params: Record<string, string>;
  /** The children of a multipart entity, in order. */
  parts: Entity[];
  /** A multipart whose closing delimiter is missing. */
  truncated?: boolean;
}

/** Index of the blank line that ends the header block, and where the body starts. */
function headerEnd(bytes: Uint8Array): { end: number; bodyStart: number } {
  // An entity that starts with a blank line has no header fields.
  if (bytes[0] === 0x0a) return { end: 0, bodyStart: 1 };
  if (bytes[0] === 0x0d && bytes[1] === 0x0a) return { end: 0, bodyStart: 2 };
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0x0a) continue;
    if (bytes[i + 1] === 0x0a) return { end: i + 1, bodyStart: i + 2 };
    if (bytes[i + 1] === 0x0d && bytes[i + 2] === 0x0a) return { end: i + 1, bodyStart: i + 3 };
  }
  return { end: bytes.length, bodyStart: bytes.length };
}

export function parseHeaders(text: string): Header[] {
  const headers: Header[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line === "") continue;
    if (/^[ \t]/.test(line) && headers.length > 0) {
      headers[headers.length - 1]!.value += line;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    headers.push({ name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() });
  }
  return headers;
}

export function headerValue(headers: Header[], name: string): string | undefined {
  const wanted = name.toLowerCase();
  return headers.find((header) => header.name.toLowerCase() === wanted)?.value;
}

export function headerValues(headers: Header[], name: string): string[] {
  const wanted = name.toLowerCase();
  return headers.filter((header) => header.name.toLowerCase() === wanted).map((header) => header.value);
}

/**
 * `type/subtype; a=b; c="d e"` with RFC 2231 continuations (`name*0`) and
 * charset-tagged values (`name*=utf-8''...`), which are decoded here.
 */
export function parseParameterized(value: string): { value: string; params: Record<string, string> } {
  const tokens: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const char = value[i]!;
    if (quoted) {
      if (char === "\\" && i + 1 < value.length) {
        current += value[++i];
        continue;
      }
      if (char === '"') quoted = false;
      current += char;
    } else if (char === '"') {
      quoted = true;
      current += char;
    } else if (char === ";") {
      tokens.push(current);
      current = "";
    } else if (char === "(") {
      // A comment: skip to its end.
      let depth = 1;
      while (++i < value.length && depth > 0) {
        if (value[i] === "(") depth++;
        else if (value[i] === ")") depth--;
      }
      i--;
    } else {
      current += char;
    }
  }
  tokens.push(current);
  const [first = "", ...rest] = tokens;
  const raw: Record<string, { parts: Map<number, { text: string; encoded: boolean }>; charset?: string }> = {};
  const params: Record<string, string> = {};
  for (const token of rest) {
    const eq = token.indexOf("=");
    if (eq <= 0) continue;
    let name = token.slice(0, eq).trim().toLowerCase();
    let text = token.slice(eq + 1).trim();
    if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) text = text.slice(1, -1);
    const continuation = /^(.*?)\*(\d+)?(\*)?$/.exec(name);
    if (continuation && (continuation[2] !== undefined || continuation[3] !== undefined || name.endsWith("*"))) {
      name = continuation[1]!;
      const index = continuation[2] === undefined ? 0 : Number(continuation[2]);
      const encoded = continuation[3] === "*" || (continuation[2] === undefined && token.slice(0, eq).trim().endsWith("*"));
      const entry = (raw[name] ??= { parts: new Map() });
      if (encoded && index === 0) {
        const match = /^([^']*)'[^']*'(.*)$/.exec(text);
        if (match) {
          entry.charset = match[1] || "utf-8";
          text = match[2]!;
        }
      }
      entry.parts.set(index, { text, encoded });
    } else if (!(name in params)) {
      params[name] = text;
    }
  }
  for (const [name, entry] of Object.entries(raw)) {
    const ordered = [...entry.parts.entries()].sort((a, b) => a[0] - b[0]);
    const bytes: number[] = [];
    for (const [, part] of ordered) {
      if (part.encoded) {
        for (let i = 0; i < part.text.length; i++) {
          if (part.text[i] === "%" && /^[0-9a-fA-F]{2}$/.test(part.text.slice(i + 1, i + 3))) {
            bytes.push(parseInt(part.text.slice(i + 1, i + 3), 16));
            i += 2;
          } else {
            bytes.push(part.text.charCodeAt(i) & 0xff);
          }
        }
      } else {
        for (const char of part.text) bytes.push(char.charCodeAt(0) & 0xff);
      }
    }
    try {
      params[name] = new TextDecoder(entry.charset ?? "utf-8").decode(new Uint8Array(bytes));
    } catch {
      params[name] = String.fromCharCode(...bytes);
    }
  }
  return { value: first.trim(), params };
}

function findBoundaries(body: Uint8Array, boundary: string): { parts: [number, number][]; closed: boolean } {
  const text = latin1(body);
  const delimiter = `--${boundary}`;
  const parts: [number, number][] = [];
  let start = -1;
  let position = 0;
  while (position <= text.length) {
    const found = text.indexOf(delimiter, position);
    if (found < 0) break;
    const atLineStart = found === 0 || text[found - 1] === "\n";
    const after = found + delimiter.length;
    if (!atLineStart) {
      position = after;
      continue;
    }
    const closing = text.startsWith("--", after);
    // The rest of the delimiter line may hold only transport padding.
    let lineEnd = text.indexOf("\n", after);
    if (lineEnd < 0) lineEnd = text.length;
    const tail = text.slice(after + (closing ? 2 : 0), lineEnd).replace(/\r$/, "");
    if (/[^ \t]/.test(tail)) {
      position = after;
      continue;
    }
    if (start >= 0) {
      // The line break before the delimiter belongs to the delimiter.
      let end = found;
      if (end > 0 && text[end - 1] === "\n") end--;
      if (end > 0 && text[end - 1] === "\r") end--;
      parts.push([start, Math.max(start, end)]);
    }
    if (closing) return { parts, closed: true };
    start = Math.min(lineEnd + 1, text.length);
    position = start;
  }
  if (start >= 0) parts.push([start, text.length]);
  return { parts, closed: false };
}

/** Splits an entity (or a whole message) into its header fields, body and parts. */
export function parseEntity(raw: Uint8Array, depth = 0): Entity {
  const { end, bodyStart } = headerEnd(raw);
  const headers = parseHeaders(latin1(raw.subarray(0, end)));
  const body = raw.subarray(bodyStart);
  const contentType = headerValue(headers, "content-type");
  const parsed = contentType ? parseParameterized(contentType) : { value: "text/plain", params: {} };
  const type = parsed.value.toLowerCase() || "text/plain";
  const entity: Entity = { raw, headers, body, type, params: parsed.params, parts: [] };
  if (type.startsWith("multipart/") && parsed.params.boundary && depth < 32) {
    const { parts, closed } = findBoundaries(body, parsed.params.boundary);
    entity.parts = parts.map(([from, to]) => parseEntity(body.subarray(from, to), depth + 1));
    if (!closed) entity.truncated = true;
  }
  return entity;
}

/** The body with its Content-Transfer-Encoding removed. */
export function decodeBody(entity: Entity): Uint8Array {
  const encoding = (headerValue(entity.headers, "content-transfer-encoding") ?? "7bit").trim().toLowerCase();
  if (encoding === "base64") return fromBase64(entity.body);
  if (encoding === "quoted-printable") return decodeQuotedPrintable(entity.body);
  return entity.body;
}

export function decodeQuotedPrintable(body: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < body.length; i++) {
    const byte = body[i]!;
    if (byte !== 0x3d) {
      out.push(byte);
      continue;
    }
    // "=" CRLF or "=" LF is a soft line break (trailing spaces allowed before it).
    let j = i + 1;
    while (body[j] === 0x20 || body[j] === 0x09) j++;
    if (body[j] === 0x0d && body[j + 1] === 0x0a) {
      i = j + 1;
      continue;
    }
    if (body[j] === 0x0a) {
      i = j;
      continue;
    }
    const hex = String.fromCharCode(body[i + 1] ?? 0, body[i + 2] ?? 0);
    if (/^[0-9a-fA-F]{2}$/.test(hex)) {
      out.push(parseInt(hex, 16));
      i += 2;
    } else {
      out.push(byte);
    }
  }
  return new Uint8Array(out);
}

/** Text of a leaf in its declared charset (UTF-8 by default). */
export function bodyText(entity: Entity): string {
  const bytes = decodeBody(entity);
  const charset = (entity.params.charset ?? "utf-8").toLowerCase();
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** The first `text/plain` leaf, depth first (inline PGP lives there). */
export function firstTextLeaf(entity: Entity): Entity | null {
  if (entity.parts.length === 0) return entity.type === "text/plain" ? entity : null;
  for (const part of entity.parts) {
    const found = firstTextLeaf(part);
    if (found) return found;
  }
  return null;
}
