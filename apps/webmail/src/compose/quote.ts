import type { Email, EmailAddress, Identity } from "@rustpost/jmap-client";
import { htmlOf, textOf } from "../mail/body.ts";
import { escapeHtml, sanitizeEmailHtml } from "../sanitize/sanitizeHtml.ts";
import { dedupeAddresses } from "./addresses.ts";
import { newContentId } from "./draft.ts";
import { textToHtml } from "./html.ts";

/** Reply prefixes in common languages; the one we add is always `Re:` (RFC 5322 §3.6.5). */
const REPLY_PREFIX = /^\s*(?:re|aw|sv|antw|vs|ynt|odp|r)\s*(?:\[\d+\])?\s*[:：]\s*/i;
const FORWARD_PREFIX = /^\s*(?:fwd?|tr|rv|wg|enc|vb|i|fs)\s*(?:\[\d+\])?\s*[:：]\s*/i;

function stripAll(subject: string, prefix: RegExp): string {
  let current = subject;
  for (let guard = 0; guard < 20 && prefix.test(current); guard++) current = current.replace(prefix, "");
  return current.trim();
}

/** `Re: <subject>`, never `Re: Re: …` however many times it was answered. */
export function replySubject(subject: string | null): string {
  return `Re: ${stripAll(subject ?? "", REPLY_PREFIX)}`.trimEnd();
}

/** `Fwd: <subject>`, without stacking forward prefixes. */
export function forwardSubject(subject: string | null): string {
  return `Fwd: ${stripAll(subject ?? "", FORWARD_PREFIX)}`.trimEnd();
}

/** `In-Reply-To` and `References` of a reply or forward (RFC 5322 §3.6.4). */
export function threadingHeaders(original: Pick<Email, "messageId" | "references" | "inReplyTo">): {
  inReplyTo: string[] | null;
  references: string[] | null;
} {
  const messageIds = original.messageId ?? [];
  if (messageIds.length === 0) return { inReplyTo: null, references: original.references ?? null };
  const parents = original.references?.length ? original.references : (original.inReplyTo ?? []);
  const references = [...new Set([...parents, ...messageIds])];
  return { inReplyTo: [...messageIds], references };
}

const lower = (address: EmailAddress) => address.email.toLowerCase();
const CID_MARKER = "data:image/png;rp-cid,";

/**
 * Recipients of a reply. Reply goes to Reply-To (or From); reply all adds the
 * other To and Cc recipients. The user's own addresses are never included,
 * except when they wrote the original (replying to your own sent message
 * goes to its recipients).
 */
export function replyRecipients(
  original: Pick<Email, "from" | "replyTo" | "to" | "cc">,
  own: Pick<Identity, "email">[],
  all: boolean,
): { to: EmailAddress[]; cc: EmailAddress[] } {
  const mine = new Set(own.map((identity) => identity.email.toLowerCase()));
  const from = original.from ?? [];
  const wroteIt = from.length > 0 && from.every((address) => mine.has(lower(address)));
  const primary = wroteIt ? (original.to ?? []) : original.replyTo?.length ? original.replyTo : from;
  const notMine = (address: EmailAddress) => !mine.has(lower(address));
  const to = dedupeAddresses(primary.filter(notMine));
  if (!all) return { to: to.length > 0 ? to : primary.slice(0, 1), cc: [] };
  const others = wroteIt ? [] : (original.to ?? []);
  const toAll = dedupeAddresses([...to, ...others.filter(notMine)]);
  const cc = dedupeAddresses((original.cc ?? []).filter(notMine), toAll.map(lower));
  return { to: toAll, cc };
}

/**
 * An inline image carried into a new message: its local preview URL and the
 * Content-ID it gets there. The received Content-ID is not reused: it comes
 * from the sender and may not survive the trip back into a header.
 */
export interface CarriedImage {
  url: string;
  cid: string;
}

/**
 * The original message as editor HTML, sanitized with the same rules as the
 * reading pane. Remote and unresolved inline images are left out; `inline`
 * maps received Content-IDs (lower case) to the images that are carried along.
 */
export function quotedBody(email: Email, inline: Map<string, CarriedImage> = new Map()): string {
  const html = htmlOf(email);
  if (html === null) return textToHtml(textOf(email));
  // The sanitizer only lets data: images through, so carried images go in as
  // markers and get their local preview URL afterwards. A marker holds a
  // token drawn for this call, so the message cannot forge one.
  const token = newContentId().split("@")[0];
  const markers = new Map<string, CarriedImage>();
  const resolveCid = (cid: string) => {
    const carried = inline.get(cid.toLowerCase());
    if (!carried) return undefined;
    const marker = `${CID_MARKER}${token}-${markers.size}`;
    markers.set(marker, carried);
    return marker;
  };
  const sanitized = sanitizeEmailHtml(html, { resolveCid });
  const doc = new DOMParser().parseFromString(`<!doctype html><html><body>${sanitized.html}</body></html>`, "text/html");
  for (const image of Array.from(doc.body.querySelectorAll("img"))) {
    const carried = markers.get(image.getAttribute("src") ?? "");
    if (carried) {
      image.setAttribute("src", carried.url);
      image.setAttribute("data-cid", carried.cid);
    } else {
      image.remove();
    }
  }
  for (const element of Array.from(doc.body.querySelectorAll("style"))) element.remove();
  return doc.body.innerHTML;
}

/** A reply: the attribution line, then the original in a quote. */
export function replyQuoteHtml(attribution: string, body: string): string {
  return `<p>${escapeHtml(attribution)}</p><blockquote>${body}</blockquote>`;
}

/** A forward: a header block with the original's fields, then its body. */
export function forwardQuoteHtml(title: string, fields: [label: string, value: string][], body: string): string {
  const lines = fields.filter(([, value]) => value).map(([label, value]) => `<strong>${escapeHtml(label)}</strong> ${escapeHtml(value)}`);
  return `<p>${escapeHtml(title)}<br>${lines.join("<br>")}</p><blockquote>${body}</blockquote>`;
}
