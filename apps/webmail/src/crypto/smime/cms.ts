/**
 * CMS for S/MIME (RFC 5652, RFC 8551) with PKI.js: detached SignedData with
 * the attributes of docs/crypto.md 4.4 (c), verification, EnvelopedData with
 * AES-256-CBC to RSA (PKCS #1 v1.5, our code) and EC (ECDH) recipients, and
 * decryption of EnvelopedData and AuthEnvelopedData (AES-GCM).
 */
import * as asn1js from "asn1js";
import * as pkijs from "pkijs";
import { buffer, equalBytes } from "../mime/bytes.ts";
import { engine } from "./engine.ts";
import { OID, certificateDer, parseCertificate } from "./x509.ts";

export const CMS = {
  data: "1.2.840.113549.1.7.1",
  signedData: "1.2.840.113549.1.7.2",
  envelopedData: "1.2.840.113549.1.7.3",
  authEnvelopedData: "1.2.840.113549.1.9.16.1.23",
  contentType: "1.2.840.113549.1.9.3",
  messageDigest: "1.2.840.113549.1.9.4",
  signingTime: "1.2.840.113549.1.9.5",
  smimeCapabilities: "1.2.840.113549.1.9.15",
  encryptionKeyPreference: "1.2.840.113549.1.9.16.2.11",
  aes128CBC: "2.16.840.1.101.3.4.1.2",
  aes256CBC: "2.16.840.1.101.3.4.1.42",
  aes128GCM: "2.16.840.1.101.3.4.1.6",
  aes256GCM: "2.16.840.1.101.3.4.1.46",
  sha256: "2.16.840.1.101.3.4.2.1",
} as const;

const KEY_LENGTHS: Record<string, number> = {
  [CMS.aes128CBC]: 16,
  "2.16.840.1.101.3.4.1.22": 24,
  [CMS.aes256CBC]: 32,
  [CMS.aes128GCM]: 16,
  "2.16.840.1.101.3.4.1.26": 24,
  [CMS.aes256GCM]: 32,
};

/** The user's certificate, its intermediates and its private key (PKCS #8 DER). */
export interface SmimeIdentity {
  certificate: Uint8Array;
  chain: Uint8Array[];
  privateKey: Uint8Array;
}

export class SmimeError extends Error {
  readonly code: string;
  constructor(code: string, message = code) {
    super(message);
    this.name = "SmimeError";
    this.code = code;
  }
}

function contentInfo(der: Uint8Array): pkijs.ContentInfo {
  engine();
  try {
    return pkijs.ContentInfo.fromBER(buffer(der));
  } catch (error) {
    throw new SmimeError("malformed", error instanceof Error ? error.message : String(error));
  }
}

function isEc(certificate: pkijs.Certificate): boolean {
  return certificate.subjectPublicKeyInfo.algorithm.algorithmId === OID.ecPublicKey;
}

async function importSigningKey(identity: SmimeIdentity, certificate: pkijs.Certificate): Promise<CryptoKey> {
  const algorithm = isEc(certificate) ? { name: "ECDSA", namedCurve: "P-256" } : { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  return crypto.subtle.importKey("pkcs8", buffer(identity.privateKey), algorithm, false, ["sign"]);
}

function capabilities(): asn1js.Sequence {
  return new asn1js.Sequence({
    value: [CMS.aes256CBC, CMS.aes128CBC, CMS.aes256GCM, CMS.aes128GCM].map((oid) => new asn1js.Sequence({ value: [new asn1js.ObjectIdentifier({ value: oid })] })),
  });
}

/** smimeEncryptionKeyPreference (RFC 8551 §2.5.3): [0] IMPLICIT IssuerAndSerialNumber. */
function keyPreference(certificate: pkijs.Certificate): asn1js.Constructed {
  const ias = new pkijs.IssuerAndSerialNumber({ issuer: certificate.issuer, serialNumber: certificate.serialNumber }).toSchema();
  return new asn1js.Constructed({ idBlock: { tagClass: 3, tagNumber: 0 }, value: ias.valueBlock.value });
}

/** Detached SignedData over `content` (the first part's canonical bytes), as ContentInfo DER. */
export async function signDetached(content: Uint8Array, identity: SmimeIdentity, date = new Date()): Promise<Uint8Array> {
  const crypto_ = engine();
  const certificate = parseCertificate(identity.certificate);
  const privateKey = await importSigningKey(identity, certificate);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer(content)));
  const attributes = [
    new pkijs.Attribute({ type: CMS.contentType, values: [new asn1js.ObjectIdentifier({ value: CMS.data })] }),
    new pkijs.Attribute({ type: CMS.signingTime, values: [new asn1js.UTCTime({ valueDate: date })] }),
    new pkijs.Attribute({ type: CMS.messageDigest, values: [new asn1js.OctetString({ valueHex: buffer(digest) })] }),
    new pkijs.Attribute({ type: CMS.smimeCapabilities, values: [capabilities()] }),
    new pkijs.Attribute({ type: CMS.encryptionKeyPreference, values: [keyPreference(certificate)] }),
  ];
  const signed = new pkijs.SignedData({
    version: 1,
    encapContentInfo: new pkijs.EncapsulatedContentInfo({ eContentType: CMS.data }),
    signerInfos: [
      new pkijs.SignerInfo({
        version: 1,
        sid: new pkijs.IssuerAndSerialNumber({ issuer: certificate.issuer, serialNumber: certificate.serialNumber }),
        signedAttrs: new pkijs.SignedAndUnsignedAttributes({ type: 0, attributes }),
      }),
    ],
    certificates: [certificate, ...identity.chain.map(parseCertificate)],
  });
  await signed.sign(privateKey, 0, "SHA-256", buffer(content), crypto_);
  const info = new pkijs.ContentInfo({ contentType: CMS.signedData, content: signed.toSchema(true) });
  return new Uint8Array(info.toSchema().toBER(false));
}

export interface CmsSignature {
  status: "valid" | "invalid" | "noSigner";
  error?: string;
  /** The signer's certificate, DER. */
  signer: Uint8Array | null;
  /** Every certificate the SignedData carries, DER. */
  certificates: Uint8Array[];
  signingTime: string | null;
  digestAlgorithm: string | null;
  /** Encapsulated content of opaque signed-data. */
  content: Uint8Array | null;
}

function signingTimeOf(signerInfo: pkijs.SignerInfo | undefined): string | null {
  const attribute = signerInfo?.signedAttrs?.attributes.find((candidate) => candidate.type === CMS.signingTime);
  const value = attribute?.values[0] as asn1js.UTCTime | asn1js.GeneralizedTime | undefined;
  return value && "toDate" in value ? value.toDate().toISOString() : null;
}

/** Checks a SignedData (detached when `detached` is given, else its encapsulated content). */
export async function verifySignedData(der: Uint8Array, detached?: Uint8Array): Promise<CmsSignature> {
  const crypto_ = engine();
  const info = contentInfo(der);
  if (info.contentType !== CMS.signedData) throw new SmimeError("notSignedData");
  const signed = new pkijs.SignedData({ schema: info.content });
  const certificates = (signed.certificates ?? []).filter((item): item is pkijs.Certificate => item instanceof pkijs.Certificate).map(certificateDer);
  const signerInfo = signed.signerInfos[0];
  const eContent = signed.encapContentInfo.eContent;
  const content = detached ?? (eContent ? new Uint8Array(eContent.getValue()) : null);
  const base = {
    certificates,
    signingTime: signingTimeOf(signerInfo),
    digestAlgorithm: signerInfo?.digestAlgorithm.algorithmId ?? null,
    content: detached ? null : content,
  };
  if (!content) return { ...base, status: "invalid", error: "no content", signer: null };
  try {
    const result = await signed.verify({ signer: 0, data: buffer(content), extendedMode: true, checkChain: false }, crypto_);
    const signer = result.signerCertificate ? certificateDer(result.signerCertificate) : null;
    return { ...base, signer, status: result.signatureVerified ? "valid" : "invalid" };
  } catch (error) {
    const failure = error as pkijs.SignedDataVerifyError;
    const signer = failure.signerCertificate ? certificateDer(failure.signerCertificate) : null;
    return { ...base, signer, status: failure.code === 3 || failure.code === 2 ? "noSigner" : "invalid", error: failure.message };
  }
}

/** EnvelopedData, AES-256-CBC, one RecipientInfo per certificate (section 2.1), as ContentInfo DER. */
export async function encryptEnveloped(content: Uint8Array, recipients: Uint8Array[]): Promise<Uint8Array> {
  const crypto_ = engine();
  const enveloped = new pkijs.EnvelopedData();
  for (const der of recipients) {
    const certificate = parseCertificate(der);
    enveloped.addRecipientByCertificate(certificate, isEc(certificate) ? { kdfAlgorithm: "SHA-256", kekEncryptionLength: 256 } : { useOAEP: false }, undefined, crypto_);
  }
  await enveloped.encrypt({ name: "AES-CBC", length: 256 } as AesKeyGenParams, buffer(content), crypto_);
  const info = new pkijs.ContentInfo({ contentType: CMS.envelopedData, content: enveloped.toSchema() });
  return new Uint8Array(info.toSchema().toBER(false));
}

export interface RecipientId {
  /** Uppercase hex serial with the issuer's DER, or a subject key identifier. */
  serial?: string;
  issuer?: Uint8Array;
  subjectKeyId?: Uint8Array;
}

function ridOf(info: pkijs.RecipientInfo): RecipientId | null {
  const value = info.value as pkijs.KeyTransRecipientInfo | pkijs.KeyAgreeRecipientInfo;
  if (value instanceof pkijs.KeyTransRecipientInfo) {
    if (value.rid instanceof pkijs.IssuerAndSerialNumber) {
      return { serial: Array.from(value.rid.serialNumber.valueBlock.valueHexView, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase(), issuer: new Uint8Array(value.rid.issuer.toSchema().toBER(false)) };
    }
    return { subjectKeyId: new Uint8Array((value.rid as asn1js.OctetString).valueBlock.valueHexView) };
  }
  if (value instanceof pkijs.KeyAgreeRecipientInfo) {
    const rid = value.recipientEncryptedKeys.encryptedKeys[0]?.rid;
    if (rid?.value instanceof pkijs.IssuerAndSerialNumber) {
      return { serial: Array.from(rid.value.serialNumber.valueBlock.valueHexView, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase(), issuer: new Uint8Array(rid.value.issuer.toSchema().toBER(false)) };
    }
  }
  return null;
}

function matches(rid: RecipientId | null, certificate: pkijs.Certificate): boolean {
  if (!rid) return false;
  if (rid.serial && rid.issuer) {
    const serial = Array.from(certificate.serialNumber.valueBlock.valueHexView, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
    return serial === rid.serial && equalBytes(new Uint8Array(certificate.issuer.toSchema().toBER(false)), rid.issuer);
  }
  return false;
}

interface Envelope {
  kind: "enveloped" | "authEnveloped";
  enveloped: pkijs.EnvelopedData;
  /** AuthEnvelopedData: the real content algorithm, ciphertext, MAC and authenticated attributes. */
  gcm?: { algorithm: string; nonce: Uint8Array; tagLength: number; ciphertext: Uint8Array; mac: Uint8Array; aad: Uint8Array };
}

/**
 * Reads EnvelopedData or AuthEnvelopedData (RFC 5083). The latter is mapped
 * onto PKI.js's EnvelopedData for the recipient part only.
 */
function readEnvelope(der: Uint8Array): Envelope {
  const info = contentInfo(der);
  if (info.contentType === CMS.envelopedData) return { kind: "enveloped", enveloped: new pkijs.EnvelopedData({ schema: info.content }) };
  if (info.contentType !== CMS.authEnvelopedData) throw new SmimeError("notEnveloped");
  const sequence = info.content as asn1js.Sequence;
  const items = sequence.valueBlock.value;
  let index = 1; // version
  if (items[index]?.idBlock.tagClass === 3 && items[index]?.idBlock.tagNumber === 0) index++; // originatorInfo
  const recipientInfos = items[index++] as asn1js.Set;
  const eci = new pkijs.EncryptedContentInfo({ schema: items[index++] });
  let aad = new Uint8Array(0);
  const next = items[index];
  if (next && next.idBlock.tagClass === 3 && next.idBlock.tagNumber === 1) {
    // The MAC covers the DER of the attributes with the SET OF tag (RFC 5083 §2.2).
    const encoded = new Uint8Array(next.toBER(false));
    encoded[0] = 0x31;
    aad = encoded;
    index++;
  }
  const mac = new Uint8Array((items[index] as asn1js.OctetString).valueBlock.valueHexView);
  const params = eci.contentEncryptionAlgorithm.algorithmParams as asn1js.Sequence;
  const nonce = new Uint8Array((params.valueBlock.value[0] as asn1js.OctetString).valueBlock.valueHexView);
  const icv = params.valueBlock.value[1] as asn1js.Integer | undefined;
  const ciphertext = new Uint8Array(eci.getEncryptedContent());
  const enveloped = new pkijs.EnvelopedData({
    version: 2,
    recipientInfos: recipientInfos.valueBlock.value.map((schema) => new pkijs.RecipientInfo({ schema })),
    encryptedContentInfo: new pkijs.EncryptedContentInfo({
      contentType: CMS.data,
      contentEncryptionAlgorithm: new pkijs.AlgorithmIdentifier({ algorithmId: CMS.aes256CBC, algorithmParams: new asn1js.OctetString({ valueHex: new ArrayBuffer(16) }) }),
      encryptedContent: new asn1js.OctetString({ valueHex: new ArrayBuffer(16) }),
    }),
  });
  return {
    kind: "authEnveloped",
    enveloped,
    gcm: { algorithm: eci.contentEncryptionAlgorithm.algorithmId, nonce, tagLength: icv ? icv.valueBlock.valueDec : 12, ciphertext, mac, aad },
  };
}

/** Which recipients a message names, for matching against own certificates. */
export function envelopeRecipients(der: Uint8Array): RecipientId[] {
  return readEnvelope(der).enveloped.recipientInfos.map(ridOf).filter((rid): rid is RecipientId => rid !== null);
}

export function isRecipient(der: Uint8Array, certificate: Uint8Array): boolean {
  const cert = parseCertificate(certificate);
  return readEnvelope(der).enveloped.recipientInfos.some((info) => matches(ridOf(info), cert));
}

/** Decrypts with the user's identity. Throws `SmimeError("notRecipient")` or `("decryptFailed")`. */
export async function decryptEnveloped(der: Uint8Array, identity: SmimeIdentity): Promise<Uint8Array> {
  const crypto_ = engine();
  const envelope = readEnvelope(der);
  const certificate = parseCertificate(identity.certificate);
  const index = envelope.enveloped.recipientInfos.findIndex((info) => matches(ridOf(info), certificate));
  if (index < 0) throw new SmimeError("notRecipient");
  const algorithm = envelope.gcm?.algorithm ?? envelope.enveloped.encryptedContentInfo.contentEncryptionAlgorithm.algorithmId;
  crypto_.expectedKeyLength = KEY_LENGTHS[algorithm] ?? 32;
  const parameters = { recipientCertificate: certificate, recipientPrivateKey: buffer(identity.privateKey) };
  try {
    if (!envelope.gcm) return new Uint8Array(await envelope.enveloped.decrypt(index, parameters, crypto_));
    const capture: { key: Uint8Array | null } = { key: null };
    crypto_.capture = capture;
    try {
      await envelope.enveloped.decrypt(index, parameters, crypto_);
    } catch {
      // The placeholder content does not decrypt; only the captured key matters.
    } finally {
      crypto_.capture = null;
    }
    if (!capture.key) throw new SmimeError("decryptFailed");
    const key = await crypto.subtle.importKey("raw", buffer(capture.key), { name: "AES-GCM" }, false, ["decrypt"]);
    const sealed = new Uint8Array(envelope.gcm.ciphertext.length + envelope.gcm.mac.length);
    sealed.set(envelope.gcm.ciphertext);
    sealed.set(envelope.gcm.mac, envelope.gcm.ciphertext.length);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: buffer(envelope.gcm.nonce), tagLength: envelope.gcm.tagLength * 8, additionalData: buffer(envelope.gcm.aad) },
      key,
      buffer(sealed),
    );
    return new Uint8Array(plain);
  } catch (error) {
    if (error instanceof SmimeError) throw error;
    throw new SmimeError("decryptFailed", error instanceof Error ? error.message : String(error));
  }
}
