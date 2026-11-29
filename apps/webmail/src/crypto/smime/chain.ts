/**
 * S/MIME certificate validation (docs/crypto.md 7.3): PKI.js path validation
 * against the trust anchors (the shipped Mozilla email roots, the
 * administrator's roots and certificates the user trusted), intermediates
 * from the message, the user's peer keys and AIA `caIssuers`, then the
 * signer's revocation status by OCSP, else CRL. Network access goes through
 * the server's PKI relay; a revoked certificate fails, an unknown status is
 * only a detail.
 */
import * as pkijs from "pkijs";
import { buffer, equalBytes, toBase64 } from "../mime/bytes.ts";
import { engine } from "./engine.ts";
import { certificateDer, certificateInfo, parseCertificate, type CertificateInfo } from "./x509.ts";

export interface PkiFetchRequest {
  id: string;
  kind: "ocsp" | "crl" | "caIssuers";
  url: string;
  /** Base64 DER request body (OCSP). */
  body?: string;
}

export interface PkiFetchResult {
  id: string;
  status: string;
  /** Base64. */
  data: string | null;
}

/** Fetches through `CryptoPki/fetch`, answered by the main thread. */
export type PkiFetch = (requests: PkiFetchRequest[]) => Promise<PkiFetchResult[]>;

export type Revocation = "good" | "revoked" | "unknown" | "notChecked";

export interface ChainEntry {
  info: CertificateInfo;
  der: Uint8Array;
}

export interface ChainResult {
  trusted: boolean;
  /** "untrusted", "expired", "revoked", "notEmailCert", "badChain". */
  problem: string | null;
  message: string;
  /** From the signer to the root, when a path was found. */
  path: ChainEntry[];
  revocation: Revocation;
  /** Where the revocation answer came from. */
  revocationSource: "ocsp" | "crl" | null;
}

export interface ChainInput {
  signer: Uint8Array;
  intermediates: Uint8Array[];
  anchors: Uint8Array[];
  /** Signing time when within the certificate's validity, else now (section 7.3). */
  date: Date;
  fetch?: PkiFetch;
}

function fromBase64Bytes(data: string): Uint8Array {
  const binary = atob(data);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function unique(certificates: pkijs.Certificate[]): pkijs.Certificate[] {
  const out: pkijs.Certificate[] = [];
  for (const certificate of certificates) {
    const der = certificateDer(certificate);
    if (!out.some((other) => equalBytes(certificateDer(other), der))) out.push(certificate);
  }
  return out;
}

async function runEngine(signer: pkijs.Certificate, certs: pkijs.Certificate[], anchors: pkijs.Certificate[], date: Date) {
  const validation = new pkijs.CertificateChainValidationEngine({ trustedCerts: anchors, certs: unique([signer, ...certs]), checkDate: date });
  try {
    return await validation.verify({}, engine());
  } catch (error) {
    const failure = error as { resultMessage?: string; message?: string };
    return { result: false, resultCode: -1, resultMessage: failure.resultMessage ?? failure.message ?? String(error), certificatePath: undefined };
  }
}

async function fetchOne(fetch: PkiFetch, request: Omit<PkiFetchRequest, "id">): Promise<Uint8Array | null> {
  try {
    const [answer] = await fetch([{ id: "r1", ...request }]);
    return answer?.status === "ok" && answer.data ? fromBase64Bytes(answer.data) : null;
  } catch {
    return null;
  }
}

async function ocspStatus(fetch: PkiFetch, url: string, certificate: pkijs.Certificate, issuer: pkijs.Certificate, trusted: pkijs.Certificate[]): Promise<Revocation> {
  const crypto_ = engine();
  const request = new pkijs.OCSPRequest();
  await request.createForCertificate(certificate, { hashAlgorithm: "SHA-1", issuerCertificate: issuer }, crypto_);
  const body = new Uint8Array(request.toSchema(true).toBER(false));
  const answer = await fetchOne(fetch, { kind: "ocsp", url, body: toBase64(body) });
  if (!answer) return "unknown";
  try {
    const response = pkijs.OCSPResponse.fromBER(buffer(answer));
    if (!response.responseBytes) return "unknown";
    const basic = pkijs.BasicOCSPResponse.fromBER(buffer(new Uint8Array(response.responseBytes.response.valueBlock.valueHexView)));
    if (!(await basic.verify({ trustedCerts: [issuer, ...trusted] }, crypto_))) return "unknown";
    const status = await basic.getCertificateStatus(certificate, issuer, crypto_);
    if (!status.isForCertificate) return "unknown";
    return status.status === 0 ? "good" : status.status === 1 ? "revoked" : "unknown";
  } catch {
    return "unknown";
  }
}

async function crlStatus(fetch: PkiFetch, url: string, certificate: pkijs.Certificate, issuer: pkijs.Certificate): Promise<Revocation> {
  const answer = await fetchOne(fetch, { kind: "crl", url });
  if (!answer) return "unknown";
  try {
    const crl = pkijs.CertificateRevocationList.fromBER(buffer(answer));
    if (!(await crl.verify({ issuerCertificate: issuer }, engine()))) return "unknown";
    return crl.isCertificateRevoked(certificate) ? "revoked" : "good";
  } catch {
    return "unknown";
  }
}

/**
 * The path from the signer to an anchor by issuer names, for display and for
 * the revocation check (PKI.js has already verified the signatures on it).
 */
function buildPath(signer: pkijs.Certificate, certs: pkijs.Certificate[], anchors: pkijs.Certificate[]): pkijs.Certificate[] {
  const path = [signer];
  const pool = unique([...certs, ...anchors]);
  for (let current = signer; path.length < 10; ) {
    if (anchors.some((anchor) => equalBytes(certificateDer(anchor), certificateDer(current)))) break;
    if (current.issuer.isEqual(current.subject)) break;
    const issuer = pool.find((candidate) => candidate.subject.isEqual(current.issuer) && !path.includes(candidate));
    if (!issuer) break;
    path.push(issuer);
    current = issuer;
  }
  return path;
}

/** Validates the signer's certificate path and checks its revocation status. */
export async function validateChain(input: ChainInput): Promise<ChainResult> {
  engine();
  const signer = parseCertificate(input.signer);
  const anchors = input.anchors.map(parseCertificate);
  const certs = input.intermediates.map(parseCertificate);
  // A certificate the user trusted for this address is an anchor by itself (section 7.3).
  if (input.anchors.some((anchor) => equalBytes(anchor, input.signer))) {
    const info = await certificateInfo(input.signer);
    const inValidity = input.date >= new Date(info.notBefore) && input.date <= new Date(info.notAfter);
    const path = [{ der: input.signer, info }];
    if (!info.emailProtection) return { trusted: false, problem: "notEmailCert", message: "no emailProtection", path, revocation: "notChecked", revocationSource: null };
    if (!inValidity) return { trusted: false, problem: "expired", message: "outside validity", path, revocation: "notChecked", revocationSource: null };
    return { trusted: true, problem: null, message: "", path, revocation: "notChecked", revocationSource: null };
  }
  let result = await runEngine(signer, certs, anchors, input.date);
  const fetchedAll: pkijs.Certificate[] = [];
  // One round of AIA: fetch the issuers the certificates name and try again.
  if (!result.result && input.fetch) {
    const fetched: pkijs.Certificate[] = [];
    for (const certificate of [signer, ...certs]) {
      const info = await certificateInfo(certificateDer(certificate));
      for (const url of info.caIssuers.slice(0, 2)) {
        const der = await fetchOne(input.fetch, { kind: "caIssuers", url });
        if (!der) continue;
        try {
          fetched.push(parseCertificate(der));
        } catch {
          // Some CAs serve PKCS #7 bundles; ignored.
        }
      }
    }
    fetchedAll.push(...fetched);
    if (fetched.length > 0) result = await runEngine(signer, [...certs, ...fetched], anchors, input.date);
  }
  const pathCerts = result.result ? buildPath(signer, [...certs, ...fetchedAll], anchors) : [signer];
  const path = await Promise.all(pathCerts.map(async (certificate) => {
    const der = certificateDer(certificate);
    return { der, info: await certificateInfo(der) };
  }));
  const signerInfo = path[0]?.info ?? (await certificateInfo(input.signer));
  if (!signerInfo.emailProtection) {
    return { trusted: false, problem: "notEmailCert", message: "no emailProtection", path, revocation: "notChecked", revocationSource: null };
  }
  if (!result.result) {
    const expired = input.date < new Date(signerInfo.notBefore) || input.date > new Date(signerInfo.notAfter);
    return { trusted: false, problem: expired ? "expired" : "untrusted", message: result.resultMessage, path, revocation: "notChecked", revocationSource: null };
  }
  let revocation: Revocation = "notChecked";
  let revocationSource: ChainResult["revocationSource"] = null;
  const issuer = pathCerts[1];
  if (input.fetch && issuer) {
    if (signerInfo.ocsp[0]) {
      revocation = await ocspStatus(input.fetch, signerInfo.ocsp[0], signer, issuer, anchors);
      revocationSource = "ocsp";
    } else if (signerInfo.crl[0]) {
      revocation = await crlStatus(input.fetch, signerInfo.crl[0], signer, issuer);
      revocationSource = "crl";
    } else {
      revocation = "unknown";
    }
  }
  if (revocation === "revoked") return { trusted: false, problem: "revoked", message: "revoked", path, revocation, revocationSource };
  return { trusted: true, problem: null, message: "", path, revocation, revocationSource };
}

/** The validation date: the signing time when the certificate was valid then, else now. */
export function validationDate(signingTime: string | null, info: CertificateInfo, now = new Date()): Date {
  if (!signingTime) return now;
  const time = new Date(signingTime);
  return time >= new Date(info.notBefore) && time <= new Date(info.notAfter) && time <= now ? time : now;
}


