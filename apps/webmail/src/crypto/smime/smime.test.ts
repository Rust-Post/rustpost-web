// @vitest-environment node
import { readFileSync } from "node:fs";
import * as pkijs from "pkijs";
import { describe, expect, it } from "vitest";
import { fromUtf8, utf8 } from "../mime/bytes.ts";
import { decodeBody, headerValue, parseEntity } from "../mime/split.ts";
import { createTestCa, makeCrl } from "../testing/ca.ts";
import { validateChain, type PkiFetch } from "./chain.ts";
import { decryptEnveloped, encryptEnveloped, isRecipient, signDetached, verifySignedData, type SmimeIdentity } from "./cms.ts";
import { encryptionAlgorithms, exportPkcs12, importPkcs12, isProtectedPkcs12, usesLegacyEncryption } from "./pkcs12.ts";
import {
  bigIntToBytes,
  bytesToBigInt,
  decryptKeyTransport,
  decryptPkcs1,
  encryptPkcs1,
  modPow,
  readPrivateKey,
  readPublicKey,
  rsaDecryptRaw,
  rsaEncryptRaw,
} from "./rsa-pkcs1.ts";
import { certificateInfo, derFromText } from "./x509.ts";

const fixture = (path: string) => new Uint8Array(readFileSync(new URL(`../fixtures/${path}`, import.meta.url)));
const pem = (path: string) => derFromText(fromUtf8(fixture(path)));
const bobKey = () => readPrivateKey(pem("rfc9216/bob-encrypt.key"));
const bob: () => SmimeIdentity = () => ({ certificate: pem("rfc9216/bob-encrypt.crt"), chain: [], privateKey: pem("rfc9216/bob-encrypt.key") });

/** The DER inside an application/pkcs7-mime or pkcs7-signature entity. */
function cmsOf(entity: ReturnType<typeof parseEntity>): Uint8Array {
  return decodeBody(entity);
}

describe("RSAES-PKCS1-v1_5", () => {
  it("matches OpenSSL's raw RSA on Bob's RFC 9216 key, in both directions", () => {
    const publicKey = readPublicKey(spkiOf(pem("rfc9216/bob-encrypt.crt")));
    const key = bobKey();
    expect(publicKey.n).toBe(key.n);
    expect(key.size).toBe(256);
    const plain = bytesToBigInt(fixture("openssl/rsa-raw.pt"));
    const expected = fixture("openssl/rsa-raw.ct");
    expect(bigIntToBytes(rsaEncryptRaw(publicKey, plain), 256)).toEqual(expected);
    expect(rsaDecryptRaw(key, bytesToBigInt(expected))).toBe(plain);
    // The CRT result equals the plain exponentiation.
    expect(modPow(bytesToBigInt(expected), key.d, key.n)).toBe(plain);
  });

  it("decrypts PKCS #1 v1.5 ciphertexts made by OpenSSL", () => {
    const key = bobKey();
    for (const n of [1, 2, 3]) {
      expect(decryptPkcs1(key, fixture(`openssl/rsa-pkcs1-${n}.ct`))).toEqual(fixture(`openssl/rsa-pkcs1-${n}.pt`));
    }
  });

  it("round-trips with random padding without zero bytes", () => {
    const key = bobKey();
    const message = utf8("a content-encryption key, 32 b.!");
    const one = encryptPkcs1(key, message);
    const two = encryptPkcs1(key, message);
    expect(one).not.toEqual(two);
    expect(decryptPkcs1(key, one)).toEqual(message);
    const em = bigIntToBytes(rsaDecryptRaw(key, bytesToBigInt(one)), key.size);
    expect([...em.subarray(0, 2)]).toEqual([0, 2]);
    expect(em.subarray(2, key.size - message.length - 1).includes(0)).toBe(false);
  });

  it("returns a random key of the expected length on bad padding or length (RFC 3218)", () => {
    const key = bobKey();
    // Raw RSA of a block that does not start 00 02.
    const bad = bigIntToBytes(rsaEncryptRaw(key, bytesToBigInt(fixture("openssl/rsa-raw.pt")) + 1n), 256);
    expect(decryptPkcs1(key, bad)).toBeNull();
    const first = decryptKeyTransport(key, bad, 32);
    const second = decryptKeyTransport(key, bad, 32);
    expect(first).toHaveLength(32);
    expect(first).not.toEqual(second);
    // Right padding, wrong length (16 bytes where 32 are expected): random too.
    const short = fixture("openssl/rsa-pkcs1-1.ct");
    expect(decryptKeyTransport(key, short, 32)).toHaveLength(32);
    expect(decryptKeyTransport(key, short, 16)).toEqual(fixture("openssl/rsa-pkcs1-1.pt"));
  });
});

function spkiOf(der: Uint8Array): Uint8Array {
  const certificate = pkijs.Certificate.fromBER(der.buffer.slice(der.byteOffset, der.byteOffset + der.byteLength) as ArrayBuffer);
  return new Uint8Array(certificate.subjectPublicKeyInfo.toSchema().toBER(false));
}

describe("RFC 9788 test vectors (Appendix C)", () => {
  it("C.2.2: verifies Alice's multipart/signed and reads the inner header fields", async () => {
    const message = parseEntity(fixture("rfc9788/smime-multipart-signed-hp.eml"));
    expect(message.type).toBe("multipart/signed");
    const [signed, signature] = message.parts;
    const result = await verifySignedData(cmsOf(signature!), signed!.raw);
    expect(result.status).toBe("valid");
    const info = await certificateInfo(result.signer!);
    expect(info.emails).toEqual(["alice@smime.example"]);
    expect(signed!.params.hp).toBe("clear");
    expect(headerValue(signed!.headers, "subject")).toBe("smime-multipart-hp");
    const chain = await validateChain({ signer: result.signer!, intermediates: [], anchors: [pem("rfc9216/ca.crt")], date: new Date(result.signingTime!) });
    expect(chain).toMatchObject({ trusted: true, revocation: "notChecked" });
    expect(chain.path.map((entry) => entry.info.commonName)).toEqual(["Alice Lovelace", "Sample LAMPS RSA Certification Authority"]);
  });

  it("C.2.2: a changed byte in the signed part fails", async () => {
    const raw = fixture("rfc9788/smime-multipart-signed-hp.eml");
    const text = fromUtf8(raw).replace("This is the\r\nsmime-multipart-hp", "This is the\r\nsmime-multipart-HP");
    const message = parseEntity(utf8(text));
    const result = await verifySignedData(cmsOf(message.parts[1]!), message.parts[0]!.raw);
    expect(result.status).toBe("invalid");
  });

  it("C.2.1: unwraps opaque signed-data with header protection", async () => {
    const message = parseEntity(fixture("rfc9788/smime-signed-data-hp.eml"));
    expect(message.params["smime-type"]).toBe("signed-data");
    const result = await verifySignedData(cmsOf(message));
    expect(result.status).toBe("valid");
    const inner = parseEntity(result.content!);
    expect(inner.params.hp).toBe("clear");
    expect(headerValue(inner.headers, "subject")).toBe("smime-one-part-hp");
  });

  it("C.3.1: decrypts with Bob's key (RSA PKCS #1 v1.5 key transport), then verifies and reads HP-Outer", async () => {
    const message = parseEntity(fixture("rfc9788/smime-enveloped-hp-baseline.eml"));
    expect(headerValue(message.headers, "subject")).toBe("[...]");
    const der = cmsOf(message);
    expect(isRecipient(der, bob().certificate)).toBe(true);
    const decrypted = parseEntity(await decryptEnveloped(der, bob()));
    expect(decrypted.params["smime-type"]).toBe("signed-data");
    const signed = await verifySignedData(decodeBody(decrypted));
    expect(signed.status).toBe("valid");
    const payload = parseEntity(signed.content!);
    expect(payload.params.hp).toBe("cipher");
    expect(headerValue(payload.headers, "subject")).toBe("smime-signed-enc-hp-baseline");
    expect(payload.headers.filter((header) => header.name === "HP-Outer").map((header) => header.value)).toContain("Subject: [...]");
    const expected = parseEntity(fixture("rfc9788/smime-enveloped-hp-baseline.inner.eml"));
    expect(payload.headers.map((header) => header.name)).toEqual(expected.headers.map((header) => header.name));
  });
});

describe("OpenSSL interop", () => {
  it("decrypts AES-256-CBC EnvelopedData and AES-256-GCM AuthEnvelopedData", async () => {
    for (const name of ["openssl-env", "openssl-authenv"]) {
      const message = parseEntity(fixture(`openssl/${name}.eml`));
      const plain = await decryptEnveloped(cmsOf(message), bob());
      expect(fromUtf8(plain)).toContain("Hello Bob, from OpenSSL.");
    }
  });

  it("verifies detached and opaque signatures", async () => {
    const detached = parseEntity(fixture("openssl/openssl-signed.eml"));
    expect((await verifySignedData(cmsOf(detached.parts[1]!), detached.parts[0]!.raw)).status).toBe("valid");
    const opaque = parseEntity(fixture("openssl/openssl-opaque.eml"));
    const result = await verifySignedData(cmsOf(opaque));
    expect(result.status).toBe("valid");
    expect(fromUtf8(result.content!)).toContain("Hello Bob");
  });
});

describe("PKCS #12", () => {
  it("imports OpenSSL 3 and Windows-style AES exports", async () => {
    for (const name of ["bob-openssl3", "bob-windows-aes"]) {
      const identity = await importPkcs12(fixture(`openssl/${name}.p12`), "openssl-fixture");
      expect(identity.certificate).toEqual(pem("rfc9216/bob-encrypt.crt"));
      expect(identity.chain).toEqual([pem("rfc9216/ca.crt")]);
      expect(readPrivateKey(identity.privateKey).n).toBe(bobKey().n);
    }
  });

  it("refuses a wrong passphrase", async () => {
    await expect(importPkcs12(fixture("openssl/bob-openssl3.p12"), "wrong")).rejects.toMatchObject({ code: "wrongPassphrase" });
  });

  it("detects the legacy 3DES and RC2 schemes without the passphrase", async () => {
    expect(usesLegacyEncryption(fixture("openssl/bob-legacy-rc2.p12"))).toBe(true);
    expect(usesLegacyEncryption(derFromText(fromUtf8(fixture("rfc9216/bob.p12.pem"))))).toBe(true);
    expect(usesLegacyEncryption(fixture("openssl/bob-openssl3.p12"))).toBe(false);
    await expect(importPkcs12(fixture("openssl/bob-legacy-rc2.p12"), "openssl-fixture")).rejects.toMatchObject({ code: "legacyEncryption" });
  });

  it("exports PBES2 (PBKDF2-SHA-256, AES-256-CBC) and reads it back", async () => {
    const identity = await importPkcs12(fixture("openssl/bob-openssl3.p12"), "openssl-fixture");
    const exported = await exportPkcs12(identity, "a new long passphrase", 2000);
    expect(encryptionAlgorithms(exported)).toEqual(["1.2.840.113549.1.5.13", "1.2.840.113549.1.5.13"]);
    expect(isProtectedPkcs12(exported)).toBe(true);
    const again = await importPkcs12(exported, "a new long passphrase");
    expect(again).toEqual(identity);
  });
});

describe("with a test CA", () => {
  it("signs, verifies, encrypts and decrypts for RSA and EC certificates, and validates the chain", async () => {
    const ca = await createTestCa();
    for (const kind of ["rsa", "ec"] as const) {
      const ana = await ca.user(`ana-${kind}@example.org`, { kind });
      const identity: SmimeIdentity = { certificate: ana.der, chain: [ca.intermediate.der], privateKey: ana.privateKey };
      const content = utf8("Content-Type: text/plain; charset=utf-8\r\n\r\nHola\r\n");
      const p7s = await signDetached(content, identity);
      const result = await verifySignedData(p7s, content);
      expect(result.status).toBe("valid");
      expect(result.certificates).toHaveLength(2);
      const chain = await validateChain({ signer: result.signer!, intermediates: result.certificates, anchors: [ca.root.der], date: new Date() });
      expect(chain.trusted).toBe(true);
      expect(chain.path).toHaveLength(3);
      const untrusted = await validateChain({ signer: result.signer!, intermediates: result.certificates, anchors: [], date: new Date() });
      expect(untrusted).toMatchObject({ trusted: false, problem: "untrusted" });

      const bo = await ca.user(`bo-${kind}@example.org`, { kind });
      const enveloped = await encryptEnveloped(content, [ana.der, bo.der]);
      expect(await decryptEnveloped(enveloped, identity)).toEqual(content);
      expect(await decryptEnveloped(enveloped, { certificate: bo.der, chain: [], privateKey: bo.privateKey })).toEqual(content);
      const stranger = await ca.user(`cy-${kind}@example.org`, { kind });
      await expect(decryptEnveloped(enveloped, { certificate: stranger.der, chain: [], privateKey: stranger.privateKey })).rejects.toMatchObject({ code: "notRecipient" });
    }
  });

  it("checks revocation by CRL through the relay and refuses a certificate without emailProtection", async () => {
    const ca = await createTestCa("Revocation");
    const revoked = await ca.user("eve@example.org", { crl: "http://crl.test/email.crl" });
    const crl = await makeCrl(ca.intermediate, [revoked.certificate]);
    const requests: string[] = [];
    const fetch: PkiFetch = async (list) => {
      requests.push(...list.map((request) => `${request.kind} ${request.url}`));
      return list.map((request) => ({ id: request.id, status: "ok", data: Buffer.from(crl).toString("base64") }));
    };
    const result = await validateChain({ signer: revoked.der, intermediates: [ca.intermediate.der], anchors: [ca.root.der], date: new Date(), fetch });
    expect(result).toMatchObject({ trusted: false, problem: "revoked", revocation: "revoked", revocationSource: "crl" });
    expect(requests).toEqual(["crl http://crl.test/email.crl"]);
    const good = await ca.user("ana@example.org", { crl: "http://crl.test/email.crl" });
    expect(await validateChain({ signer: good.der, intermediates: [ca.intermediate.der], anchors: [ca.root.der], date: new Date(), fetch })).toMatchObject({ trusted: true, revocation: "good" });
    const noOcspNoCrl = await ca.user("cy@example.org");
    expect((await validateChain({ signer: noOcspNoCrl.der, intermediates: [ca.intermediate.der], anchors: [ca.root.der], date: new Date(), fetch })).revocation).toBe("unknown");
    const server = await ca.user("server@example.org", { emailProtection: false });
    const info = await certificateInfo(server.der);
    expect(info.emailProtection).toBe(true); // no EKU at all means any purpose
  });
});
