/**
 * The MIME builder for protected messages (docs/crypto.md 4.4). The bytes it
 * returns are the bytes that are signed and that travel, so it controls every
 * one of them: 7-bit only, CRLF line ends, quoted-printable UTF-8 text,
 * base64 in 76-character lines, no trailing whitespace, and boundaries
 * `rp-<role>-<16 hex>`. Each part ends with a CRLF before the next delimiter.
 */
import { ascii, base64Lines, concat, latin1, utf8 } from "./bytes.ts";
import {
  CRYPTO_RANDOM,
  addressHeader,
  encodeUnstructured,
  filenameParam,
  formatAddressList,
  formatDate,
  headerLine,
  newBoundary,
  parameterHeader,
  type MailAddress,
  type RandomSource,
} from "./headers.ts";

export interface MessageFields {
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  /** Kept in the stored outer header block of the Sent copy only (section 4.4). */
  bcc: MailAddress[];
  replyTo: MailAddress[];
  subject: string;
  date: Date;
  messageId: string;
  inReplyTo: string[] | null;
  references: string[] | null;
}

export interface BuildAttachment {
  name: string;
  type: string;
  data: Uint8Array;
  /** An image the HTML references by Content-ID. */
  inline?: boolean;
  cid?: string;
}

export interface MessageBody {
  text: string;
  html: string;
  attachments: BuildAttachment[];
}

const CRLF = "\r\n";

/** Quoted-printable (RFC 2045 §6.7) of UTF-8 text, with CRLF line ends and lines of at most 76. */
export function quotedPrintable(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return lines
    .map((line) => {
      const bytes = utf8(line);
      const tokens: string[] = [];
      bytes.forEach((byte, index) => {
        const last = index === bytes.length - 1;
        const printable = byte >= 33 && byte <= 126 && byte !== 61;
        const space = byte === 32 || byte === 9;
        if (printable || (space && !last)) tokens.push(String.fromCharCode(byte));
        else tokens.push(`=${byte.toString(16).toUpperCase().padStart(2, "0")}`);
      });
      // "From " at the start of a line is mangled by some MTAs (RFC 3156 §3).
      if (line.startsWith("From ")) tokens[0] = "=46";
      // A lone "." line ends SMTP data in careless relays.
      if (line === ".") tokens[0] = "=2E";
      const out: string[] = [];
      let current = "";
      for (const token of tokens) {
        if (current.length + token.length > 75) {
          out.push(`${current}=`);
          current = "";
        }
        current += token;
      }
      out.push(current);
      return out.join(CRLF);
    })
    .join(CRLF);
}

/** The message header fields in a fixed order, folded. `subject` overrides the real one (obscured). */
export function fieldLines(fields: MessageFields, options: { bcc?: boolean; subject?: string } = {}): string[] {
  const lines = [addressHeader("From", [fields.from])];
  if (fields.to.length > 0) lines.push(addressHeader("To", fields.to));
  if (fields.cc.length > 0) lines.push(addressHeader("Cc", fields.cc));
  if (options.bcc && fields.bcc.length > 0) lines.push(addressHeader("Bcc", fields.bcc));
  if (fields.replyTo.length > 0) lines.push(addressHeader("Reply-To", fields.replyTo));
  lines.push(headerLine("Subject", encodeUnstructured(options.subject ?? fields.subject)));
  lines.push(`Date: ${formatDate(fields.date)}`);
  lines.push(`Message-ID: ${fields.messageId}`);
  if (fields.inReplyTo?.length) lines.push(headerLine("In-Reply-To", fields.inReplyTo.join(" ")));
  if (fields.references?.length) lines.push(headerLine("References", fields.references.join(" ")));
  return lines;
}

/** RFC 9788 `HP-Outer` records of the outer fields (what the outside shows). */
export function hpOuterLines(fields: MessageFields, outerSubject: string): string[] {
  const records: [string, string][] = [["From", formatAddressList([fields.from])]];
  if (fields.to.length > 0) records.push(["To", formatAddressList(fields.to)]);
  if (fields.cc.length > 0) records.push(["Cc", formatAddressList(fields.cc)]);
  if (fields.replyTo.length > 0) records.push(["Reply-To", formatAddressList(fields.replyTo)]);
  records.push(["Subject", encodeUnstructured(outerSubject)]);
  records.push(["Date", formatDate(fields.date)]);
  records.push(["Message-ID", fields.messageId]);
  if (fields.inReplyTo?.length) records.push(["In-Reply-To", fields.inReplyTo.join(" ")]);
  if (fields.references?.length) records.push(["References", fields.references.join(" ")]);
  return records.map(([name, value]) => headerLine("HP-Outer", `${name}: ${value}`));
}

interface Node {
  /** Header lines of this entity (Content-Type first). */
  headers: string[];
  /** Body, already 7-bit text with CRLF. */
  body: string;
}

function multipart(subtype: string, role: string, children: Node[], random: RandomSource, extraParams: [string, string, boolean?][] = [], preamble?: string): Node {
  const boundary = newBoundary(role, random);
  const parts = children.map((child) => `--${boundary}${CRLF}${child.headers.join(CRLF)}${CRLF}${CRLF}${child.body}${CRLF}`);
  return {
    headers: [parameterHeader("Content-Type", `multipart/${subtype}`, [["boundary", boundary], ...extraParams])],
    body: `${preamble ? preamble + CRLF : ""}${parts.join("")}--${boundary}--${CRLF}`,
  };
}

function textLeaf(subtype: "plain" | "html", text: string): Node {
  return {
    headers: [`Content-Type: text/${subtype}; charset=utf-8`, "Content-Transfer-Encoding: quoted-printable"],
    body: quotedPrintable(text),
  };
}

function attachmentLeaf(attachment: BuildAttachment): Node {
  const headers = [
    parameterHeader("Content-Type", attachment.type || "application/octet-stream", [filenameParam("name", attachment.name)]),
    parameterHeader("Content-Disposition", attachment.inline ? "inline" : "attachment", [filenameParam("filename", attachment.name)]),
  ];
  if (attachment.inline && attachment.cid) headers.push(`Content-ID: <${attachment.cid}>`);
  headers.push("Content-Transfer-Encoding: base64");
  return { headers, body: base64Lines(attachment.data) };
}

/**
 * The body tree the server builds for plain mail: alternative, in related
 * for inline images, in mixed for attachments. `rootParams` go on the root.
 */
function bodyTree(body: MessageBody, random: RandomSource, rootParams: [string, string][] = []): Node {
  const inline = body.attachments.filter((attachment) => attachment.inline && attachment.cid);
  const attached = body.attachments.filter((attachment) => !(attachment.inline && attachment.cid));
  const levels = 1 + (inline.length > 0 ? 1 : 0) + (attached.length > 0 ? 1 : 0);
  const params = (level: number) => (level === levels ? rootParams : []);
  let node = multipart("alternative", "a", [textLeaf("plain", body.text), textLeaf("html", body.html)], random, params(1));
  let level = 1;
  if (inline.length > 0) {
    level++;
    node = multipart("related", "r", [node, ...inline.map(attachmentLeaf)], random, [["type", "multipart/alternative"], ...params(level)]);
  }
  if (attached.length > 0) {
    level++;
    node = multipart("mixed", "m", [node, ...attached.map(attachmentLeaf)], random, params(level));
  }
  return node;
}

export interface PayloadOptions {
  /** RFC 9788 `hp`: "clear" for signed only, "cipher" inside encryption. */
  hp: "clear" | "cipher";
  /** What the outside shows; `HP-Outer` records are written for "cipher". */
  outerSubject?: string;
  /** More inner fields (the draft marker). */
  extra?: string[];
  random?: RandomSource;
}

/**
 * The Cryptographic Payload: the body tree whose root carries the header
 * fields and the `hp` parameter (and `protected-headers="v1"` inside
 * encryption, for older Thunderbird).
 */
export function buildPayload(fields: MessageFields, body: MessageBody, options: PayloadOptions): Uint8Array {
  const random = options.random ?? CRYPTO_RANDOM;
  const hp: [string, string][] = options.hp === "cipher" ? [["hp", "cipher"], ["protected-headers", "v1"]] : [["hp", "clear"]];
  const tree = bodyTree(body, random, hp);
  const lines = [...tree.headers, ...fieldLines(fields), ...(options.extra ?? [])];
  if (options.hp === "cipher") lines.push(...hpOuterLines(fields, options.outerSubject ?? fields.subject));
  return ascii(`${lines.join(CRLF)}${CRLF}${CRLF}${tree.body}`);
}

export interface OuterOptions {
  /** The Subject the outside shows: "[...]" when obscured. */
  subject?: string;
  /** Write the Bcc field (the Sent copy's stored header block). */
  bcc?: boolean;
  /** A folded `Autocrypt:` field. */
  autocrypt?: string;
}

function outerLines(fields: MessageFields, options: OuterOptions): string[] {
  const lines = fieldLines(fields, { bcc: options.bcc, subject: options.subject });
  lines.push("MIME-Version: 1.0");
  if (options.autocrypt) lines.push(options.autocrypt);
  return lines;
}

function message(headerLines: string[], body: string | Uint8Array): Uint8Array {
  const head = ascii(`${headerLines.join(CRLF)}${CRLF}${CRLF}`);
  return concat(head, typeof body === "string" ? ascii(body) : body);
}

/** Bytes of a whole multipart body whose first part is given as raw bytes. */
function signedBody(boundary: string, preamble: string, first: Uint8Array, second: Node): Uint8Array {
  return concat(
    ascii(`${preamble}${CRLF}--${boundary}${CRLF}`),
    first,
    ascii(`${CRLF}--${boundary}${CRLF}${second.headers.join(CRLF)}${CRLF}${CRLF}${second.body}${CRLF}--${boundary}--${CRLF}`),
  );
}

/** (a) PGP/MIME signed (RFC 3156 §5): the payload and a detached signature. */
export function buildPgpSigned(
  fields: MessageFields,
  payload: Uint8Array,
  signature: { armored: string; micalg: string },
  options: OuterOptions & { random?: RandomSource } = {},
): Uint8Array {
  const boundary = newBoundary("s", options.random ?? CRYPTO_RANDOM);
  const lines = outerLines(fields, options);
  lines.push(parameterHeader("Content-Type", "multipart/signed", [["boundary", boundary], ["micalg", signature.micalg], ["protocol", "application/pgp-signature"]]));
  const second: Node = {
    headers: [
      'Content-Type: application/pgp-signature; name="OpenPGP_signature.asc"',
      'Content-Disposition: attachment; filename="OpenPGP_signature.asc"',
      "Content-Description: OpenPGP digital signature",
    ],
    body: crlf(signature.armored),
  };
  return message(lines, signedBody(boundary, "This is an OpenPGP/MIME signed message (RFC 3156 and RFC 9788).", payload, second));
}

/** (b) PGP/MIME encrypted (RFC 3156 §6), signed inside or not. */
export function buildPgpEncrypted(fields: MessageFields, armored: string, options: OuterOptions & { random?: RandomSource } = {}): Uint8Array {
  const random = options.random ?? CRYPTO_RANDOM;
  const node = multipart(
    "encrypted",
    "e",
    [
      { headers: ["Content-Type: application/pgp-encrypted", "Content-Description: PGP/MIME version identification"], body: `Version: 1${CRLF}` },
      {
        headers: [
          'Content-Type: application/octet-stream; name="encrypted.asc"',
          'Content-Disposition: inline; filename="encrypted.asc"',
          "Content-Description: OpenPGP encrypted message",
        ],
        body: crlf(armored),
      },
    ],
    random,
    [["protocol", "application/pgp-encrypted"]],
    "This is an OpenPGP/MIME encrypted message (RFC 3156 and RFC 9788).",
  );
  return message([...outerLines(fields, options), ...node.headers], node.body);
}

/**
 * (c) S/MIME signed (RFC 8551 §3.5.3). Without `fields` it returns the bare
 * `multipart/signed` entity that (d) encrypts.
 */
export function buildSmimeSigned(fields: MessageFields | null, payload: Uint8Array, p7s: Uint8Array, options: OuterOptions & { random?: RandomSource } = {}): Uint8Array {
  const boundary = newBoundary("s", options.random ?? CRYPTO_RANDOM);
  const lines = fields ? outerLines(fields, options) : [];
  lines.push(parameterHeader("Content-Type", "multipart/signed", [["boundary", boundary], ["micalg", "sha-256", false], ["protocol", "application/pkcs7-signature"]]));
  const second: Node = {
    headers: [
      'Content-Type: application/pkcs7-signature; name="smime.p7s"',
      'Content-Disposition: attachment; filename="smime.p7s"',
      "Content-Transfer-Encoding: base64",
    ],
    body: base64Lines(p7s),
  };
  return message(lines, signedBody(boundary, "This is an S/MIME signed message (RFC 8551 and RFC 9788).", payload, second));
}

/** (d) S/MIME enveloped: the outer entity around the EnvelopedData DER. */
export function buildSmimeEnveloped(fields: MessageFields, der: Uint8Array, options: OuterOptions = {}): Uint8Array {
  const lines = outerLines(fields, options);
  lines.push(
    parameterHeader("Content-Type", "application/pkcs7-mime", [["smime-type", "enveloped-data", false], ["name", "smime.p7m"]]),
    'Content-Disposition: attachment; filename="smime.p7m"',
    "Content-Transfer-Encoding: base64",
  );
  return message(lines, `${base64Lines(der)}${CRLF}`);
}

/** Line ends to CRLF, without trailing whitespace on any line. */
export function crlf(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join(CRLF);
}

/** True when every byte is 7-bit, every line ends in CRLF and none is longer than 998. */
export function isSevenBitCrlf(bytes: Uint8Array): boolean {
  const text = latin1(bytes);
  if (/[^\x00-\x7f]/.test(text)) return false;
  if (/(^|[^\r])\n/.test(text) || /\r(?!\n)/.test(text)) return false;
  return text.split("\r\n").every((line) => line.length <= 998 && !/[ \t]$/.test(line));
}

export { formatDate };
