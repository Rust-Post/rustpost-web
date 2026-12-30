import type { Branding } from "@rustpost/ui";
import { request } from "./http.ts";

/** The branding of the web apps (server docs/branding.md). */
export interface StoredBranding extends Branding {
  /** 0 until the first save. */
  revision: number;
  /** When it was last saved (RFC 3339), or null. */
  updatedAt: string | null;
}

export interface UpdateBranding {
  name: string | null;
  primaryColor: string | null;
  accentColor: string | null;
  /** Left out: stays. null: removed. A string: a PNG in base64. */
  logo?: string | null;
  logoDark?: string | null;
  icon?: string | null;
  /** The revision the change was made from: another one gets 409 `branding.changed`. */
  expectedRevision: number;
}

export const MAX_NAME = 60;
export const MAX_IMAGE_BYTES = 256 * 1024;

export const brandingApi = {
  get: (signal?: AbortSignal) => request<StoredBranding>("GET", "/api/admin/branding", undefined, signal),
  update: (body: UpdateBranding, signal?: AbortSignal) => request<StoredBranding>("PUT", "/api/admin/branding", body, signal),
};
