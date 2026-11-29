/**
 * PKCS #12 (RFC 7292) import and export with PKI.js. Only PBES2 is read; the
 * legacy PKCS #12 PBE schemes (3DES, RC2) are detected so the import dialog
 * can show the conversion command (docs/crypto.md 2.1, 7.4). What the webmail
 * writes: PBES2 with PBKDF2-HMAC-SHA-256, 600,000 iterations and AES-256-CBC
 * for both bags, and an HMAC-SHA-256 MacData with 600,000 iterations.
 */
import * as asn1js from "asn1js";
import * as pkijs from "pkijs";
import { buffer, equalBytes, utf8 } from "../mime/bytes.ts";
import { engine } from "./engine.ts";
import { SmimeError, type SmimeIdentity } from "./cms.ts";
import { certificateDer, parseCertificate } from "./x509.ts";

export const PKCS12_ITERATIONS = 600_000;

const LEGACY_PREFIX = "1.2.840.113549.1.12.1.";
const BAG = {
  key: "1.2.840.113549.1.12.10.1.1",
  shroudedKey: "1.2.840.113549.1.12.10.1.2",
  cert: "1.2.840.113549.1.12.10.1.3",
} as const;

function pfxOf(der: Uint8Array): pkijs.PFX {
  engine();
  try {
    return pkijs.PFX.fromBER(buffer(der));
  } catch (error) {
    throw new SmimeError("notPkcs12", error instanceof Error ? error.message : String(error));
  }
}

/** Every encryption OID in the file, read without the passphrase. */
export function encryptionAlgorithms(der: Uint8Array): string[] {
  const pfx = pfxOf(der);
  const found: string[] = [];
  if (pfx.authSafe.contentType !== pkijs.ContentInfo.DATA) return found;
  const safe = pkijs.AuthenticatedSafe.fromBER((pfx.authSafe.content as asn1js.OctetString).getValue());
  for (const info of safe.safeContents) {
    if (info.contentType === pkijs.ContentInfo.ENCRYPTED_DATA) {
      const encrypted = new pkijs.EncryptedData({ schema: info.content });
      found.push(encrypted.encryptedContentInfo.contentEncryptionAlgorithm.algorithmId);
    } else if (info.contentType === pkijs.ContentInfo.DATA) {
      const contents = pkijs.SafeContents.fromBER((info.content as asn1js.OctetString).getValue());
      for (const bag of contents.safeBags) {
        if (bag.bagId === BAG.shroudedKey) found.push((bag.bagValue as pkijs.PKCS8ShroudedKeyBag).encryptionAlgorithm.algorithmId);
        if (bag.bagId === BAG.key) found.push("unprotected");
      }
    }
  }
  return found;
}

/** True when the file uses the legacy PBE schemes this webmail cannot open. */
export function usesLegacyEncryption(der: Uint8Array): boolean {
  return encryptionAlgorithms(der).some((oid) => oid.startsWith(LEGACY_PREFIX));
}

async function samePublicKey(certificate: pkijs.Certificate, keyInfo: pkijs.PrivateKeyInfo): Promise<boolean> {
  const algorithm = certificate.subjectPublicKeyInfo.algorithm.algorithmId;
  if (algorithm === "1.2.840.113549.1.1.1") {
    const privateKey = keyInfo.parsedKey as pkijs.RSAPrivateKey | undefined;
    const publicKey = certificate.subjectPublicKeyInfo.parsedKey as pkijs.RSAPublicKey | undefined;
    if (!privateKey || !publicKey) return false;
    return equalBytes(new Uint8Array(privateKey.modulus.valueBlock.valueHexView), new Uint8Array(publicKey.modulus.valueBlock.valueHexView));
  }
  try {
    // EC: let Web Crypto derive the public point from the private key.
    const key = await crypto.subtle.importKey("pkcs8", keyInfo.toSchema().toBER(false), { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
    const jwk = await crypto.subtle.exportKey("jwk", key);
    const pub = await crypto.subtle.importKey("spki", certificate.subjectPublicKeyInfo.toSchema().toBER(false), { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
    const pubJwk = await crypto.subtle.exportKey("jwk", pub);
    return jwk.x === pubJwk.x && jwk.y === pubJwk.y;
  } catch {
    return false;
  }
}

/**
 * Opens a PKCS #12 file. Throws `SmimeError` with `legacyEncryption`,
 * `wrongPassphrase`, `noKey` or `noCertificate`.
 */
export async function importPkcs12(der: Uint8Array, passphrase: string): Promise<SmimeIdentity> {
  const crypto_ = engine();
  if (usesLegacyEncryption(der)) throw new SmimeError("legacyEncryption");
  const pfx = pfxOf(der);
  const password = buffer(utf8(passphrase));
  try {
    await pfx.parseInternalValues({ password, checkIntegrity: true }, crypto_);
  } catch (error) {
    throw new SmimeError("wrongPassphrase", error instanceof Error ? error.message : String(error));
  }
  const safe = pfx.parsedValue?.authenticatedSafe;
  if (!safe) throw new SmimeError("notPkcs12");
  try {
    await safe.parseInternalValues({ safeContents: safe.safeContents.map(() => ({ password })) }, crypto_);
  } catch (error) {
    throw new SmimeError("wrongPassphrase", error instanceof Error ? error.message : String(error));
  }
  const keys: pkijs.PrivateKeyInfo[] = [];
  const certificates: pkijs.Certificate[] = [];
  for (const contents of safe.parsedValue?.safeContents ?? []) {
    for (const bag of contents.value.safeBags) {
      if (bag.bagId === BAG.shroudedKey) {
        const shrouded = bag.bagValue as pkijs.PKCS8ShroudedKeyBag;
        await (shrouded as unknown as { parseInternalValues: (params: { password: ArrayBuffer }, crypto: pkijs.ICryptoEngine) => Promise<void> }).parseInternalValues({ password }, crypto_);
        if (shrouded.parsedValue) keys.push(shrouded.parsedValue);
      } else if (bag.bagId === BAG.key) {
        keys.push(bag.bagValue as pkijs.PrivateKeyInfo);
      } else if (bag.bagId === BAG.cert) {
        const certBag = bag.bagValue as pkijs.CertBag;
        if (certBag.parsedValue instanceof pkijs.Certificate) certificates.push(certBag.parsedValue);
      }
    }
  }
  const key = keys[0];
  if (!key) throw new SmimeError("noKey");
  let own: pkijs.Certificate | undefined;
  for (const certificate of certificates) {
    if (await samePublicKey(certificate, key)) {
      own = certificate;
      break;
    }
  }
  if (!own) throw new SmimeError("noCertificate");
  return {
    certificate: certificateDer(own),
    chain: certificates.filter((certificate) => certificate !== own).map(certificateDer),
    privateKey: new Uint8Array(key.toSchema().toBER(false)),
  };
}

/** Writes a PKCS #12 file protected by `passphrase` (section 2.1). */
export async function exportPkcs12(identity: SmimeIdentity, passphrase: string, iterations = PKCS12_ITERATIONS): Promise<Uint8Array> {
  const crypto_ = engine();
  const password = buffer(utf8(passphrase));
  const pbes2 = { password, contentEncryptionAlgorithm: { name: "AES-CBC", length: 256 } as unknown as pkijs.ContentEncryptionAlgorithm, hmacHashAlgorithm: "SHA-256", iterationCount: iterations };
  const keyBag = new pkijs.PKCS8ShroudedKeyBag({ parsedValue: pkijs.PrivateKeyInfo.fromBER(buffer(identity.privateKey)) });
  await keyBag.makeInternalValues(pbes2, crypto_);
  const certBags = [identity.certificate, ...identity.chain].map(
    (der) => new pkijs.SafeBag({ bagId: BAG.cert, bagValue: new pkijs.CertBag({ parsedValue: parseCertificate(der) }) }),
  );
  const pfx = new pkijs.PFX({
    parsedValue: {
      integrityMode: 0,
      authenticatedSafe: new pkijs.AuthenticatedSafe({
        parsedValue: {
          safeContents: [
            { privacyMode: 1, value: new pkijs.SafeContents({ safeBags: certBags }) },
            { privacyMode: 0, value: new pkijs.SafeContents({ safeBags: [new pkijs.SafeBag({ bagId: BAG.shroudedKey, bagValue: keyBag })] }) },
          ],
        },
      }),
    },
  });
  await pfx.parsedValue!.authenticatedSafe!.makeInternalValues({ safeContents: [pbes2, {}] }, crypto_);
  await pfx.makeInternalValues({ password, iterations, pbkdf2HashAlgorithm: "SHA-256", hmacHashAlgorithm: "SHA-256" } as unknown as pkijs.MakeInternalValuesParams, crypto_);
  return new Uint8Array(pfx.toSchema().toBER(false));
}

/** Checks that every bag of a PKCS #12 is protected (what the server also checks for escrow). */
export function isProtectedPkcs12(der: Uint8Array): boolean {
  return !encryptionAlgorithms(der).includes("unprotected");
}
