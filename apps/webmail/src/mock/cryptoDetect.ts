import type { Email, EmailBodyPart, EmailSecurity } from "@rustpost/jmap-client";
import PostalMime from "postal-mime";
import { bodyText, firstTextLeaf, headerValue, parseEntity, type Entity } from "../crypto/mime/split.ts";

/**
 * What `rp_mime::Protection` computes on the server (docs/crypto.md 4.1),
 * for the mock: the root, then the first child of a `multipart/mixed` root.
 */
export function detectSecurity(raw: Uint8Array): EmailSecurity | null {
  const root = parseEntity(raw);
  const classify = (entity: Entity): EmailSecurity | null => {
    const protocol = (entity.params.protocol ?? "").toLowerCase();
    const smimeType = (entity.params["smime-type"] ?? "").toLowerCase();
    if (entity.type === "multipart/encrypted" && protocol === "application/pgp-encrypted") return "pgp-encrypted";
    if (entity.type === "multipart/signed" && protocol === "application/pgp-signature") return "pgp-signed";
    if (entity.type === "multipart/signed" && /^application\/(x-)?pkcs7-signature$/.test(protocol)) return "smime-signed";
    if (/^application\/(x-)?pkcs7-mime$/.test(entity.type)) {
      if (smimeType === "signed-data") return "smime-signed-opaque";
      if (smimeType === "enveloped-data" || smimeType === "authenveloped-data") return "smime-encrypted";
      if (!smimeType && /smime\.p7m/i.test(`${entity.params.name ?? ""} ${headerValue(entity.headers, "content-disposition") ?? ""}`)) return "smime-encrypted";
    }
    return null;
  };
  const direct = classify(root) ?? (root.type === "multipart/mixed" && root.parts[0] ? classify(root.parts[0]) : null);
  if (direct) return direct;
  const leaf = firstTextLeaf(root);
  if (!leaf) return null;
  const head = bodyText(leaf).trimStart().slice(0, 64);
  if (head.startsWith("-----BEGIN PGP MESSAGE-----")) return "pgp-inline-encrypted";
  if (head.startsWith("-----BEGIN PGP SIGNED MESSAGE-----")) return "pgp-inline-signed";
  return null;
}

export const isEncryptedSecurity = (security: EmailSecurity | null | undefined) => security === "pgp-encrypted" || security === "pgp-inline-encrypted" || security === "smime-encrypted";

/** The Email the server would cache for a raw message (Email/import), with the section 4.1 preview rules. */
export async function emailFromRaw(raw: Uint8Array, id: string, base: Pick<Email, "mailboxIds" | "keywords" | "receivedAt">): Promise<Email> {
  const parsed = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" });
  const security = detectSecurity(raw);
  const encrypted = isEncryptedSecurity(security);
  const list = (value: typeof parsed.to) => (value ? value.flatMap((entry) => (entry.group ? entry.group : [entry])).map((entry) => ({ name: entry.name || null, email: entry.address ?? "" })) : null);
  const ids = (value: string | undefined) => value?.match(/<[^<>\s]+>/g)?.map((item) => item.slice(1, -1)) ?? null;
  const text = encrypted ? "" : (parsed.text ?? "");
  const bodyValues: Email["bodyValues"] = {};
  const textBody: EmailBodyPart[] = [];
  const htmlBody: EmailBodyPart[] = [];
  if (!encrypted) {
    bodyValues["1"] = { value: text, isEncodingProblem: false, isTruncated: false };
    textBody.push({ partId: "1", blobId: `${id}-1`, size: text.length, name: null, type: "text/plain", charset: "utf-8", disposition: null, cid: null });
    if (parsed.html) {
      bodyValues["2"] = { value: parsed.html, isEncodingProblem: false, isTruncated: false };
      htmlBody.push({ partId: "2", blobId: `${id}-2`, size: parsed.html.length, name: null, type: "text/html", charset: "utf-8", disposition: null, cid: null });
    } else {
      htmlBody.push(textBody[0]!);
    }
  }
  const signatureType = /^application\/(pgp-signature|(x-)?pkcs7-signature)$/;
  const attachments: EmailBodyPart[] = parsed.attachments.map((attachment, index) => ({
    partId: String(10 + index),
    blobId: `${id}-a${index}`,
    size: attachment.content instanceof ArrayBuffer ? attachment.content.byteLength : String(attachment.content).length,
    name: attachment.filename,
    type: attachment.mimeType,
    charset: null,
    disposition: attachment.disposition,
    cid: attachment.contentId ?? null,
  }));
  const from = list(parsed.from ? [parsed.from] : undefined);
  return {
    id,
    blobId: `M${id}`,
    threadId: `T${id}`,
    mailboxIds: base.mailboxIds,
    keywords: base.keywords,
    size: raw.length,
    receivedAt: base.receivedAt,
    messageId: ids(parsed.messageId),
    inReplyTo: ids(parsed.inReplyTo),
    references: ids(parsed.references),
    sender: null,
    from,
    to: list(parsed.to),
    cc: list(parsed.cc),
    bcc: list(parsed.bcc),
    replyTo: list(parsed.replyTo),
    subject: parsed.subject ?? null,
    sentAt: parsed.date ? new Date(parsed.date).toISOString() : base.receivedAt,
    // Encrypted: no attachments known until decryption; signature parts are not attachments (section 4.1).
    hasAttachment: !encrypted && attachments.some((part) => part.disposition !== "inline" && !signatureType.test(part.type)),
    preview: encrypted ? "" : text.replace(/\s+/g, " ").trim().slice(0, 256),
    textBody,
    htmlBody,
    attachments,
    bodyValues,
    security,
  };
}

/** Removes `Bcc` from the top-level header block only (what submission does, section 4.1). */
export function removeTopBcc(raw: Uint8Array): Uint8Array {
  const text = Array.from(raw.subarray(0, Math.min(raw.length, 65536)), (byte) => String.fromCharCode(byte)).join("");
  const end = text.search(/\r?\n\r?\n/);
  if (end < 0) return raw;
  const lines = text.slice(0, end).split(/\r\n/);
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (/^[ \t]/.test(line)) {
      if (!skipping) kept.push(line);
      continue;
    }
    skipping = /^bcc:/i.test(line);
    if (!skipping) kept.push(line);
  }
  const head = kept.join("\r\n");
  const out = new Uint8Array(head.length + raw.length - end);
  for (let i = 0; i < head.length; i++) out[i] = head.charCodeAt(i);
  out.set(raw.subarray(end), head.length);
  return out;
}
