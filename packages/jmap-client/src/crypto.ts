/**
 * The OpenPGP and S/MIME part of the RustPost webmail API: own keys, peer
 * keys, recipient lookups, settings, the PKI relay and the administrator's
 * S/MIME roots, plus `Email/import` of a message the webmail built. See
 * section 5 of `docs/crypto.md` in the server repository.
 */
import type { GetArgs, GetResponse, Id, SetArgs, SetError, SetResponse, UTCDate } from "./types.ts";

/** Needed in `using` for every crypto method and for the `security` property of `Email/get`. */
export const CRYPTO_CAPABILITY = "https://rustpost.org/ns/jmap/crypto";

/** `accountCapabilities["https://rustpost.org/ns/jmap/crypto"]` of the user's own account. */
export interface CryptoAccountCapability {
  openpgp: boolean;
  smime: boolean;
  mayEscrow: boolean;
  mayLookupExternal: boolean;
  mayUseKeyserver: boolean;
  /** The account's domains with WKD on. */
  wkdDomains: string[];
  maxKeys: number;
  maxKeySize: number;
  maxPeerKeys: number;
  maxLookupAddresses: number;
}

export type KeyType = "openpgp" | "smime";
export type KeyStatus = "active" | "expired" | "revoked";

/** What `Email/get` `security` says about a message (section 5.2). */
export type EmailSecurity =
  | "pgp-encrypted"
  | "pgp-signed"
  | "pgp-inline-encrypted"
  | "pgp-inline-signed"
  | "smime-encrypted"
  | "smime-signed"
  | "smime-signed-opaque";

/** An own key (section 5.3). */
export interface CryptoKey {
  id: Id;
  type: KeyType;
  /** Uppercase hex. */
  fingerprint: string;
  /** OpenPGP: armored transferable public key. S/MIME: base64 DER certificate. */
  publicKey: string;
  /** S/MIME intermediates, base64 DER; empty for OpenPGP. */
  chain: string[];
  /** The escrow, base64. Only returned when named in `properties`. */
  secretKey?: string | null;
  hasSecretKeyOnServer: boolean;
  /** The account's addresses the key binds, lowercase. */
  addresses: string[];
  userIds: string[];
  algorithm: string;
  /** OpenPGP 4 or 6, S/MIME 3. */
  version: number;
  createdAt: UTCDate | null;
  expiresAt: UTCDate | null;
  revokedAt: UTCDate | null;
  status: KeyStatus;
  canEncrypt: boolean;
  canSign: boolean;
  isDefault: boolean;
  publish: boolean;
  label: string;
}

export type CryptoKeyProperty = keyof CryptoKey;

export interface AutocryptState {
  lastSeen: UTCDate;
  autocryptTimestamp: UTCDate;
  preferEncrypt: "mutual" | "nopreference";
}

export type PeerKeySource = "import" | "autocrypt" | "smime" | "lookup";

/** A correspondent's public key the account keeps (section 5.4). */
export interface PeerKey {
  id: Id;
  type: KeyType;
  /** Lowercase. */
  email: string;
  fingerprint: string;
  publicKey: string;
  chain: string[];
  source: PeerKeySource;
  verified: boolean;
  userIds: string[];
  algorithm: string;
  version: number;
  createdAt: UTCDate | null;
  expiresAt: UTCDate | null;
  revokedAt: UTCDate | null;
  status: KeyStatus;
  canEncrypt: boolean;
  canSign: boolean;
  autocrypt: AutocryptState | null;
  firstSeenAt: UTCDate;
  lastSeenAt: UTCDate;
}

export interface PeerKeyQueryArgs {
  accountId: Id;
  filter?: { email?: string; text?: string };
  sort?: { property: "email" | "lastSeenAt"; isAscending?: boolean }[];
  position?: number;
  limit?: number;
}

export type KeySource = "local" | "peer" | "contact" | "directory" | "wkd" | "vks";

/** One key a lookup found for an address (section 5.7). The server's status is advice. */
export interface KeyCandidate {
  type: KeyType;
  source: KeySource;
  peerKeyId: Id | null;
  verified: boolean;
  fingerprint: string;
  publicKey: string;
  chain: string[];
  status: KeyStatus;
  expiresAt: UTCDate | null;
  canEncrypt: boolean;
  fetchedAt: UTCDate | null;
}

export type RemoteLookupStatus = "found" | "notFound" | "error" | "rateLimited" | "tooLarge" | "cached" | "skipped" | "disabled";

export interface KeyLookup {
  /** Set for lookups by address. */
  address?: string;
  /** Set for lookups by fingerprint. */
  fingerprint?: string;
  wkd: RemoteLookupStatus;
  vks: RemoteLookupStatus;
  contacts: "used" | "unavailable";
  autocrypt: AutocryptState | null;
  candidates: KeyCandidate[];
}

export interface KeyLookupGetArgs {
  accountId: Id;
  /** 0 to 50 addresses. */
  addresses?: string[];
  /** 0 to 10 uppercase hex fingerprints, for a signature by an unknown key. */
  fingerprints?: string[];
  types?: KeyType[];
  /** False answers from local sources and the cache only (default true). */
  remote?: boolean;
}

export interface KeyLookupGetResponse {
  accountId: Id;
  list: KeyLookup[];
}

export interface CryptoSettings {
  id: "singleton";
  defaultType: KeyType;
  signByDefault: boolean;
  encryptByDefault: boolean;
  autocryptSend: boolean;
  autocryptCollect: boolean;
  lookupWkd: boolean;
  lookupKeyserver: boolean;
  /** 5, 15, 60 or 0 (until the session ends). */
  unlockMinutes: 0 | 5 | 15 | 60;
  smimeHideSubject: boolean;
}

export type PkiRequestKind = "ocsp" | "crl" | "caIssuers";

export interface PkiRequest {
  id: string;
  kind: PkiRequestKind;
  url: string;
  /** Base64 DER, OCSP only. */
  body?: string;
}

export interface PkiResult {
  id: string;
  status: "ok" | "error" | "tooLarge" | "forbidden" | "rateLimited";
  contentType: string | null;
  /** Base64. */
  data: string | null;
}

export interface CryptoPkiFetchArgs {
  accountId: Id;
  requests: PkiRequest[];
}

export interface CryptoPkiFetchResponse {
  accountId: Id;
  list: PkiResult[];
}

export interface CryptoTrustGetResponse {
  accountId: Id;
  state: string;
  list: { fingerprint: string; der: string }[];
}

/** One message of `Email/import` (RFC 8621 §4.8). */
export interface EmailImport {
  /** An upload of this account. */
  blobId: Id;
  mailboxIds: Record<Id, true>;
  keywords: Record<string, true>;
  receivedAt?: UTCDate;
}

export interface EmailImportArgs {
  accountId: Id;
  ifInState?: string | null;
  emails: Record<Id, EmailImport>;
}

export interface EmailImportResponse {
  accountId: Id;
  oldState: string | null;
  newState: string;
  created: Record<Id, { id: Id; blobId: Id; threadId: Id; size: number }> | null;
  notCreated: Record<Id, SetError> | null;
}

export interface CryptoKeySetArgs extends SetArgs {
  create?: Record<Id, Partial<Pick<CryptoKey, "type" | "publicKey" | "chain" | "secretKey" | "isDefault" | "publish" | "label">>>;
}

export interface PeerKeySetArgs extends SetArgs {
  create?: Record<Id, Partial<Pick<PeerKey, "type" | "email" | "publicKey" | "chain" | "source" | "verified">>>;
}

/** The crypto entries of `MethodMap`. */
export interface CryptoMethodMap {
  "Email/import": { args: EmailImportArgs; response: EmailImportResponse };
  "CryptoKey/get": { args: GetArgs<CryptoKeyProperty>; response: GetResponse<CryptoKey> };
  "CryptoKey/set": { args: CryptoKeySetArgs; response: SetResponse<CryptoKey> };
  "PeerKey/get": { args: GetArgs<keyof PeerKey>; response: GetResponse<PeerKey> };
  "PeerKey/query": { args: PeerKeyQueryArgs; response: { accountId: Id; queryState: string; canCalculateChanges: boolean; position: number; ids: Id[]; total?: number } };
  "PeerKey/set": { args: PeerKeySetArgs; response: SetResponse<PeerKey> };
  "KeyLookup/get": { args: KeyLookupGetArgs; response: KeyLookupGetResponse };
  "CryptoSettings/get": { args: GetArgs<keyof CryptoSettings>; response: GetResponse<CryptoSettings> };
  "CryptoSettings/set": { args: SetArgs; response: SetResponse<CryptoSettings> };
  "CryptoPki/fetch": { args: CryptoPkiFetchArgs; response: CryptoPkiFetchResponse };
  "CryptoTrust/get": { args: { accountId: Id }; response: CryptoTrustGetResponse };
}
