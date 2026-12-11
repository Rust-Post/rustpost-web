import type { ServedCertificate } from "../api/tls.ts";

const DAY = 86_400_000;
/** The overview warns from this many days before the certificate expires. */
export const WARN_DAYS = 21;
/** And shows an error from this many. */
export const ERROR_DAYS = 7;

export type ExpiryLevel = "ok" | "warning" | "error" | "expired";

/** How close the served certificate is to its end. */
export function expiryLevel(certificate: Pick<ServedCertificate, "notAfter">, now: number): ExpiryLevel {
  const end = Date.parse(certificate.notAfter);
  if (!Number.isFinite(end)) return "ok";
  if (end <= now) return "expired";
  if (end - now <= ERROR_DAYS * DAY) return "error";
  if (end - now <= WARN_DAYS * DAY) return "warning";
  return "ok";
}

/** Whole days left, rounded up ("expires in 3 days" while 2.5 are left). */
export function daysLeft(certificate: Pick<ServedCertificate, "notAfter">, now: number): number {
  return Math.max(0, Math.ceil((Date.parse(certificate.notAfter) - now) / DAY));
}
