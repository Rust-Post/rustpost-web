/**
 * OpenPGP with OpenPGP.js (docs/crypto.md 2.1, 4.4, 4.5). Runs in the crypto
 * Worker. Keys are v4 Ed25519 + Cv25519; secret keys at rest use S2K usage
 * 253 (AEAD) with Argon2id; exports for other programs use the iterated S2K.
 */
import * as openpgp from "openpgp/lightweight";
import { fromUtf8, toHex } from "../mime/bytes.ts";

export type PgpKey = openpgp.Key;
export type PgpPrivateKey = openpgp.PrivateKey;

const { enums } = openpgp;

export interface Argon2Params {
  passes: number;
  parallelism: number;
  memoryExponent: number;
}

/** t=3, p=4, m=64 MiB (section 2.1). */
export const ARGON2_PARAMS: Argon2Params = { passes: 3, parallelism: 4, memoryExponent: 16 };

export function protectConfig(argon2: Argon2Params = ARGON2_PARAMS): openpgp.PartialConfig {
  return { aeadProtect: true, s2kType: enums.s2k.argon2, s2kArgon2Params: argon2 };
}

/** Iterated and salted S2K, 65011712 iterations, AES-256: what GnuPG and Thunderbird import. */
export const EXPORT_CONFIG: openpgp.PartialConfig = {
  aeadProtect: false,
  s2kType: enums.s2k.iterated,
  s2kIterationCountByte: 255,
  preferredSymmetricAlgorithm: enums.symmetric.aes256,
};

export const MAX_DECOMPRESSED = 64 * 1024 * 1024;

const READ_CONFIG: openpgp.PartialConfig = {
  allowUnauthenticatedMessages: false,
  maxDecompressedMessageSize: MAX_DECOMPRESSED,
};

const WRITE_CONFIG: openpgp.PartialConfig = {
  preferredCompressionAlgorithm: enums.compression.uncompressed,
};

export interface PgpKeyInfo {
  /** Uppercase hex. */
  fingerprint: string;
  keyId: string;
  /** Key ids (uppercase hex) of the primary key and every subkey. */
  keyIds: string[];
  version: number;
  userIds: string[];
  /** Lowercase addresses of user IDs whose self-signature verifies. */
  emails: string[];
  algorithm: string;
  createdAt: string;
  expiresAt: string | null;
  revoked: boolean;
  canEncrypt: boolean;
  canSign: boolean;
  isPrivate: boolean;
  /** For secret keys: every secret packet is passphrase-protected. */
  isProtected: boolean;
}

function upper(hex: string): string {
  return hex.toUpperCase();
}

export function emailOf(userId: string): string | null {
  const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(userId);
  if (angle) return angle[1]!.toLowerCase();
  const bare = /^\s*([^\s<>@]+@[^\s<>@]+)\s*$/.exec(userId);
  return bare ? bare[1]!.toLowerCase() : null;
}

function algorithmName(key: openpgp.Key): string {
  const describe = (info: openpgp.AlgorithmInfo) => {
    if (info.algorithm === "eddsaLegacy" || info.algorithm === "ed25519") return "ed25519";
    if (info.algorithm === "ecdh" && info.curve === "curve25519Legacy") return "cv25519";
    if (info.algorithm === "x25519") return "x25519";
    if (info.algorithm.startsWith("rsa")) return `rsa${info.bits ?? ""}`;
    return info.curve ? `${info.algorithm}-${info.curve}` : info.algorithm;
  };
  const primary = describe(key.getAlgorithmInfo());
  const subkeys = [...new Set(key.subkeys.map((subkey) => describe(subkey.getAlgorithmInfo())))].filter((name) => name !== primary);
  return [primary, ...subkeys].join("+");
}

async function capable(key: openpgp.Key, kind: "encrypt" | "sign", date: Date): Promise<boolean> {
  try {
    if (kind === "encrypt") await key.getEncryptionKey(undefined, date);
    else await key.getSigningKey(undefined, date);
    return true;
  } catch {
    return false;
  }
}

export async function inspectKey(key: openpgp.Key, now = new Date()): Promise<PgpKeyInfo> {
  const userIds: string[] = [];
  const emails: string[] = [];
  for (const user of key.users) {
    if (!user.userID) continue;
    userIds.push(user.userID.userID);
    try {
      await user.verify(now);
      const email = user.userID.email ? user.userID.email.toLowerCase() : emailOf(user.userID.userID);
      if (email && !emails.includes(email)) emails.push(email);
    } catch {
      // A user ID whose self-signature does not verify (or is revoked) binds nothing.
    }
  }
  let expiresAt: string | null = null;
  try {
    const expiry = await key.getExpirationTime();
    if (expiry instanceof Date) expiresAt = expiry.toISOString();
  } catch {
    expiresAt = null;
  }
  const revoked = await key.isRevoked(undefined, undefined, now).catch(() => false);
  const isPrivate = key.isPrivate();
  const secretPackets = isPrivate ? [key.keyPacket, ...key.subkeys.map((subkey) => subkey.keyPacket)].filter((packet) => "isDummy" in packet && !(packet as openpgp.SecretKeyPacket).isDummy()) : [];
  const isProtected = isPrivate && secretPackets.every((packet) => !(packet as openpgp.SecretKeyPacket).isDecrypted());
  return {
    fingerprint: upper(key.getFingerprint()),
    keyId: upper(key.getKeyID().toHex()),
    keyIds: key.getKeyIDs().map((id) => upper(id.toHex())),
    version: key.keyPacket.version,
    userIds,
    emails,
    algorithm: algorithmName(key),
    createdAt: key.getCreationTime().toISOString(),
    expiresAt,
    revoked,
    canEncrypt: await capable(key, "encrypt", now),
    canSign: await capable(key, "sign", now),
    isPrivate,
    isProtected,
  };
}

function isArmored(data: Uint8Array | string): data is string {
  if (typeof data === "string") return true;
  const head = fromUtf8(data.subarray(0, 64));
  return /-----BEGIN PGP/.test(head) || /^\s*-----BEGIN/.test(head);
}

function asText(data: Uint8Array | string): string {
  return typeof data === "string" ? data : fromUtf8(data);
}

/** Every key in armored or binary input (v6 keys are parsed too). */
export async function readKeys(data: Uint8Array | string): Promise<openpgp.Key[]> {
  const config: openpgp.PartialConfig = { v6Keys: true };
  if (isArmored(data)) return openpgp.readKeys({ armoredKeys: asText(data), config });
  return openpgp.readKeys({ binaryKeys: data, config });
}

export async function readKey(data: Uint8Array | string): Promise<openpgp.Key> {
  const [key] = await readKeys(data);
  if (!key) throw new Error("no key");
  return key;
}

export async function readPrivateKey(data: Uint8Array | string): Promise<openpgp.PrivateKey> {
  const key = await readKey(data);
  if (!key.isPrivate()) throw new PgpError("notSecret");
  return key as openpgp.PrivateKey;
}

export class PgpError extends Error {
  readonly code: string;
  constructor(code: string, message = code) {
    super(message);
    this.name = "PgpError";
    this.code = code;
  }
}

export interface GenerateOptions {
  name: string;
  emails: string[];
  /** Seconds; 0 never expires. */
  expiresIn: number;
  passphrase: string;
  argon2?: Argon2Params;
  date?: Date;
}

export interface GeneratedKey {
  /** The protected transferable secret key, binary (for IndexedDB and escrow). */
  secret: Uint8Array;
  publicArmored: string;
  revocationCertificate: string;
  info: PgpKeyInfo;
}

/** v4, Ed25519 primary for certification and signing, Cv25519 subkey for encryption (section 2.1). */
export async function generateKey(options: GenerateOptions): Promise<GeneratedKey> {
  const { privateKey, revocationCertificate } = await openpgp.generateKey({
    type: "ecc",
    curve: "curve25519Legacy",
    userIDs: options.emails.map((email) => ({ name: options.name || undefined, email })),
    keyExpirationTime: options.expiresIn,
    date: options.date,
    format: "object",
    config: { v6Keys: false },
  });
  const secret = await protect(privateKey, options.passphrase, options.argon2);
  return { secret, publicArmored: privateKey.toPublic().armor(), revocationCertificate, info: await inspectKey(privateKey.toPublic()) };
}

/** Protects a decrypted key for storage (AEAD + Argon2id). */
export async function protect(key: openpgp.PrivateKey, passphrase: string, argon2?: Argon2Params): Promise<Uint8Array> {
  const protectedKey = await openpgp.encryptKey({ privateKey: key, passphrase, config: protectConfig(argon2) });
  return protectedKey.write();
}

/** Opens a protected secret key. Throws `PgpError("wrongPassphrase")`. */
export async function unlock(secret: Uint8Array | string, passphrase: string): Promise<openpgp.PrivateKey> {
  const key = await readPrivateKey(secret);
  if (key.isDecrypted()) return key;
  try {
    return await openpgp.decryptKey({ privateKey: key, passphrase });
  } catch (error) {
    throw new PgpError("wrongPassphrase", error instanceof Error ? error.message : String(error));
  }
}

/** The secret key re-protected with the iterated S2K for other programs, armored. */
export async function exportSecret(key: openpgp.PrivateKey, passphrase: string): Promise<string> {
  const exported = await openpgp.encryptKey({ privateKey: key, passphrase, config: EXPORT_CONFIG });
  return exported.armor();
}

export interface SignatureResult {
  /** Uppercase hex key id the signature names. */
  keyId: string;
  /** Issuer fingerprint subpacket, when present. */
  issuerFingerprint: string | null;
  /** Primary fingerprint of the verification key that matched, if any. */
  signerFingerprint: string | null;
  status: "valid" | "invalid" | "unknownKey" | "revoked" | "expired";
  created: string | null;
  /** RFC 9580 text name of the hash. */
  hash: string | null;
  error?: string;
}

type VerificationResult = Awaited<ReturnType<typeof openpgp.verify>>["signatures"][number];

async function signatureResults(results: VerificationResult[], keys: openpgp.Key[]): Promise<SignatureResult[]> {
  return Promise.all(
    results.map(async (result) => {
      const keyId = upper(result.keyID.toHex());
      let packet: openpgp.SignaturePacket | undefined;
      try {
        packet = (await result.signature).packets[0];
      } catch {
        packet = undefined;
      }
      const issuerFingerprint = packet?.issuerFingerprint ? upper(toHex(packet.issuerFingerprint)) : null;
      const signer = keys.find((key) => key.getKeys(result.keyID).length > 0);
      const base = {
        keyId,
        issuerFingerprint,
        signerFingerprint: signer ? upper(signer.getFingerprint()) : null,
        created: packet?.created ? packet.created.toISOString() : null,
        hash: packet?.hashAlgorithm != null ? (enums.read(enums.hash, packet.hashAlgorithm) as string) : null,
      };
      if (!signer) return { ...base, status: "unknownKey" as const };
      try {
        await result.verified;
        return { ...base, status: "valid" as const };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const status = /revoked/i.test(message) ? "revoked" : /expired/i.test(message) ? "expired" : "invalid";
        return { ...base, status, error: message } as SignatureResult;
      }
    }),
  );
}

/** A detached binary-mode (0x00) signature over `data` and the `micalg` it needs. */
export async function signDetached(data: Uint8Array, key: openpgp.PrivateKey, date?: Date): Promise<{ armored: string; micalg: string }> {
  const message = await openpgp.createMessage({ binary: data });
  const signature = await openpgp.sign({ message, signingKeys: key, detached: true, format: "object", date });
  const packet = signature.packets[0] as openpgp.SignaturePacket | undefined;
  const hash = packet?.hashAlgorithm != null ? (enums.read(enums.hash, packet.hashAlgorithm) as string) : "sha512";
  return { armored: signature.armor(), micalg: `pgp-${hash.toLowerCase()}` };
}

export async function verifyDetached(data: Uint8Array, signature: string | Uint8Array, keys: openpgp.Key[], date?: Date): Promise<SignatureResult[]> {
  const message = await openpgp.createMessage({ binary: data });
  const parsed = typeof signature === "string" || isArmored(signature)
    ? await openpgp.readSignature({ armoredSignature: asText(signature) })
    : await openpgp.readSignature({ binarySignature: signature });
  const result = await openpgp.verify({ message, signature: parsed, verificationKeys: keys, format: "binary", date, config: READ_CONFIG });
  return signatureResults(result.signatures, keys);
}

/** One OpenPGP message, encrypted to every key and signed inside when a signing key is given. */
export async function encrypt(data: Uint8Array, recipients: openpgp.Key[], signingKey?: openpgp.PrivateKey, date?: Date): Promise<string> {
  const message = await openpgp.createMessage({ binary: data, format: "binary" });
  return openpgp.encrypt({
    message,
    encryptionKeys: recipients as openpgp.PublicKey[],
    signingKeys: signingKey,
    format: "armored",
    date,
    config: WRITE_CONFIG,
  });
}

export async function readMessage(data: Uint8Array | string): Promise<openpgp.Message<Uint8Array | string>> {
  if (isArmored(data)) return openpgp.readMessage({ armoredMessage: asText(data), config: READ_CONFIG });
  return openpgp.readMessage({ binaryMessage: data, config: READ_CONFIG });
}

/** Key ids (uppercase hex) the message is encrypted to. */
export async function encryptionKeyIds(data: Uint8Array | string): Promise<string[]> {
  const message = await readMessage(data);
  return message.getEncryptionKeyIDs().map((id) => upper(id.toHex()));
}

export interface DecryptResult {
  data: Uint8Array;
  signatures: SignatureResult[];
}

/** Decrypts with the unlocked keys; signatures inside are checked against `verificationKeys`. */
export async function decrypt(data: Uint8Array | string, decryptionKeys: openpgp.PrivateKey[], verificationKeys: openpgp.Key[]): Promise<DecryptResult> {
  const message = await readMessage(data);
  const result = await openpgp.decrypt({
    message,
    decryptionKeys,
    verificationKeys: verificationKeys as openpgp.PublicKey[],
    format: "binary",
    config: READ_CONFIG,
  });
  return { data: result.data as Uint8Array, signatures: await signatureResults(result.signatures, verificationKeys) };
}

/** Inline PGP: `-----BEGIN PGP SIGNED MESSAGE-----` text. */
export async function verifyCleartext(text: string, keys: openpgp.Key[]): Promise<{ text: string; signatures: SignatureResult[] }> {
  const message = await openpgp.readCleartextMessage({ cleartextMessage: text });
  const result = await openpgp.verify({ message, verificationKeys: keys as openpgp.PublicKey[], config: READ_CONFIG });
  return { text: result.data, signatures: await signatureResults(result.signatures, keys) };
}

export async function cleartextSignerIds(text: string): Promise<string[]> {
  const message = await openpgp.readCleartextMessage({ cleartextMessage: text });
  return message.getSigningKeyIDs().map((id) => upper(id.toHex()));
}

/**
 * New self-signatures with a later expiry, merged into the existing key so
 * the old signatures stay (messages signed earlier still verify). The key
 * material and fingerprint are unchanged.
 */
export async function extendExpiry(key: openpgp.PrivateKey, expiresIn: number, date = new Date()): Promise<openpgp.PrivateKey> {
  const userIDs = key.users.filter((user) => user.userID).map((user) => ({ name: user.userID!.name || undefined, email: user.userID!.email || undefined, comment: user.userID!.comment || undefined }));
  const { privateKey } = await openpgp.reformatKey({ privateKey: key, userIDs, keyExpirationTime: expiresIn, date, format: "object" });
  return key.update(privateKey, date);
}

export const REVOCATION_REASONS = {
  compromised: enums.reasonForRevocation.keyCompromised,
  superseded: enums.reasonForRevocation.keySuperseded,
  retired: enums.reasonForRevocation.keyRetired,
} as const;

export async function revoke(key: openpgp.PrivateKey, reason: keyof typeof REVOCATION_REASONS, date?: Date): Promise<openpgp.PrivateKey> {
  const { privateKey } = await openpgp.revokeKey({ key, reasonForRevocation: { flag: REVOCATION_REASONS[reason] }, date, format: "object" });
  return privateKey;
}

/** Applies a revocation certificate (from the backup) to a public key. */
export async function applyRevocation(key: openpgp.Key, revocationCertificate: string): Promise<openpgp.PublicKey> {
  const { publicKey } = await openpgp.revokeKey({ key: key.toPublic(), revocationCertificate, format: "object" });
  return publicKey;
}

/**
 * The minimal key of Autocrypt Level 1 §2.1.1: primary key, the user ID for
 * `address` with its self-signature, the encryption subkey with its binding.
 */
export async function autocryptKeydata(key: openpgp.Key, address: string): Promise<Uint8Array | null> {
  const publicKey = key.toPublic();
  const wanted = address.toLowerCase();
  const user = publicKey.users.find((candidate) => candidate.userID && (candidate.userID.email?.toLowerCase() === wanted || emailOf(candidate.userID.userID) === wanted));
  if (!user?.userID) return null;
  const selfCertification = [...user.selfCertifications].sort((a, b) => (b.created?.getTime() ?? 0) - (a.created?.getTime() ?? 0))[0];
  let subkey: openpgp.Subkey | openpgp.Key;
  try {
    subkey = await publicKey.getEncryptionKey();
  } catch {
    return null;
  }
  if (!selfCertification || !("bindingSignatures" in subkey)) return null;
  const binding = [...subkey.bindingSignatures].sort((a, b) => (b.created?.getTime() ?? 0) - (a.created?.getTime() ?? 0))[0];
  if (!binding) return null;
  const list = new openpgp.PacketList<openpgp.AnyPacket>();
  list.push(publicKey.keyPacket, user.userID, selfCertification, subkey.keyPacket, binding);
  return list.write();
}

export function armorPublic(key: openpgp.Key): string {
  return key.toPublic().armor();
}

export function writeBinary(key: openpgp.Key): Uint8Array {
  return key.write();
}
