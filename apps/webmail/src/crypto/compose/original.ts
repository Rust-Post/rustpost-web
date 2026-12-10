/**
 * Replying to, forwarding or editing a protected message (docs/crypto.md 5.6,
 * 7.2, 7.3): the decrypted content from this tab's cache, and the toggles the
 * new message starts with.
 */
import type { Email, KeyType } from "@rustpost/jmap-client";
import { type DraftController, type DraftFields, newContentId } from "../../compose/draft.ts";
import type { CarriedImage } from "../../compose/quote.ts";
import { cachedRead } from "../reading/cache.ts";

const ENCRYPTED = new Set(["pgp-encrypted", "pgp-inline-encrypted", "smime-encrypted"]);

/** Reads the toggles back from a decrypted draft's inner `X-RustPost-Draft` field. */
export function draftMarker(headers: { key: string; value: string }[]): { sign: boolean; encrypt: boolean; type: KeyType } | null {
  const value = headers.find((header) => header.key.toLowerCase() === "x-rustpost-draft")?.value;
  if (!value) return null;
  const params = Object.fromEntries(value.split(";").map((part) => part.trim().split("=").map((item) => item.trim())));
  return { sign: params.sign === "1", encrypt: params.encrypt !== "0", type: params.type === "smime" ? "smime" : "openpgp" };
}

type Pending = Parameters<DraftController["addPending"]>[0];

export interface ProtectedOriginal {
  email: Email;
  protection: Partial<Pick<DraftFields, "sign" | "encrypt" | "cryptoType">>;
  /** Inline images and attachments of the decrypted content, kept in the browser. */
  localParts?: { inline: Map<string, CarriedImage>; pending: Pending };
  /** An encrypted draft that was not decrypted in this tab. */
  locked: boolean;
}

export function protectedOriginal(email: Email, isDraft = false): ProtectedOriginal {
  if (!email.security) return { email, protection: {}, locked: false };
  const encrypted = ENCRYPTED.has(email.security);
  const read = cachedRead(email.id);
  const type: KeyType = email.security.startsWith("smime") ? "smime" : "openpgp";
  if (!read?.email) return { email, protection: encrypted ? { encrypt: true, cryptoType: type } : {}, locked: encrypted && isDraft };
  const marker = isDraft ? draftMarker(read.innerHeaders) : null;
  const protection = marker ? { sign: marker.sign, encrypt: marker.encrypt, cryptoType: marker.type } : read.encrypted ? { encrypt: true, cryptoType: type } : {};
  const inline = new Map<string, CarriedImage>();
  const pending: Pending = [];
  for (const part of read.parts) {
    const blob = new Blob([part.data.slice() as Uint8Array<ArrayBuffer>], { type: part.part.type });
    const received = part.part.cid?.replace(/^<|>$/g, "");
    if (received && part.part.type.startsWith("image/") && part.part.disposition !== "attachment") {
      const previewUrl = URL.createObjectURL(blob);
      const cid = newContentId();
      inline.set(received.toLowerCase(), { url: previewUrl, cid });
      pending.push({ name: part.part.name ?? received, type: part.part.type, size: blob.size, inline: true, cid, previewUrl, bytes: Promise.resolve(blob) });
    } else {
      pending.push({ name: part.part.name ?? "attachment", type: part.part.type, size: blob.size, bytes: Promise.resolve(blob) });
    }
  }
  return { email: { ...read.email, id: email.id, keywords: email.keywords, mailboxIds: email.mailboxIds }, protection, localParts: { inline, pending }, locked: false };
}
