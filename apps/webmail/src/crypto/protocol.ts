/**
 * The typed RPC between the page and the crypto Worker (docs/crypto.md 7.1).
 * Operations, never key material: the page hands the Worker protected
 * secret keys and public data; unlocked keys never leave the Worker.
 */
import type { PgpKeyInfo, SignatureResult } from "./openpgp/index.ts";
import type { ChainResult, PkiFetchRequest, PkiFetchResult } from "./smime/chain.ts";
import type { CmsSignature } from "./smime/cms.ts";
import type { CertificateInfo } from "./smime/x509.ts";

export type KeyKind = "openpgp" | "smime";

export type { CertificateInfo, ChainResult, CmsSignature, PgpKeyInfo, PkiFetchRequest, PkiFetchResult, SignatureResult };

/** A passphrase-protected secret key as stored in IndexedDB and in the escrow. */
export interface ProtectedSecret {
  fingerprint: string;
  kind: KeyKind;
  /** OpenPGP: binary transferable secret key (AEAD/Argon2). S/MIME: PKCS #12 DER. */
  data: Uint8Array;
  /** OpenPGP: the server's current public key, merged on unlock (new expiry, revocation). */
  publicKey?: string;
}

export interface Argon2Params {
  passes: number;
  parallelism: number;
  memoryExponent: number;
}

export interface UnlockStatus {
  unlocked: string[];
  /** When the idle timer locks again (ms since epoch), null without a timer. */
  locksAt: number | null;
}

export interface CryptoOps {
  status: { args: Record<string, never>; result: UnlockStatus };
  unlock: { args: { secrets: ProtectedSecret[]; passphrase: string; minutes: number }; result: { unlocked: string[]; failed: string[]; status: UnlockStatus } };
  lock: { args: Record<string, never>; result: UnlockStatus };
  setUnlockMinutes: { args: { minutes: number }; result: UnlockStatus };

  generateOpenpgp: {
    args: { name: string; emails: string[]; expiresIn: number; passphrase: string; argon2?: Argon2Params };
    result: { secret: Uint8Array; publicKey: string; revocationCertificate: string; info: PgpKeyInfo };
  };
  inspectOpenpgp: { args: { data: Uint8Array | string }; result: { keys: { info: PgpKeyInfo; publicKey: string }[] } };
  /** A secret key from a file: opened with `passphrase` (when protected), stored under `newPassphrase`. */
  importOpenpgpSecret: {
    args: { data: Uint8Array | string; passphrase: string | null; newPassphrase: string; argon2?: Argon2Params };
    result: { secret: Uint8Array; publicKey: string; info: PgpKeyInfo };
  };
  exportOpenpgpSecret: { args: { secret: ProtectedSecret; passphrase: string; filePassphrase: string }; result: { armored: string } };
  extendOpenpgp: { args: { fingerprint: string; expiresIn: number }; result: { publicKey: string; info: PgpKeyInfo } };
  revokeOpenpgp: { args: { fingerprint: string; reason: "compromised" | "superseded" | "retired" }; result: { publicKey: string; info: PgpKeyInfo } };
  applyRevocation: { args: { publicKey: string; revocationCertificate: string }; result: { publicKey: string } };
  autocryptKeydata: { args: { publicKey: string; address: string }; result: { keydata: Uint8Array | null } };
  signOpenpgp: { args: { data: Uint8Array; fingerprint: string }; result: { armored: string; micalg: string } };
  encryptOpenpgp: { args: { data: Uint8Array; recipients: string[]; signWith: string | null }; result: { armored: string } };
  /** Throws `locked` (with `keyIds`) when no unlocked key opens the message. */
  decryptOpenpgp: { args: { data: Uint8Array | string; verificationKeys: string[] }; result: { data: Uint8Array; signatures: SignatureResult[] } };
  messageKeyIds: { args: { data: Uint8Array | string }; result: { keyIds: string[] } };
  verifyOpenpgp: { args: { data: Uint8Array; signature: string | Uint8Array; keys: string[] }; result: { signatures: SignatureResult[] } };
  verifyCleartext: { args: { text: string; keys: string[] }; result: { text: string; signatures: SignatureResult[]; signerIds: string[] } };

  importPkcs12: {
    args: { data: Uint8Array; passphrase: string; newPassphrase: string; iterations?: number };
    result: { pkcs12: Uint8Array; certificate: Uint8Array; chain: Uint8Array[]; info: CertificateInfo };
  };
  exportPkcs12: { args: { secret: ProtectedSecret; passphrase: string; filePassphrase: string; iterations?: number }; result: { pkcs12: Uint8Array } };
  inspectCertificate: { args: { der: Uint8Array }; result: { info: CertificateInfo } };
  signSmime: { args: { data: Uint8Array; fingerprint: string }; result: { p7s: Uint8Array } };
  encryptSmime: { args: { data: Uint8Array; recipients: Uint8Array[] }; result: { der: Uint8Array } };
  /** Which of the given certificates the EnvelopedData is addressed to. */
  smimeRecipients: { args: { der: Uint8Array; certificates: { fingerprint: string; der: Uint8Array }[] }; result: { fingerprints: string[] } };
  /** Throws `locked` when no unlocked identity is a recipient. */
  decryptSmime: { args: { der: Uint8Array }; result: { data: Uint8Array } };
  /** Signature and chain; the Worker fetches issuers, OCSP and CRLs through the page. */
  verifySmime: {
    args: { der: Uint8Array; content: Uint8Array | null; anchors: Uint8Array[]; intermediates: Uint8Array[] };
    result: { signature: CmsSignature; chain: ChainResult | null; signer: CertificateInfo | null };
  };
}

export type OpName = keyof CryptoOps;

/** What the Worker may ask the page for. */
export interface HostOps {
  pkiFetch: { args: PkiFetchRequest[]; result: PkiFetchResult[] };
}

export interface CryptoErrorShape {
  code: string;
  message: string;
  keyIds?: string[];
}

export class CryptoError extends Error {
  readonly code: string;
  readonly keyIds: string[];
  constructor(shape: CryptoErrorShape) {
    super(shape.message);
    this.name = "CryptoError";
    this.code = shape.code;
    this.keyIds = shape.keyIds ?? [];
  }
}

export type WorkerRequest = { kind: "call"; id: number; op: OpName; args: unknown } | { kind: "hostResult"; id: number; ok: boolean; result?: unknown; error?: string };

export type WorkerMessage =
  | { kind: "result"; id: number; ok: true; result: unknown }
  | { kind: "result"; id: number; ok: false; error: CryptoErrorShape }
  | { kind: "host"; id: number; method: keyof HostOps; args: unknown }
  | { kind: "status"; status: UnlockStatus };
