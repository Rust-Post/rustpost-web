import { ATTACHMENT_LIMITS, cleanExtension, type AttachmentPolicy } from "../api/attachments.ts";
import type { FieldError } from "../api/types.ts";
import type { Answer } from "./antispam.ts";

/**
 * The blocked attachment types of each domain (server docs/attachments.md
 * section 6), in memory. acme.example has a custom list and refuses
 * password-protected archives; the other domains use the defaults.
 */

type Json = Record<string, unknown>;

/** RFC 3339 without fractions, as the server writes it. */
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** `rp_mime::attachments::DEFAULT_BLOCKED` (docs/attachments.md section 2). */
export const DEFAULT_BLOCKED = [
  "ade", "adp", "apk", "appref-ms", "application", "appx", "appxbundle", "bat", "cab", "chm", "cmd", "com", "cpl",
  "diagcab", "diagcfg", "diagpack", "dll", "dmg", "ex_", "exe", "gadget", "hta", "img", "inf", "ins", "iso", "isp", "jar",
  "jnlp", "js", "jse", "lib", "lnk", "mde", "mjs", "msc", "msi", "msix", "msixbundle", "msp", "mst", "nsh", "pif", "ps1",
  "psm1", "reg", "scf", "scr", "sct", "settingcontent-ms", "shb", "sys", "url", "vb", "vbe", "vbs", "vhd", "vhdx", "vxd",
  "wsc", "wsf", "wsh", "xll",
].sort();

interface Stored {
  enabled: boolean;
  /** null: the built-in list. */
  extensions: string[] | null;
  blockEncrypted: boolean;
  revision: number;
  updatedAt: string;
  /** The id of the save that produced this revision. */
  saveId: string | null;
}

/** A save id as the contract allows it. */
const SAVE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export class MockAttachments {
  #now: () => number;
  #policies = new Map<string, Stored>();
  /** One sequence for all domains: a revision is never given twice (docs/attachments.md section 6). */
  #sequence = 2;
  #others = 0;
  /** The built-in list this server sends. A test may set a long one, to reach the limit with few types in a custom list. */
  builtIn: readonly string[] = DEFAULT_BLOCKED;

  constructor(now: () => number) {
    this.#now = now;
    this.#policies.set("acme.example", {
      enabled: true,
      extensions: ["bat", "cmd", "exe", "js", "lnk", "msi", "ps1", "scr", "vbs"],
      blockEncrypted: true,
      revision: 2,
      updatedAt: iso(now() - 12 * 86_400_000),
      saveId: null,
    });
  }

  policy(domain: string): AttachmentPolicy {
    const stored = this.#policies.get(domain);
    return {
      domain,
      enabled: stored?.enabled ?? true,
      useDefaults: !stored || stored.extensions === null,
      extensions: stored?.extensions ? [...stored.extensions] : [...this.builtIn].sort(),
      blockEncrypted: stored?.blockEncrypted ?? false,
      defaults: [...this.builtIn].sort(),
      revision: stored?.revision ?? 0,
      updatedAt: stored?.updatedAt ?? null,
      saveId: stored?.saveId ?? null,
    };
  }

  /** Test helper: another administrator saves this policy. */
  changeAs(domain: string, change: { enabled?: boolean; extensions?: string[] | null; blockEncrypted?: boolean }): AttachmentPolicy {
    const current = this.policy(domain);
    this.#policies.set(domain, {
      enabled: change.enabled ?? current.enabled,
      extensions: change.extensions === undefined ? (current.useDefaults ? null : current.extensions) : change.extensions && [...new Set(change.extensions)].sort(),
      blockEncrypted: change.blockEncrypted ?? current.blockEncrypted,
      revision: ++this.#sequence,
      updatedAt: iso(this.#now()),
      saveId: `other-${++this.#others}`,
    });
    return this.policy(domain);
  }

  /** Deleting a domain deletes its policy (rule 11). */
  forget(domain: string): void {
    this.#policies.delete(domain);
  }

  /** `GET` and `PUT .../domains/{name}/attachments`; the caller checks roles. */
  handle(method: string, domain: string, body: Json): Answer {
    if (method === "GET") return { status: 200, body: this.policy(domain) };
    if (method !== "PUT") return { status: 404 };
    const errors: FieldError[] = [];
    for (const field of ["enabled", "useDefaults", "blockEncrypted"] as const) {
      if (typeof body[field] !== "boolean") errors.push({ field, code: "value.invalid" });
    }
    const revision = body.expectedRevision;
    if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 0) errors.push({ field: "expectedRevision", code: "value.invalid" });
    // Optional; when sent, the server names it in the policy it produces.
    const saveId = body.saveId;
    // null is no save id, as left out (serde reads both as none).
    if (saveId !== undefined && saveId !== null && (typeof saveId !== "string" || !SAVE_ID.test(saveId))) errors.push({ field: "saveId", code: "value.invalid" });
    const raw = body.extensions;
    let extensions: string[] = [];
    if (body.useDefaults === true) {
      // Ignored, but it must still have the shape: absent, null or a list of strings (as the server reads it).
      if (raw !== undefined && raw !== null && (!Array.isArray(raw) || raw.some((entry) => typeof entry !== "string"))) {
        errors.push({ field: "extensions", code: "value.invalid" });
      }
    } else if (raw === undefined || raw === null) {
      // null is no list, as left out.
      errors.push({ field: "extensions", code: "value.required" });
    } else if (!Array.isArray(raw) || raw.some((entry) => typeof entry !== "string")) {
      errors.push({ field: "extensions", code: "value.invalid" });
    } else {
      // Checked before lower-casing, as the server does: the Kelvin sign isn't "k".
      const cleaned = (raw as string[]).map(cleanExtension);
      const bad = cleaned.findIndex((entry) => entry === null);
      extensions = [...new Set(cleaned.filter((entry): entry is string => entry !== null))].sort();
      if (bad >= 0) errors.push({ field: `extensions[${bad}]`, code: "extension.invalid" });
      else if (extensions.length > ATTACHMENT_LIMITS.maxExtensions) errors.push({ field: "extensions", code: "value.range" });
    }
    if (errors.length > 0) return { status: 422, errors };
    const current = this.policy(domain);
    if (revision !== current.revision) return { status: 409, code: "attachments.changed" };
    this.#policies.set(domain, {
      enabled: body.enabled as boolean,
      extensions: body.useDefaults ? null : extensions,
      blockEncrypted: body.blockEncrypted as boolean,
      revision: ++this.#sequence,
      updatedAt: iso(this.#now()),
      saveId: typeof saveId === "string" ? saveId : null,
    });
    return { status: 200, body: this.policy(domain) };
  }
}
