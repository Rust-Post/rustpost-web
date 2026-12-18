import type { Email, EmailBodyPart } from "@rustpost/jmap-client";
import { stripCid } from "../sanitize/css.ts";

/** The HTML parts joined, or null when the message has no HTML body. */
export function htmlOf(email: Pick<Email, "htmlBody" | "bodyValues">): string | null {
  const parts = email.htmlBody.filter((part) => part.type === "text/html" && part.partId && email.bodyValues[part.partId]);
  if (parts.length === 0) return null;
  return parts.map((part) => email.bodyValues[part.partId!]!.value).join("\n");
}

export function textOf(email: Pick<Email, "textBody" | "bodyValues">): string {
  return email.textBody
    .filter((part) => part.type === "text/plain" && part.partId && email.bodyValues[part.partId])
    .map((part) => email.bodyValues[part.partId!]!.value)
    .join("\n\n");
}

/** The same part of a message, wherever it is listed: an inline image can be both an attachment and part of the HTML body (RFC 8621 4.1.4). */
export const partKey = (part: EmailBodyPart): unknown => part.partId ?? part.blobId ?? part;

/** Inline parts that the HTML references by Content-ID, each once, in the order of the attachments and then of the body. */
export function inlineParts(email: Email): EmailBodyPart[] {
  const html = htmlOf(email) ?? "";
  const seen = new Set<unknown>();
  return [...email.attachments, ...email.htmlBody].filter((part) => {
    if (!part.cid || !part.blobId || !part.type.startsWith("image/") || !html.toLowerCase().includes(stripCid(part.cid).toLowerCase())) return false;
    if (seen.has(partKey(part))) return false;
    seen.add(partKey(part));
    return true;
  });
}
