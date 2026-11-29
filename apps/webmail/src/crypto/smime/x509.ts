/** Certificate facts for S/MIME: names, addresses, validity, usages and URLs (RFC 5280, RFC 8550). */
import * as asn1js from "asn1js";
import * as pkijs from "pkijs";
import { buffer, fromBase64, toBase64, toHex } from "../mime/bytes.ts";
import { engine } from "./engine.ts";

export const OID = {
  emailAddress: "1.2.840.113549.1.9.1",
  subjectAltName: "2.5.29.17",
  keyUsage: "2.5.29.15",
  extKeyUsage: "2.5.29.37",
  basicConstraints: "2.5.29.19",
  emailProtection: "1.3.6.1.5.5.7.3.4",
  anyExtendedKeyUsage: "2.5.29.37.0",
  authorityInfoAccess: "1.3.6.1.5.5.7.1.1",
  crlDistributionPoints: "2.5.29.31",
  ocsp: "1.3.6.1.5.5.7.48.1",
  caIssuers: "1.3.6.1.5.5.7.48.2",
  rsaEncryption: "1.2.840.113549.1.1.1",
  ecPublicKey: "1.2.840.10045.2.1",
} as const;

const NAME_OIDS: Record<string, string> = {
  "2.5.4.3": "CN",
  "2.5.4.6": "C",
  "2.5.4.7": "L",
  "2.5.4.8": "ST",
  "2.5.4.10": "O",
  "2.5.4.11": "OU",
  [OID.emailAddress]: "E",
};

export interface CertificateInfo {
  /** SHA-256 of the DER, uppercase hex (the key's fingerprint, section 2.3). */
  fingerprint: string;
  subject: string;
  commonName: string | null;
  issuer: string;
  serial: string;
  notBefore: string;
  notAfter: string;
  /** SAN rfc822Name and subject emailAddress, lowercase. */
  emails: string[];
  algorithm: string;
  isCA: boolean;
  selfSigned: boolean;
  /** Key usage allows signatures (digitalSignature or nonRepudiation), or there is none. */
  canSign: boolean;
  /** Key usage allows key transport or agreement, or there is none. */
  canEncrypt: boolean;
  /** EKU has emailProtection (or anyExtendedKeyUsage), or there is no EKU. */
  emailProtection: boolean;
  ocsp: string[];
  caIssuers: string[];
  crl: string[];
}

export function parseCertificate(der: Uint8Array): pkijs.Certificate {
  engine();
  return pkijs.Certificate.fromBER(buffer(der));
}

export function certificateDer(certificate: pkijs.Certificate): Uint8Array {
  return new Uint8Array(certificate.toSchema(true).toBER(false));
}

/** DER from base64, or from a PEM block. */
export function derFromText(text: string): Uint8Array {
  const pem = /-----BEGIN [^-]+-----([\s\S]*?)-----END [^-]+-----/.exec(text);
  return fromBase64(pem ? pem[1]! : text);
}

export function pem(der: Uint8Array, label = "CERTIFICATE"): string {
  const body = toBase64(der).replace(/(.{64})/g, "$1\n").trimEnd();
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
}

function nameString(name: pkijs.RelativeDistinguishedNames): string {
  return name.typesAndValues
    .map((entry) => `${NAME_OIDS[entry.type] ?? entry.type}=${entry.value.valueBlock.value}`)
    .reverse()
    .join(", ");
}

function nameValue(name: pkijs.RelativeDistinguishedNames, oid: string): string | null {
  const entry = name.typesAndValues.find((candidate) => candidate.type === oid);
  return entry ? String(entry.value.valueBlock.value) : null;
}

function extension(certificate: pkijs.Certificate, oid: string): pkijs.Extension | undefined {
  return certificate.extensions?.find((candidate) => candidate.extnID === oid);
}

function keyUsageBits(certificate: pkijs.Certificate): number | null {
  const ext = extension(certificate, OID.keyUsage);
  if (!ext) return null;
  const parsed = asn1js.fromBER(ext.extnValue.valueBlock.valueHexView);
  if (!(parsed.result instanceof asn1js.BitString)) return null;
  const bytes = parsed.result.valueBlock.valueHexView;
  return ((bytes[0] ?? 0) << 8) | (bytes[1] ?? 0);
}

function algorithmOf(certificate: pkijs.Certificate): string {
  const info = certificate.subjectPublicKeyInfo;
  if (info.algorithm.algorithmId === OID.rsaEncryption) {
    const parsed = asn1js.fromBER(info.subjectPublicKey.valueBlock.valueHexView);
    const modulus = parsed.result instanceof asn1js.Sequence ? (parsed.result.valueBlock.value[0] as asn1js.Integer | undefined) : undefined;
    const bytes = modulus?.valueBlock.valueHexView;
    const bits = bytes ? (bytes.length - (bytes[0] === 0 ? 1 : 0)) * 8 : 0;
    return `rsa${bits}`;
  }
  if (info.algorithm.algorithmId === OID.ecPublicKey) {
    const curve = info.algorithm.algorithmParams instanceof asn1js.ObjectIdentifier ? info.algorithm.algorithmParams.valueBlock.toString() : "";
    return { "1.2.840.10045.3.1.7": "ecdsa-p256", "1.3.132.0.34": "ecdsa-p384", "1.3.132.0.35": "ecdsa-p521" }[curve] ?? "ecdsa";
  }
  return info.algorithm.algorithmId;
}

function accessUrls(certificate: pkijs.Certificate, method: string): string[] {
  const ext = extension(certificate, OID.authorityInfoAccess);
  const parsed = ext?.parsedValue as pkijs.InfoAccess | undefined;
  return (parsed?.accessDescriptions ?? [])
    .filter((description) => description.accessMethod === method && description.accessLocation.type === 6)
    .map((description) => String(description.accessLocation.value));
}

function crlUrls(certificate: pkijs.Certificate): string[] {
  const parsed = extension(certificate, OID.crlDistributionPoints)?.parsedValue as pkijs.CRLDistributionPoints | undefined;
  const urls: string[] = [];
  for (const point of parsed?.distributionPoints ?? []) {
    const names = point.distributionPoint;
    if (Array.isArray(names)) {
      for (const name of names) if (name.type === 6) urls.push(String(name.value));
    }
  }
  return urls;
}

export function certificateEmails(certificate: pkijs.Certificate): string[] {
  const emails: string[] = [];
  const san = extension(certificate, OID.subjectAltName)?.parsedValue as pkijs.AltName | undefined;
  for (const name of san?.altNames ?? []) {
    if (name.type === 1) emails.push(String(name.value).toLowerCase());
  }
  for (const entry of certificate.subject.typesAndValues) {
    if (entry.type === OID.emailAddress) emails.push(String(entry.value.valueBlock.value).toLowerCase());
  }
  return [...new Set(emails)];
}

/** RFC 8550 §3: the signer's address must be in the certificate (compared case-insensitively). */
export function bindsAddress(certificate: pkijs.Certificate, address: string): boolean {
  return certificateEmails(certificate).includes(address.trim().toLowerCase());
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", buffer(data)))).toUpperCase();
}

export async function certificateInfo(der: Uint8Array): Promise<CertificateInfo> {
  const certificate = parseCertificate(der);
  const bits = keyUsageBits(certificate);
  const ekuParsed = extension(certificate, OID.extKeyUsage)?.parsedValue as pkijs.ExtKeyUsage | undefined;
  const eku = ekuParsed?.keyPurposes ?? null;
  const basic = extension(certificate, OID.basicConstraints)?.parsedValue as pkijs.BasicConstraints | undefined;
  // KeyUsage bits: digitalSignature 0x8000, nonRepudiation 0x4000, keyEncipherment 0x2000, keyAgreement 0x0800.
  const isEc = certificate.subjectPublicKeyInfo.algorithm.algorithmId === OID.ecPublicKey;
  const encryptBit = isEc ? 0x0800 : 0x2000;
  return {
    fingerprint: await sha256Hex(der),
    subject: nameString(certificate.subject),
    commonName: nameValue(certificate.subject, "2.5.4.3"),
    issuer: nameString(certificate.issuer),
    serial: toHex(certificate.serialNumber.valueBlock.valueHexView).toUpperCase(),
    notBefore: certificate.notBefore.value.toISOString(),
    notAfter: certificate.notAfter.value.toISOString(),
    emails: certificateEmails(certificate),
    algorithm: algorithmOf(certificate),
    isCA: Boolean(basic?.cA),
    selfSigned: nameString(certificate.subject) === nameString(certificate.issuer),
    canSign: bits === null || (bits & 0xc000) !== 0,
    canEncrypt: bits === null || (bits & encryptBit) !== 0,
    emailProtection: eku === null || eku.includes(OID.emailProtection) || eku.includes(OID.anyExtendedKeyUsage),
    ocsp: accessUrls(certificate, OID.ocsp),
    caIssuers: accessUrls(certificate, OID.caIssuers),
    crl: crlUrls(certificate),
  };
}
