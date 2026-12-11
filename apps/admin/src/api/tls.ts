import { request } from "./http.ts";

/**
 * Types and endpoints of the server's certificate (server docs/acme.md,
 * section 11). Server administrators only. Times are RFC 3339.
 */

export type TlsSource = "acme" | "uploaded" | "files" | "selfSigned" | "none";
export type KeyType = "ecdsa-p256" | "rsa-2048";
export type AcmeChallenge = "tls-alpn-01" | "http-01";
export type AcmePhase = "idle" | "ordering" | "authorizing" | "finalizing" | "downloading" | "installing" | "backoff";

export interface ServedCertificate {
  /** null for a certificate from the configuration file. */
  generation: number | null;
  names: string[];
  issuer: string;
  notBefore: string;
  notAfter: string;
  /** null for any other kind of key. */
  keyType: KeyType | null | (string & {});
  /** The `3 1 1` TLSA value of the certificate's key. */
  tlsa: string;
  selfSigned: boolean;
}

export interface AcmeError {
  at: string;
  code: string;
  detail: string | null;
  names: string[];
}

/** An optional name the last order left out (docs/acme.md, section 4). */
export interface LeftOutName {
  name: string;
  /** `dns.elsewhere`, `dns.missing`, `validation.failed`, … */
  reason: string;
  detail: string | null;
  /** When it is tried again by itself; null when only the administrator puts it back. */
  until: string | null;
}

export interface AcmeStatus {
  directory: string;
  /** `mailto:` address, or null. */
  contact: string | null;
  challenge: AcmeChallenge | (string & {});
  keyType: KeyType | (string & {});
  /** The optional names ticked; the hostname is always on the certificate. */
  names: string[];
  /** An external account binding key is stored (it is never returned). */
  eab: boolean;
  phase: AcmePhase | (string & {});
  renewAt: string | null;
  /** The earliest next order (backoff, limits). */
  nextAttempt: string | null;
  renewRequested: boolean;
  lastError: AcmeError | null;
  leftOut: LeftOutName[];
}

export interface TlsKey {
  keyType: KeyType | (string & {});
  tlsa: string;
  createdAt: string;
}

export interface NextTlsKey extends TlsKey {
  /** When a secure lookup first found its TLSA record. */
  firstSeenInDns: string | null;
  /** null until it can be switched; in the past (or now) once allowed. */
  switchAllowedAt: string | null;
}

export interface CandidateNames {
  domain: string;
  names: string[];
}

export interface TlsState {
  hostname: string;
  source: TlsSource | (string & {});
  /** False when the configuration file names the certificate files. */
  editable: boolean;
  /** `[http] acme_listen` is set, so HTTP-01 can be used. */
  httpChallengeAvailable: boolean;
  certificate: ServedCertificate | null;
  /** null unless the source is `acme`. */
  acme: AcmeStatus | null;
  keys: { current: TlsKey | null; next: NextTlsKey | null };
  candidates: CandidateNames[];
}

export interface AcmeSettings {
  directory: string;
  /** A plain address; null for none. */
  contact: string | null;
  challenge: AcmeChallenge;
  keyType: KeyType;
  names: string[];
  agreeTerms: true;
  eab: { keyId: string; hmacKey: string } | null;
}

export type PreflightStatus = "ok" | "dns.elsewhere" | "dns.missing" | "dns.failed";

export interface PreflightResult {
  name: string;
  status: PreflightStatus | (string & {});
  addresses: string[];
}

export interface Preflight {
  results: PreflightResult[];
  /** Empty when the hostname does not resolve: nothing can be ordered then. */
  hostnameAddresses: string[];
}

export interface CertificateUpload {
  cert: string;
  key: string;
  confirmKeyChange: boolean;
}

export const LETS_ENCRYPT = "https://acme-v02.api.letsencrypt.org/directory";
export const LETS_ENCRYPT_STAGING = "https://acme-staging-v02.api.letsencrypt.org/directory";
/** Let's Encrypt's agreements; the current one is linked from there. */
export const LETS_ENCRYPT_TERMS = "https://letsencrypt.org/repository/";

/** The name of the TLSA record of the server's SMTP port (docs/dane.md). */
export function tlsaName(hostname: string): string {
  return `_25._tcp.${hostname.replace(/\.$/, "")}.`;
}

export const tlsApi = {
  get: (signal?: AbortSignal) => request<TlsState>("GET", "/api/admin/tls", undefined, signal),
  setAcme: (settings: AcmeSettings, signal?: AbortSignal) => request<TlsState>("PUT", "/api/admin/tls/acme", settings, signal),
  renew: (signal?: AbortSignal) => request<TlsState>("POST", "/api/admin/tls/acme/renew", {}, signal),
  preflight: (names: string[], signal?: AbortSignal) => request<Preflight>("POST", "/api/admin/tls/preflight", { names }, signal),
  upload: (upload: CertificateUpload, signal?: AbortSignal) => request<TlsState>("PUT", "/api/admin/tls/upload", upload, signal),
  stageKey: (signal?: AbortSignal) => request<TlsState>("POST", "/api/admin/tls/key/next", {}, signal),
  switchKey: (signal?: AbortSignal) => request<TlsState>("POST", "/api/admin/tls/key/switch", {}, signal),
  discardKey: (signal?: AbortSignal) => request<TlsState>("DELETE", "/api/admin/tls/key/next", undefined, signal),
};
