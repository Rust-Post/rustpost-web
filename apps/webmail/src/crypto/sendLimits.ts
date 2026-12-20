import type { KeyType } from "@rustpost/jmap-client";

/** Over this much, encrypted sending may be slow (docs/crypto.md 7.2). */
export const SLOW_BYTES = 25_000_000;
/** The limit of one upload when the session does not say (`maxSizeUpload`). */
export const DEFAULT_UPLOAD_BYTES = 50_000_000;

/**
 * A signed or encrypted message is built in the browser and uploaded as one
 * blob, so all of it must fit the limit of one upload (`maxSizeUpload`). It is
 * larger than its parts: they go into it in base64, and encrypting puts the
 * whole of it in base64 once more (the OpenPGP armor, or the S/MIME DER), so
 * an encrypted message is close to twice its attachments. These estimates are
 * a little above the real size, never below it (sendLimits.test.ts checks
 * them against messages built for real).
 */
export interface Protection {
  encrypt: boolean;
  type: KeyType;
}

/** The headers of one part, without its file name. */
const PART_BYTES = 512;
const UTF8 = new TextEncoder();
/**
 * Everything but the attachments: the header fields, the text and the HTML of
 * the body, the signature with its certificates, the keys of the recipients and
 * the outer message. A body that does not fit in it is caught when the message
 * is built (send.ts).
 */
const AROUND_BYTES = 640 * 1024;

/** Bytes of `n` bytes in base64, in lines of `width` characters ended by CRLF. */
function base64Size(n: number, width: number): number {
  const chars = Math.ceil(n / 3) * 4;
  return chars + Math.ceil(chars / width) * 2;
}

/**
 * What one attachment of `bytes` named `name` adds to the signed or encrypted
 * payload: base64 in lines of 76, and its headers. The name is in them twice
 * (`name` and `filename`), each byte of it percent-encoded at worst (RFC 2231).
 */
export function encodedPart(bytes: number, name = ""): number {
  return base64Size(bytes, 76) + PART_BYTES + 6 * UTF8.encode(name).length;
}

/** The size of the whole signed or encrypted message whose attachments add `encoded` (the sum of `encodedPart`) to it. */
export function protectedSize(encoded: number, protection: Protection): number {
  const payload = encoded + AROUND_BYTES;
  // Encrypted, all of it is in base64 once more: the OpenPGP armor has lines of 64; S/MIME puts the DER in lines of 76.
  return protection.encrypt ? base64Size(payload, protection.type === "openpgp" ? 64 : 76) : payload;
}
