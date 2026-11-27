import type { Email, EmailBodyPart } from "@rustmail/jmap-client";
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

/** Inline parts that the HTML references by Content-ID. */
export function inlineParts(email: Email): EmailBodyPart[] {
  const html = htmlOf(email) ?? "";
  return [...email.attachments, ...email.htmlBody].filter(
    (part) => part.cid && part.blobId && part.type.startsWith("image/") && html.toLowerCase().includes(stripCid(part.cid).toLowerCase()),
  );
}
