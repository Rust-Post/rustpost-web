/**
 * Header fields for the messages the webmail writes: RFC 2047 encoded words
 * so every byte stays 7-bit, folding at 78 columns, dates and Message-IDs.
 */
import { toBase64, toHex, utf8 } from "./bytes.ts";

export interface MailAddress {
  name: string | null;
  email: string;
}

const MAX_LINE = 78;

/** Printable ASCII without characters that need quoting in a phrase. */
const ATOM_TEXT = /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~ .]*$/;

function isAscii(text: string): boolean {
  return /^[\x20-\x7e]*$/.test(text);
}

/**
 * RFC 2047 "Q" encoded words, each at most 75 characters, split between
 * whole characters. Used for display names, subjects and filenames.
 */
export function encodeWords(text: string): string {
  const words: string[] = [];
  let current = "";
  const prefix = "=?utf-8?Q?";
  const flush = () => {
    if (current) words.push(`${prefix}${current}?=`);
    current = "";
  };
  for (const char of text) {
    let encoded: string;
    if (char === " ") encoded = "_";
    else if (/^[A-Za-z0-9!*+\-/]$/.test(char)) encoded = char;
    else encoded = [...utf8(char)].map((byte) => `=${byte.toString(16).toUpperCase().padStart(2, "0")}`).join("");
    if (prefix.length + current.length + encoded.length + 2 > 75) flush();
    current += encoded;
  }
  flush();
  return words.join(" ");
}

/** An unstructured field value (Subject): plain when ASCII, else encoded words. */
export function encodeUnstructured(text: string): string {
  const clean = text.replace(/[\r\n]+/g, " ");
  return isAscii(clean) ? clean : encodeWords(clean);
}

export function encodePhrase(name: string): string {
  const clean = name.replace(/[\r\n]+/g, " ").trim();
  if (!isAscii(clean)) return encodeWords(clean);
  if (ATOM_TEXT.test(clean)) return clean;
  return `"${clean.replace(/(["\\])/g, "\\$1")}"`;
}

export function formatAddress(address: MailAddress): string {
  return address.name?.trim() ? `${encodePhrase(address.name)} <${address.email}>` : address.email;
}

export function formatAddressList(addresses: MailAddress[]): string {
  return addresses.map(formatAddress).join(", ");
}

/**
 * Folds a header field at 78 columns. `tokens` are the pieces that may start
 * a continuation line (address list items, parameters, encoded words); a
 * token longer than a line stays whole.
 */
export function foldTokens(name: string, tokens: string[], separator: string): string {
  const lines: string[] = [];
  let line = `${name}:`;
  tokens.forEach((token, index) => {
    const piece = token + (index < tokens.length - 1 ? separator : "");
    if (line.length + 1 + piece.length > MAX_LINE && (line.length > name.length + 1 || piece.length + 1 <= MAX_LINE)) {
      lines.push(line);
      line = "";
    }
    line += ` ${piece}`;
  });
  lines.push(line);
  return lines.join("\r\n");
}

/** One header line, folded at spaces when it is too long. */
export function headerLine(name: string, value: string): string {
  if (name.length + 2 + value.length <= MAX_LINE) return `${name}: ${value}`;
  return foldTokens(name, value.split(" "), "");
}

export function addressHeader(name: string, addresses: MailAddress[]): string {
  return foldTokens(name, addresses.map(formatAddress), ",");
}

/** A parameterized field (`Content-Type`), each `; param` a fold point. */
export function parameterHeader(name: string, value: string, params: [string, string, boolean?][]): string {
  const tokens = [value, ...params.map(([key, text, quote]) => `${key}=${quote === false ? text : `"${text}"`}`)];
  return foldTokens(name, tokens, ";");
}

/** A filename parameter: plain when it is safe ASCII, else RFC 2231 (`filename*=utf-8''…`). */
export function filenameParam(key: string, filename: string): [string, string, boolean?] {
  if (/^[\x20-\x7e]*$/.test(filename) && !/["\\]/.test(filename)) return [key, filename];
  const encoded = [...utf8(filename)]
    .map((byte) => (/[A-Za-z0-9.\-_~]/.test(String.fromCharCode(byte)) ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`))
    .join("");
  return [`${key}*`, `utf-8''${encoded}`, false];
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** RFC 5322 date in UTC, so the message does not reveal the writer's time zone. */
export function formatDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${DAYS[date.getUTCDay()]}, ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000`;
}

export interface RandomSource {
  bytes(length: number): Uint8Array;
}

export const CRYPTO_RANDOM: RandomSource = {
  bytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
};

/** UUID v7 as 32 hex digits: 48 bits of milliseconds, then random bits. */
export function uuidV7Hex(now: number, random: RandomSource): string {
  const bytes = random.bytes(16);
  let ms = BigInt(Math.max(0, Math.floor(now)));
  for (let i = 5; i >= 0; i--) {
    bytes[i] = Number(ms & 0xffn);
    ms >>= 8n;
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return toHex(bytes);
}

/** `<{uuid v7 hex}@{domain of From}>` (docs/crypto.md 4.4). */
export function newMessageId(from: string, now: number, random: RandomSource): string {
  const domain = from.split("@")[1] ?? "localhost";
  return `<${uuidV7Hex(now, random)}@${domain}>`;
}

/** `rp-<role>-<16 random hex>`. */
export function newBoundary(role: string, random: RandomSource): string {
  return `rp-${role}-${toHex(random.bytes(8))}`;
}

/** Base64 header value (Autocrypt keydata) folded at 76 columns. */
export function foldBase64Header(name: string, prefix: string, data: Uint8Array, width = 76): string {
  const text = toBase64(data);
  const lines: string[] = [];
  let line = `${name}: ${prefix}`;
  let index = 0;
  while (index < text.length) {
    const room = width - line.length;
    if (room <= 0) {
      lines.push(line);
      line = " ";
      continue;
    }
    line += text.slice(index, index + room);
    index += room;
  }
  lines.push(line);
  return lines.join("\r\n");
}
