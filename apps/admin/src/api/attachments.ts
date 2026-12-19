import { request } from "./http.ts";

/**
 * Types and endpoints of the blocked attachment types of a domain (server
 * docs/attachments.md section 6).
 */

export interface AttachmentPolicy {
  domain: string;
  /** Mail with a blocked file is refused. */
  enabled: boolean;
  /** The domain follows the built-in list as it changes between releases. */
  useDefaults: boolean;
  /** The list in force, sorted: the built-in list while `useDefaults`. */
  extensions: string[];
  /** Archives protected by a password (ZIP, RAR, 7z) are refused too. */
  blockEncrypted: boolean;
  /** The built-in list, sorted. */
  defaults: string[];
  /** 0 until the first save. */
  revision: number;
  /** When it was last saved (RFC 3339), or null. */
  updatedAt: string | null;
  /** The `saveId` of the save that produced this revision, or null. */
  saveId: string | null;
}

export interface UpdateAttachmentPolicy {
  enabled: boolean;
  useDefaults: boolean;
  /** Ignored by the server when `useDefaults` is true. */
  extensions: string[];
  blockEncrypted: boolean;
  /** The revision the change was made from: an older one gets 409 `attachments.changed`. */
  expectedRevision: number;
  /** Chosen by the client, unique per save attempt: a read naming it proves the save landed. */
  saveId: string;
}

/** What the server accepts (docs/attachments.md section 6). */
export const ATTACHMENT_LIMITS = { maxExtensions: 500, maxLength: 32 } as const;

/** Checked before lower-casing, as the server does: the Kelvin sign would otherwise become "k". */
const EXTENSION = /^[A-Za-z0-9_-]{1,32}$/;

/** An extension as the server stores it (trimmed, without a leading dot, lower case), or null when it isn't one. */
export function cleanExtension(raw: string): string | null {
  const bare = raw.trim().replace(/^\./, "");
  return EXTENSION.test(bare) ? bare.toLowerCase() : null;
}

/**
 * Reads what an administrator typed or pasted (".EXE", "exe, js  vbs"):
 * the valid extensions, without duplicates, and the first invalid one.
 */
export function parseExtensions(text: string): { extensions: string[]; invalid: string | null } {
  // A set keeps the order of first appearance and finds a duplicate at once: a long paste stays linear.
  const extensions = new Set<string>();
  let invalid: string | null = null;
  for (const part of text.split(/[\s,;]+/)) {
    if (!part) continue;
    const extension = cleanExtension(part);
    if (extension === null) {
      invalid ??= part;
      continue;
    }
    extensions.add(extension);
  }
  return { extensions: [...extensions], invalid };
}

const enc = encodeURIComponent;

export const attachmentsApi = {
  get: (domain: string, signal?: AbortSignal) =>
    request<AttachmentPolicy>("GET", `/api/admin/domains/${enc(domain)}/attachments`, undefined, signal),
  update: (domain: string, body: UpdateAttachmentPolicy, signal?: AbortSignal) =>
    request<AttachmentPolicy>("PUT", `/api/admin/domains/${enc(domain)}/attachments`, body, signal),
};
