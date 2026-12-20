import { request } from "./http.ts";

/**
 * Types and endpoints of the server's certificate (server docs/acme.md,
 * section 11). Server administrators only. Times are RFC 3339.
 */

export type TlsSource = "acme" | "uploaded" | "files" | "selfSigned" | "none";
/** The kinds of key the ACME settings take. */
export type KeyType = "ecdsa-p256" | "rsa-2048";
/** Every kind a served or stored key may have (uploaded and imported certificates bring others). */
export type AnyKeyType = KeyType | "ecdsa-p384" | "rsa-3072" | "rsa-4096";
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
  keyType: AnyKeyType | null | (string & {});
  /** The `3 1 1` TLSA value of the certificate's key; null when the server can't tell. */
  tlsa: string | null;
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
  /** `dns.elsewhere`, `dns.missing`, `validation.failed`, `identifier.refused`, … */
  reason: string;
  detail: string | null;
  /** When it is tried again by itself; null when only the administrator puts it back. */
  until: string | null;
}

export interface AcmeStatus {
  directory: string | null;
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
  keyType: AnyKeyType | (string & {});
  tlsa: string | null;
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
  /** A newer certificate is stored but not served yet (its generation), or null. */
  pendingGeneration?: number | null;
  /** The version of the ACME settings, for PUT /tls/acme's `expectedEpoch`; null before any. */
  settingsEpoch?: number | null;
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
  /** The settingsEpoch the form started from: the server refuses if the settings changed since (tls.settings_changed). */
  expectedEpoch?: number | null;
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

/** The most names the server checks in one preflight (names.too_many beyond). */
export const PREFLIGHT_BATCH = 99;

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
  /** Checks the names in batches the server accepts, and answers as if in one. */
  preflight: async (names: string[], signal?: AbortSignal): Promise<Preflight> => {
    const batches: string[][] = [];
    for (let start = 0; start < names.length; start += PREFLIGHT_BATCH) batches.push(names.slice(start, start + PREFLIGHT_BATCH));
    if (batches.length === 0) batches.push([]);
    const answers = await Promise.all(
      batches.map((batch) => request<Preflight>("POST", "/api/admin/tls/preflight", { names: batch }, signal)),
    );
    return {
      results: answers.flatMap((answer) => answer.results),
      hostnameAddresses: answers.find((answer) => answer.hostnameAddresses.length > 0)?.hostnameAddresses ?? [],
    };
  },
  upload: (upload: CertificateUpload, signal?: AbortSignal) => request<TlsState>("PUT", "/api/admin/tls/upload", upload, signal),
  stageKey: (signal?: AbortSignal) => request<TlsState>("POST", "/api/admin/tls/key/next", {}, signal),
  /** Both name the staged key shown, so they never act on another one (tls.key_changed). */
  switchKey: (tlsa: string | null, signal?: AbortSignal) => request<TlsState>("POST", "/api/admin/tls/key/switch", { tlsa }, signal),
  discardKey: (tlsa: string | null, signal?: AbortSignal) => request<TlsState>("DELETE", "/api/admin/tls/key/next", { tlsa }, signal),
};
