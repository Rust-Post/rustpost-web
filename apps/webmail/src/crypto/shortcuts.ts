/** The encryption shortcuts (docs/crypto.md 7.6), as the shortcut dialog lists them. */
export const CRYPTO_KEYS = {
  encrypt: ["Alt", "Shift", "E"],
  sign: ["Alt", "Shift", "S"],
  lock: ["Alt", "Shift", "L"],
} as const;

/** The raw message download (section 5.5). */
export const RAW_MESSAGE = { name: "message.eml", type: "message/rfc822" } as const;

/** Names of the two standards; not translated. */
export const KIND_NAMES = { openpgp: "OpenPGP", smime: "S/MIME" } as const;

/** File names and types of what the page lets people save. */
export const FILES = {
  publicKey: (fingerprint: string) => ({ name: `${fingerprint}.asc`, type: "application/pgp-keys" }),
  secretKey: (fingerprint: string) => ({ name: `${fingerprint}-secret.asc`, type: "application/pgp-keys" }),
  revocation: (fingerprint: string) => ({ name: `${fingerprint}-revocation.asc`, type: "application/pgp-keys" }),
  certificate: (fingerprint: string) => ({ name: `${fingerprint}.cer`, type: "application/pkix-cert" }),
  pkcs12: (fingerprint: string) => ({ name: `${fingerprint}.p12`, type: "application/x-pkcs12" }),
} as const;

/** A data: URL for a decrypted inline image (CSP allows data: images). */
export function dataUrl(type: string, base64: string): string {
  return `data:${type};base64,${base64}`;
}

export const STALE_MARK = "fresh";

export const DEFAULT_KIND = "openpgp" as const;
export const DOWNLOAD_FAILED = "download";

/** Status chip colours of keys. */
export const CHIP_COLORS = { active: "success", soon: "warning", expired: "default", revoked: "error" } as const;

/** "in 12 days" (section 7.8). */
export function relativeDays(locale: string, days: number): string {
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day");
}
