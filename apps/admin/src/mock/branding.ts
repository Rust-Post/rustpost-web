import type { StoredBranding } from "../api/branding.ts";
import type { FieldError } from "../api/types.ts";
import type { Answer } from "./antispam.ts";

/** The branding (server docs/branding.md), in memory, empty at first. */

type Json = Record<string, unknown>;
const SLOTS = ["logo", "logoDark", "icon"] as const;
const PNG = "\x89PNG\r\n\x1a\n";

/** RFC 3339 without fractions, as the server writes it. */
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** The size a PNG's header gives, or null when it isn't one. */
function pngSize(base64: string): { width: number; height: number } | null {
  let bytes: string;
  try {
    bytes = atob(base64);
  } catch {
    return null;
  }
  if (!bytes.startsWith(PNG) || bytes.length < 45) return null;
  const number = (at: number) => [0, 1, 2, 3].reduce((n, i) => n * 256 + bytes.charCodeAt(at + i), 0);
  return { width: number(16), height: number(20) };
}

export class MockBranding {
  #now: () => number;
  stored: StoredBranding = {
    name: null,
    primaryColor: null,
    accentColor: null,
    logo: null,
    logoDark: null,
    icon: null,
    revision: 0,
    updatedAt: null,
  };

  constructor(now: () => number) {
    this.#now = now;
  }

  /** Test helper: another administrator saves. */
  changeAs(change: Partial<StoredBranding>): void {
    this.stored = { ...this.stored, ...change, revision: this.stored.revision + 1, updatedAt: iso(this.#now()) };
  }

  handle(method: string, body: Json): Answer {
    if (method === "GET") return { status: 200, body: this.stored };
    if (method !== "PUT") return { status: 404 };
    const errors: FieldError[] = [];
    const next: StoredBranding = { ...this.stored };
    const name = body.name ?? null;
    if (name !== null && (typeof name !== "string" || [...name.trim()].length > 60 || /\p{Cc}/u.test(name.trim()))) errors.push({ field: "name", code: "value.invalid" });
    else next.name = (name as string | null)?.trim() || null;
    for (const field of ["primaryColor", "accentColor"] as const) {
      const value = body[field] ?? null;
      if (value !== null && (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value.trim()))) errors.push({ field, code: "value.invalid" });
      else next[field] = (value as string | null)?.trim().toLowerCase() ?? null;
    }
    for (const slot of SLOTS) {
      const value = body[slot];
      if (value === undefined) continue;
      if (value === null) {
        next[slot] = null;
        continue;
      }
      const size = typeof value === "string" ? pngSize(value) : null;
      if (!size) errors.push({ field: slot, code: "image.invalid" });
      else if ((value as string).length > (256 * 1024 * 4) / 3 + 4 || size.width > 2048 || size.height > 2048) errors.push({ field: slot, code: "image.too_large" });
      else {
        // Not the server's path: an `<img>` doesn't go through the mock's fetch.
        next[slot] = { url: `data:image/png;base64,${value as string}`, ...size };
      }
    }
    if (typeof body.expectedRevision !== "number") errors.push({ field: "expectedRevision", code: "value.required" });
    if (errors.length > 0) return { status: 422, errors };
    if (body.expectedRevision !== this.stored.revision) return { status: 409, code: "branding.changed" };
    this.stored = { ...next, revision: this.stored.revision + 1, updatedAt: iso(this.#now()) };
    return { status: 200, body: this.stored };
  }
}
