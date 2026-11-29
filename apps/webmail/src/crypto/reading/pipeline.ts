/**
 * Reading protected messages (docs/crypto.md 4.5, 7.3): the raw message is
 * split here, every layer is opened or checked by the Worker, and the result
 * is an `Email` for the existing reading path plus a report for the banner.
 */
import type { Email, KeyCandidate } from "@rustpost/jmap-client";
import type { CryptoClient } from "../client.ts";
import { fromUtf8 } from "../mime/bytes.ts";
import { parseContent, toEmail, type LocalPart } from "../mime/parse.ts";
import { bodyText, decodeBody, firstTextLeaf, headerValue, headerValues, parseEntity, type Entity } from "../mime/split.ts";
import { CryptoError, type CertificateInfo, type ChainResult, type SignatureResult } from "../protocol.ts";

export const MAX_RAW_BYTES = 64 * 1024 * 1024;

export interface SignerCandidate extends Pick<KeyCandidate, "type" | "source" | "verified" | "fingerprint" | "publicKey" | "chain" | "peerKeyId"> {}

export interface OwnPgpKey {
  fingerprint: string;
  keyIds: string[];
  userIds: string[];
}

export interface ReadDeps {
  crypto: CryptoClient;
  ownOpenpgp(): Promise<OwnPgpKey[]>;
  ownSmime(): { fingerprint: string; der: Uint8Array; subject: string }[];
  isUnlocked(fingerprint: string): boolean;
  signerKeys(address: string, type: "openpgp" | "smime"): Promise<SignerCandidate[]>;
  keysByFingerprint(fingerprints: string[]): Promise<SignerCandidate[]>;
  anchors(): Promise<Uint8Array[]>;
  /** Certificates the user trusted for an address (verified S/MIME peer keys). */
  trustedCertificates(address: string): Uint8Array[];
  /** Intermediates from the user's peer keys. */
  intermediates(): Uint8Array[];
  inspectPgp(publicKey: string): Promise<{ emails: string[]; userIds: string[] }>;
}

export type SignatureStatus = "valid" | "invalid" | "unknownKey" | "revoked" | "expired" | "untrusted" | "badCertificate";

export interface SignatureReport {
  type: "openpgp" | "smime";
  status: SignatureStatus;
  /** The address the signing key or certificate binds that matched, or its first one. */
  signerAddress: string | null;
  signerName: string | null;
  fingerprint: string | null;
  keyId: string | null;
  created: string | null;
  hash: string | null;
  /** The user verified the key, it is a local user's key, or the S/MIME chain is trusted. */
  verified: boolean;
  source: string | null;
  peerKeyId: string | null;
  matchesFrom: boolean;
  publicKey: string | null;
  userIds: string[];
  certificate: CertificateInfo | null;
  chain: ChainResult | null;
  /** DER of the signer's certificate, for "Trust this certificate". */
  certificateDer: Uint8Array | null;
  error?: string;
}

export interface ReadReport {
  outcome: "ok" | "locked" | "noKey" | "failed" | "tooLarge" | "plain";
  type: "openpgp" | "smime" | null;
  encrypted: boolean;
  signature: SignatureReport | null;
  /** The message claims more protection than it has, or its structure was changed. */
  tampered: boolean;
  /** Text or parts outside the protected part (list footers, inline PGP with extra text). */
  partial: boolean;
  unprotectedText: string[];
  /** Header fields of the Cryptographic Payload, and the `HP-Outer` records. */
  innerHeaders: { key: string; value: string }[];
  hpOuter: string[];
  /** Own keys that can open the message (locked), or the key ids it names (noKey). */
  lockedKeys: string[];
  foreignKeyIds: string[];
  failure: string | null;
  email: Email | null;
  parts: LocalPart[];
}

function report(partial: Partial<ReadReport>): ReadReport {
  return {
    outcome: "ok",
    type: null,
    encrypted: false,
    signature: null,
    tampered: false,
    partial: false,
    unprotectedText: [],
    innerHeaders: [],
    hpOuter: [],
    lockedKeys: [],
    foreignKeyIds: [],
    failure: null,
    email: null,
    parts: [],
    ...partial,
  };
}

const isPgpEncrypted = (entity: Entity) => entity.type === "multipart/encrypted" && (entity.params.protocol ?? "").toLowerCase() === "application/pgp-encrypted" && entity.parts.length >= 2;
const isPgpSigned = (entity: Entity) => entity.type === "multipart/signed" && (entity.params.protocol ?? "").toLowerCase() === "application/pgp-signature" && entity.parts.length >= 2;
const isSmimeSigned = (entity: Entity) => entity.type === "multipart/signed" && /^application\/(x-)?pkcs7-signature$/i.test(entity.params.protocol ?? "") && entity.parts.length >= 2;
const smimeType = (entity: Entity) => (entity.params["smime-type"] ?? "").toLowerCase();
const isPkcs7Mime = (entity: Entity) => /^application\/(x-)?pkcs7-mime$/.test(entity.type);
const isSmimeEnveloped = (entity: Entity) =>
  isPkcs7Mime(entity) && (smimeType(entity) === "enveloped-data" || smimeType(entity) === "authenveloped-data" || (!smimeType(entity) && /smime\.p7m/i.test(entity.params.name ?? headerValue(entity.headers, "content-disposition") ?? "")));
const isSmimeOpaque = (entity: Entity) => isPkcs7Mime(entity) && smimeType(entity) === "signed-data";
const isProtected = (entity: Entity) => isPgpEncrypted(entity) || isPgpSigned(entity) || isSmimeSigned(entity) || isSmimeEnveloped(entity) || isSmimeOpaque(entity);

function emailOf(text: string): string | null {
  return /<([^<>]+)>/.exec(text)?.[1]?.toLowerCase() ?? (/^\S+@\S+$/.test(text.trim()) ? text.trim().toLowerCase() : null);
}

function nameOf(userId: string): string | null {
  const name = userId.replace(/<[^>]*>/, "").trim();
  return name || null;
}

export interface OpenOptions {
  /** The message's `From` address (outer). */
  from: string | null;
}

/** Opens and checks a raw message. Never throws for content problems; they end up in the report. */
export async function readProtected(raw: Uint8Array, outer: Email, deps: ReadDeps, options: OpenOptions): Promise<ReadReport> {
  if (raw.length > MAX_RAW_BYTES) return report({ outcome: "tooLarge" });
  const from = options.from?.toLowerCase() ?? null;
  let entity = parseEntity(raw);
  let partial = false;
  // A mailing-list wrapper: the protected message is the first child (section 4.5).
  if (entity.type === "multipart/mixed" && entity.parts.length > 1 && isProtected(entity.parts[0]!)) {
    partial = true;
    entity = entity.parts[0]!;
  }
  let type: ReadReport["type"] = null;
  let encrypted = false;
  let signature: SignatureReport | null = null;

  const pgpSignature = async (results: SignatureResult[], retry: (keys: string[]) => Promise<SignatureResult[]>, candidates: SignerCandidate[]): Promise<SignatureReport | null> => {
    let first = results[0];
    if (!first) return null;
    let pool = candidates;
    if (first.status === "unknownKey") {
      // A signature by a key not among the sender's: ask by fingerprint (section 4.5).
      const found = await deps.keysByFingerprint([first.issuerFingerprint ?? ""].filter(Boolean)).catch(() => []);
      if (found.length > 0) {
        pool = [...candidates, ...found];
        first = (await retry(pool.map((candidate) => candidate.publicKey)))[0] ?? first;
      }
    }
    const signer = pool.find((candidate) => candidate.fingerprint.toUpperCase() === first.signerFingerprint);
    const facts = signer ? await deps.inspectPgp(signer.publicKey).catch(() => ({ emails: [], userIds: [] })) : { emails: [], userIds: [] };
    const matchesFrom = Boolean(from && facts.emails.includes(from));
    const signerAddress = matchesFrom ? from : (facts.emails[0] ?? null);
    const userId = facts.userIds.find((id) => emailOf(id) === signerAddress) ?? facts.userIds[0] ?? null;
    return {
      type: "openpgp",
      status: first.status,
      signerAddress,
      signerName: userId ? nameOf(userId) : null,
      fingerprint: first.signerFingerprint ?? first.issuerFingerprint,
      keyId: first.keyId,
      created: first.created,
      hash: first.hash,
      verified: Boolean(signer && (signer.verified || signer.source === "local")),
      source: signer?.source ?? null,
      peerKeyId: signer?.peerKeyId ?? null,
      matchesFrom,
      publicKey: signer?.publicKey ?? null,
      userIds: facts.userIds,
      certificate: null,
      chain: null,
      certificateDer: null,
      error: first.error,
    };
  };

  const smimeSignature = async (der: Uint8Array, content: Uint8Array | null): Promise<{ report: SignatureReport; content: Uint8Array | null }> => {
    const anchors = [...(await deps.anchors()), ...(from ? deps.trustedCertificates(from) : [])];
    const result = await deps.crypto.call("verifySmime", { der, content, anchors, intermediates: deps.intermediates() });
    const certificate = result.signer;
    const matchesFrom = Boolean(from && certificate?.emails.includes(from));
    let status: SignatureStatus = result.signature.status === "valid" ? "valid" : result.signature.status === "noSigner" ? "unknownKey" : "invalid";
    if (status === "valid" && result.chain && !result.chain.trusted) {
      status = result.chain.problem === "revoked" ? "revoked" : result.chain.problem === "expired" ? "expired" : result.chain.problem === "notEmailCert" ? "badCertificate" : "untrusted";
    }
    return {
      content: result.signature.content,
      report: {
        type: "smime",
        status,
        signerAddress: matchesFrom ? from : (certificate?.emails[0] ?? null),
        signerName: certificate?.commonName ?? null,
        fingerprint: certificate?.fingerprint ?? null,
        keyId: null,
        created: result.signature.signingTime,
        hash: result.signature.digestAlgorithm,
        verified: status === "valid",
        source: null,
        peerKeyId: null,
        matchesFrom,
        publicKey: null,
        userIds: [],
        certificate,
        chain: result.chain,
        certificateDer: result.signature.signer,
        error: result.signature.error,
      },
    };
  };

  try {
    for (let depth = 0; depth < 6; depth++) {
      if (isPgpEncrypted(entity)) {
        type = "openpgp";
        const armored = bodyText(entity.parts[1]!);
        const keyIds = (await deps.crypto.call("messageKeyIds", { data: armored })).keyIds;
        const own = (await deps.ownOpenpgp()).filter((key) => key.keyIds.some((id) => keyIds.includes(id)));
        if (own.length === 0) return report({ outcome: "noKey", type, encrypted: true, foreignKeyIds: keyIds, partial });
        if (!own.some((key) => deps.isUnlocked(key.fingerprint))) return report({ outcome: "locked", type, encrypted: true, lockedKeys: own.map((key) => key.fingerprint), partial });
        const candidates = from ? await deps.signerKeys(from, "openpgp").catch(() => []) : [];
        const run = (keys: string[]) => deps.crypto.call("decryptOpenpgp", { data: armored, verificationKeys: keys });
        const decrypted = await run(candidates.map((candidate) => candidate.publicKey));
        signature = await pgpSignature(decrypted.signatures, async (keys) => (await run(keys)).signatures, candidates);
        encrypted = true;
        entity = parseEntity(decrypted.data);
        continue;
      }
      if (isSmimeEnveloped(entity)) {
        type = "smime";
        const der = decodeBody(entity);
        const own = deps.ownSmime();
        const recipients = (await deps.crypto.call("smimeRecipients", { der, certificates: own.map((key) => ({ fingerprint: key.fingerprint, der: key.der })) })).fingerprints;
        if (recipients.length === 0) return report({ outcome: "noKey", type, encrypted: true, partial });
        if (!recipients.some((fingerprint) => deps.isUnlocked(fingerprint))) return report({ outcome: "locked", type, encrypted: true, lockedKeys: recipients, partial });
        const decrypted = await deps.crypto.call("decryptSmime", { der });
        encrypted = true;
        entity = parseEntity(decrypted.data);
        continue;
      }
      if (isPgpSigned(entity)) {
        type = "openpgp";
        const candidates = from ? await deps.signerKeys(from, "openpgp").catch(() => []) : [];
        const signed = entity.parts[0]!;
        const detached = bodyText(entity.parts[1]!);
        const run = async (keys: string[]) => (await deps.crypto.call("verifyOpenpgp", { data: signed.raw, signature: detached, keys })).signatures;
        signature = await pgpSignature(await run(candidates.map((candidate) => candidate.publicKey)), run, candidates);
        entity = signed;
        continue;
      }
      if (isSmimeSigned(entity)) {
        type = "smime";
        const result = await smimeSignature(decodeBody(entity.parts[1]!), entity.parts[0]!.raw);
        signature = result.report;
        entity = entity.parts[0]!;
        continue;
      }
      if (isSmimeOpaque(entity)) {
        type = "smime";
        const result = await smimeSignature(decodeBody(entity), null);
        signature = result.report;
        if (!result.content) break;
        entity = parseEntity(result.content);
        continue;
      }
      // RFC 8551 message/rfc822 wrapping inside a protected layer (read, never written).
      if ((encrypted || signature) && entity.type === "message/rfc822") {
        entity = parseEntity(decodeBody(entity));
        continue;
      }
      break;
    }
  } catch (error) {
    if (error instanceof CryptoError && error.code === "locked") return report({ outcome: "locked", type, encrypted: true, lockedKeys: error.keyIds, partial });
    if (error instanceof CryptoError && error.code === "tooLarge") return report({ outcome: "tooLarge", type, encrypted });
    return report({ outcome: "failed", type, encrypted, failure: error instanceof CryptoError ? error.code : "malformed", partial });
  }

  const unprotectedText: string[] = [];
  // Inline PGP (section 4.5, step 5), only when nothing else protected the message.
  if (!type) {
    const leaf = firstTextLeaf(entity);
    const text = leaf ? bodyText(leaf) : "";
    const signedAt = text.indexOf("-----BEGIN PGP SIGNED MESSAGE-----");
    const encryptedAt = text.indexOf("-----BEGIN PGP MESSAGE-----");
    if (signedAt >= 0 || encryptedAt >= 0) {
      type = "openpgp";
      const start = signedAt >= 0 && (encryptedAt < 0 || signedAt < encryptedAt) ? signedAt : encryptedAt;
      const endMarker = start === signedAt ? "-----END PGP SIGNATURE-----" : "-----END PGP MESSAGE-----";
      const end = text.indexOf(endMarker, start);
      const block = end >= 0 ? text.slice(start, end + endMarker.length) : text.slice(start);
      const before = text.slice(0, start).trim();
      const after = end >= 0 ? text.slice(end + endMarker.length).trim() : "";
      if (before) unprotectedText.push(before);
      if (after) unprotectedText.push(after);
      if (unprotectedText.length > 0 || (entity.parts.length > 1 && entity !== leaf)) partial = true;
      const candidates = from ? await deps.signerKeys(from, "openpgp").catch(() => []) : [];
      try {
        let protectedText: string;
        if (start === signedAt) {
          const run = async (keys: string[]) => (await deps.crypto.call("verifyCleartext", { text: block, keys })).signatures;
          const first = await deps.crypto.call("verifyCleartext", { text: block, keys: candidates.map((candidate) => candidate.publicKey) });
          protectedText = first.text;
          signature = await pgpSignature(first.signatures, run, candidates);
          // OpenPGP.js checks UTF-8 text; other charsets may not verify (section 4.5).
          const charset = (leaf?.params.charset ?? "utf-8").toLowerCase();
          if (signature && signature.status === "invalid" && !/^(utf-8|us-ascii)$/.test(charset)) signature = { ...signature, error: "charset" };
        } else {
          const keyIds = (await deps.crypto.call("messageKeyIds", { data: block })).keyIds;
          const own = (await deps.ownOpenpgp()).filter((key) => key.keyIds.some((id) => keyIds.includes(id)));
          if (own.length === 0) return report({ outcome: "noKey", type, encrypted: true, foreignKeyIds: keyIds });
          if (!own.some((key) => deps.isUnlocked(key.fingerprint))) return report({ outcome: "locked", type, encrypted: true, lockedKeys: own.map((key) => key.fingerprint) });
          const run = (keys: string[]) => deps.crypto.call("decryptOpenpgp", { data: block, verificationKeys: keys });
          const decrypted = await run(candidates.map((candidate) => candidate.publicKey));
          protectedText = fromUtf8(decrypted.data);
          signature = await pgpSignature(decrypted.signatures, async (keys) => (await run(keys)).signatures, candidates);
          encrypted = true;
        }
        const email: Email = {
          ...outer,
          textBody: [{ partId: "local-text", blobId: null, size: protectedText.length, name: null, type: "text/plain", charset: "utf-8", disposition: null, cid: null }],
          htmlBody: [{ partId: "local-text", blobId: null, size: protectedText.length, name: null, type: "text/plain", charset: "utf-8", disposition: null, cid: null }],
          bodyValues: { "local-text": { value: protectedText, isEncodingProblem: false, isTruncated: false } },
          attachments: [],
        };
        return report({ outcome: "ok", type, encrypted, signature, partial, unprotectedText, email });
      } catch (error) {
        if (error instanceof CryptoError && error.code === "locked") return report({ outcome: "locked", type, encrypted: true, lockedKeys: error.keyIds });
        return report({ outcome: "failed", type, encrypted: start !== signedAt, failure: error instanceof CryptoError ? error.code : "malformed" });
      }
    }
    return report({ outcome: "plain" });
  }

  // The Cryptographic Payload (step 4).
  const hp = (entity.params.hp ?? "").toLowerCase();
  const legacyProtected = (entity.params["protected-headers"] ?? "").toLowerCase() === "v1";
  const tampered = hp === "cipher" && !encrypted;
  const content = await parseContent(entity.raw);
  const signedOk = signature?.status === "valid" || signature?.status === "untrusted";
  const useInner = (encrypted || signedOk) && (hp === "clear" || hp === "cipher" || legacyProtected);
  const email = toEmail(outer, content, useInner);
  return report({
    outcome: "ok",
    type,
    encrypted,
    signature,
    tampered,
    partial,
    unprotectedText,
    innerHeaders: useInner ? content.headers.filter((header) => header.key !== "hp-outer") : [],
    hpOuter: headerValues(entity.headers, "HP-Outer"),
    email,
    parts: content.parts,
  });
}

/** The subject the outside shows is a placeholder (RFC 9788 `[...]`, Thunderbird `...`). */
export function isObscuredSubject(subject: string | null | undefined): boolean {
  const value = (subject ?? "").trim();
  return value === "[...]" || value === "..." || value === "…";
}
