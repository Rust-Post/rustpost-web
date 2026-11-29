/**
 * A throwaway S/MIME test CA built with PKI.js and Web Crypto, for tests and
 * the mock: a root, an intermediate, and end-entity certificates (RSA or EC
 * P-256) for given addresses.
 */
import * as asn1js from "asn1js";
import * as pkijs from "pkijs";
import { buffer } from "../mime/bytes.ts";
import { engine } from "../smime/engine.ts";
import { certificateDer, OID } from "../smime/x509.ts";

export interface IssuedCertificate {
  der: Uint8Array;
  /** PKCS #8 DER. */
  privateKey: Uint8Array;
  certificate: pkijs.Certificate;
  keys: CryptoKeyPair;
}

let serialCounter = 1000;

function name(cn: string, email?: string): pkijs.RelativeDistinguishedNames {
  const values = [
    new pkijs.AttributeTypeAndValue({ type: "2.5.4.10", value: new asn1js.Utf8String({ value: "RustPost Test" }) }),
    new pkijs.AttributeTypeAndValue({ type: "2.5.4.3", value: new asn1js.Utf8String({ value: cn }) }),
  ];
  if (email) values.push(new pkijs.AttributeTypeAndValue({ type: OID.emailAddress, value: new asn1js.IA5String({ value: email }) }));
  return new pkijs.RelativeDistinguishedNames({ typesAndValues: values });
}

async function keyPair(kind: "rsa" | "ec"): Promise<CryptoKeyPair> {
  if (kind === "ec") return crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
}

function keyUsage(bits: number): pkijs.Extension {
  const bytes = new Uint8Array([bits >> 8, bits & 0xff]);
  const value = new asn1js.BitString({ valueHex: buffer(bytes[1] === 0 ? bytes.subarray(0, 1) : bytes) });
  return new pkijs.Extension({ extnID: OID.keyUsage, critical: true, extnValue: value.toBER(false) });
}

export interface IssueOptions {
  cn: string;
  email?: string;
  kind?: "rsa" | "ec";
  ca?: boolean;
  notBefore?: Date;
  notAfter?: Date;
  issuer?: IssuedCertificate;
  emailProtection?: boolean;
  ocsp?: string;
  crl?: string;
}

export async function issue(options: IssueOptions): Promise<IssuedCertificate> {
  const crypto_ = engine();
  const keys = await keyPair(options.kind ?? "rsa");
  const certificate = new pkijs.Certificate();
  certificate.version = 2;
  certificate.serialNumber = new asn1js.Integer({ value: serialCounter++ });
  certificate.subject = name(options.cn, options.ca ? undefined : options.email);
  certificate.issuer = options.issuer ? options.issuer.certificate.subject : certificate.subject;
  certificate.notBefore.value = options.notBefore ?? new Date(Date.now() - 86_400_000);
  certificate.notAfter.value = options.notAfter ?? new Date(Date.now() + 365 * 86_400_000);
  await certificate.subjectPublicKeyInfo.importKey(keys.publicKey, crypto_);
  const extensions: pkijs.Extension[] = [];
  extensions.push(new pkijs.Extension({ extnID: OID.basicConstraints, critical: true, extnValue: new pkijs.BasicConstraints({ cA: Boolean(options.ca) }).toSchema().toBER(false), parsedValue: new pkijs.BasicConstraints({ cA: Boolean(options.ca) }) }));
  if (options.ca) {
    extensions.push(keyUsage(0x0600)); // keyCertSign, cRLSign
  } else {
    // digitalSignature, nonRepudiation, and keyEncipherment (RSA) or keyAgreement (EC).
    extensions.push(keyUsage(0xc000 | (options.kind === "ec" ? 0x0800 : 0x2000)));
    if (options.emailProtection !== false) {
      const eku = new pkijs.ExtKeyUsage({ keyPurposes: [OID.emailProtection] });
      extensions.push(new pkijs.Extension({ extnID: OID.extKeyUsage, extnValue: eku.toSchema().toBER(false), parsedValue: eku }));
    }
    if (options.email) {
      const san = new pkijs.AltName({ altNames: [new pkijs.GeneralName({ type: 1, value: options.email })] });
      extensions.push(new pkijs.Extension({ extnID: OID.subjectAltName, extnValue: san.toSchema().toBER(false), parsedValue: san }));
    }
    if (options.ocsp) {
      const aia = new pkijs.InfoAccess({ accessDescriptions: [new pkijs.AccessDescription({ accessMethod: OID.ocsp, accessLocation: new pkijs.GeneralName({ type: 6, value: options.ocsp }) })] });
      extensions.push(new pkijs.Extension({ extnID: OID.authorityInfoAccess, extnValue: aia.toSchema().toBER(false), parsedValue: aia }));
    }
    if (options.crl) {
      const points = new pkijs.CRLDistributionPoints({ distributionPoints: [new pkijs.DistributionPoint({ distributionPoint: [new pkijs.GeneralName({ type: 6, value: options.crl })] })] });
      extensions.push(new pkijs.Extension({ extnID: OID.crlDistributionPoints, extnValue: points.toSchema().toBER(false), parsedValue: points }));
    }
  }
  certificate.extensions = extensions;
  const signerKey = options.issuer ? options.issuer.keys.privateKey : keys.privateKey;
  await certificate.sign(signerKey, "SHA-256", crypto_);
  const privateKey = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.privateKey));
  const der = certificateDer(certificate);
  return { der, privateKey, certificate: pkijs.Certificate.fromBER(buffer(der)), keys };
}

export interface TestCa {
  root: IssuedCertificate;
  intermediate: IssuedCertificate;
  user: (email: string, options?: Partial<IssueOptions>) => Promise<IssuedCertificate>;
}

export async function createTestCa(label = "RustPost Test"): Promise<TestCa> {
  const root = await issue({ cn: `${label} Root CA`, ca: true, kind: "ec" });
  const intermediate = await issue({ cn: `${label} Email CA`, ca: true, kind: "ec", issuer: root });
  return {
    root,
    intermediate,
    user: (email, options = {}) => issue({ cn: email.split("@")[0]!, email, issuer: intermediate, ...options }),
  };
}

/** A CRL by `issuer` revoking `serials`. */
export async function makeCrl(issuer: IssuedCertificate, revoked: pkijs.Certificate[]): Promise<Uint8Array> {
  const crl = new pkijs.CertificateRevocationList();
  crl.version = 1;
  crl.issuer = issuer.certificate.subject;
  crl.thisUpdate = new pkijs.Time({ type: 0, value: new Date(Date.now() - 3_600_000) });
  crl.nextUpdate = new pkijs.Time({ type: 0, value: new Date(Date.now() + 86_400_000) });
  crl.revokedCertificates = revoked.map((certificate) => new pkijs.RevokedCertificate({ userCertificate: certificate.serialNumber, revocationDate: new pkijs.Time({ type: 0, value: new Date(Date.now() - 1_800_000) }) }));
  await crl.sign(issuer.keys.privateKey, "SHA-256", engine());
  return new Uint8Array(crl.toSchema(true).toBER(false));
}
