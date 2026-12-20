import type { TlsState } from "../api/tls.ts";

const DAY = 86_400_000;
/** A certificate renewed by hand: a warning from this many days before it expires. */
export const WARN_DAYS = 21;
/** And an error from this many. */
export const ERROR_DAYS = 7;
/** An automatic certificate: an error once less than this share of its lifetime is left. */
export const ACME_ERROR_SHARE = 0.1;

export type ExpiryLevel = "ok" | "warning" | "error" | "expired";

type Served = Pick<NonNullable<TlsState["certificate"]>, "notBefore" | "notAfter">;

/**
 * How close the served certificate is to its end (server docs/acme.md,
 * section 11). An automatic certificate may live a day or 45 days and is
 * renewed well before its end, so fixed days would flag a healthy one: it
 * warns once its renewal is late, and is an error once less than a tenth of
 * its lifetime is left. Any other certificate warns 21 days before its end,
 * and is an error from 7.
 */
export function expiryLevel(certificate: Served, now: number, tls?: Pick<TlsState, "source" | "acme">): ExpiryLevel {
  const end = Date.parse(certificate.notAfter);
  if (!Number.isFinite(end)) return "ok";
  if (end <= now) return "expired";
  if (tls?.source === "acme") {
    const start = Date.parse(certificate.notBefore);
    const lifetime = Number.isFinite(start) && end > start ? end - start : null;
    if (lifetime !== null && end - now < lifetime * ACME_ERROR_SHARE) return "error";
    const renewAt = tls.acme?.renewAt ? Date.parse(tls.acme.renewAt) : Number.NaN;
    return Number.isFinite(renewAt) && renewAt <= now ? "warning" : "ok";
  }
  if (end - now <= ERROR_DAYS * DAY) return "error";
  if (end - now <= WARN_DAYS * DAY) return "warning";
  return "ok";
}

/** Whole days left, rounded up ("expires in 3 days" while 2.5 are left). */
export function daysLeft(certificate: Pick<Served, "notAfter">, now: number): number {
  return Math.max(0, Math.ceil((Date.parse(certificate.notAfter) - now) / DAY));
}
