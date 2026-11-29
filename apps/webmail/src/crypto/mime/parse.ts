/**
 * Decoding of decrypted or verified content with postal-mime (charsets,
 * transfer encodings, attachments), turned into the `Email` shape the
 * existing reading path renders (docs/crypto.md 7.3). Part blobs are local:
 * `local:<n>` ids that the reading pane resolves to data or object URLs.
 */
import type { Email, EmailAddress, EmailBodyPart } from "@rustpost/jmap-client";
import PostalMime, { type Address } from "postal-mime";

export interface LocalPart {
  part: EmailBodyPart;
  data: Uint8Array;
}

export interface ParsedContent {
  headers: { key: string; value: string }[];
  from: EmailAddress[] | null;
  to: EmailAddress[] | null;
  cc: EmailAddress[] | null;
  replyTo: EmailAddress[] | null;
  subject: string | null;
  date: string | null;
  messageId: string[] | null;
  inReplyTo: string[] | null;
  references: string[] | null;
  text: string | null;
  html: string | null;
  parts: LocalPart[];
}

function addresses(list: Address[] | Address | undefined): EmailAddress[] | null {
  if (!list) return null;
  const flat = (Array.isArray(list) ? list : [list]).flatMap((entry) => (entry.group ? entry.group : [entry]));
  const out = flat.filter((entry) => entry.address).map((entry) => ({ name: entry.name || null, email: entry.address! }));
  return out.length > 0 ? out : null;
}

function ids(value: string | undefined): string[] | null {
  if (!value) return null;
  const found = value.match(/<[^<>\s]+>/g);
  return found && found.length > 0 ? found.map((id) => id.slice(1, -1)) : null;
}

function bytesOf(content: ArrayBuffer | Uint8Array | string): Uint8Array {
  if (typeof content === "string") return new TextEncoder().encode(content);
  return content instanceof Uint8Array ? content : new Uint8Array(content);
}

export async function parseContent(raw: Uint8Array): Promise<ParsedContent> {
  const parsed = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer", maxNestingDepth: 32 });
  const parts: LocalPart[] = parsed.attachments.map((attachment, index) => {
    const data = bytesOf(attachment.content);
    return {
      data,
      part: {
        partId: `local-${index + 1}`,
        blobId: `local:${index + 1}`,
        size: data.length,
        name: attachment.filename,
        type: attachment.mimeType.toLowerCase(),
        charset: null,
        disposition: attachment.disposition,
        cid: attachment.contentId ?? null,
      },
    };
  });
  return {
    headers: parsed.headers.map((header) => ({ key: header.key, value: header.value })),
    from: addresses(parsed.from),
    to: addresses(parsed.to),
    cc: addresses(parsed.cc),
    replyTo: addresses(parsed.replyTo),
    subject: parsed.subject ?? null,
    date: parsed.date ?? null,
    messageId: ids(parsed.messageId),
    inReplyTo: ids(parsed.inReplyTo),
    references: ids(parsed.references),
    text: parsed.text ?? null,
    html: parsed.html ?? null,
    parts,
  };
}

/**
 * The Email the reading pane shows: the outer message's identity (id,
 * keywords, mailboxes) with the protected content. Header fields from inside
 * replace the outer ones only when `useInner` (the payload was signed or
 * decrypted, RFC 9788 §4).
 */
export function toEmail(outer: Email, content: ParsedContent, useInner: boolean): Email {
  const bodyValues: Email["bodyValues"] = {};
  const textBody: EmailBodyPart[] = [];
  const htmlBody: EmailBodyPart[] = [];
  const textPart = (partId: string, type: string, value: string): EmailBodyPart => {
    bodyValues[partId] = { value, isEncodingProblem: false, isTruncated: false };
    return { partId, blobId: null, size: value.length, name: null, type, charset: "utf-8", disposition: null, cid: null };
  };
  if (content.text !== null) textBody.push(textPart("local-text", "text/plain", content.text));
  if (content.html !== null) htmlBody.push(textPart("local-html", "text/html", content.html));
  else if (content.text !== null) htmlBody.push(textBody[0]!);
  const pick = <T,>(inner: T | null, outerValue: T): T => (useInner && inner !== null ? inner : outerValue);
  return {
    ...outer,
    from: pick(content.from, outer.from),
    to: pick(content.to, outer.to),
    cc: pick(content.cc, outer.cc),
    replyTo: pick(content.replyTo, outer.replyTo),
    subject: pick(content.subject, outer.subject),
    messageId: pick(content.messageId, outer.messageId),
    inReplyTo: pick(content.inReplyTo, outer.inReplyTo),
    references: pick(content.references, outer.references),
    sentAt: useInner && content.date ? new Date(content.date).toISOString() : outer.sentAt,
    textBody,
    htmlBody,
    attachments: content.parts.map((part) => part.part),
    bodyValues,
    hasAttachment: content.parts.some((part) => part.part.disposition !== "inline"),
    preview: (content.text ?? "").replace(/\s+/g, " ").trim().slice(0, 256),
  };
}
