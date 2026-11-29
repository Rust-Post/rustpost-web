/**
 * RSAES-PKCS1-v1_5 (RFC 8017 §7.2), which browsers' Web Crypto does not
 * offer and which most S/MIME correspondents use for key transport
 * (docs/crypto.md 2.1). RSA with BigInt and the Chinese Remainder Theorem.
 *
 * Decryption applies the RFC 3218 §2.3.2 countermeasure through
 * `decryptKeyTransport`: a bad padding or a wrong length yields a random
 * content-encryption key, so a failure only shows when the content does not
 * decrypt, and nobody learns which check failed. The arithmetic is not
 * constant-time; section 8.2 explains why that is acceptable in a browser.
 */
import * as asn1js from "asn1js";
import { buffer } from "../mime/bytes.ts";

export interface RsaPublicKey {
  n: bigint;
  e: bigint;
  /** Modulus length in bytes. */
  size: number;
}

export interface RsaPrivateKey extends RsaPublicKey {
  d: bigint;
  p: bigint;
  q: bigint;
  dp: bigint;
  dq: bigint;
  qinv: bigint;
}

export const RSA_ENCRYPTION_OID = "1.2.840.113549.1.1.1";

export function bytesToBigInt(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

export function bigIntToBytes(value: bigint, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let rest = value;
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  if (rest !== 0n) throw new Error("integer too large");
  return out;
}

export function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  if (modulus === 1n) return 0n;
  let result = 1n;
  let b = ((base % modulus) + modulus) % modulus;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    e >>= 1n;
    b = (b * b) % modulus;
  }
  return result;
}

function byteLength(n: bigint): number {
  return Math.ceil(n.toString(16).length / 2);
}

function integers(block: asn1js.AsnType, count: number): bigint[] {
  if (!(block instanceof asn1js.Sequence)) throw new Error("expected a SEQUENCE");
  const values = block.valueBlock.value;
  if (values.length < count) throw new Error("too few integers");
  return values.slice(0, count).map((value) => {
    if (!(value instanceof asn1js.Integer)) throw new Error("expected an INTEGER");
    return bytesToBigInt(value.valueBlock.valueHexView);
  });
}

function parse(der: Uint8Array): asn1js.AsnType {
  const parsed = asn1js.fromBER(buffer(der));
  if (parsed.offset === -1) throw new Error("bad DER");
  return parsed.result;
}

/** RSAPublicKey (RFC 8017 A.1.1) or a SubjectPublicKeyInfo holding one. */
export function readPublicKey(der: Uint8Array): RsaPublicKey {
  const root = parse(der);
  if (root instanceof asn1js.Sequence && root.valueBlock.value[1] instanceof asn1js.BitString) {
    const bits = root.valueBlock.value[1] as asn1js.BitString;
    return readPublicKey(new Uint8Array(bits.valueBlock.valueHexView));
  }
  const [n, e] = integers(root, 2) as [bigint, bigint];
  return { n, e, size: byteLength(n) };
}

/** RSAPrivateKey (RFC 8017 A.1.2) or a PKCS #8 PrivateKeyInfo holding one. */
export function readPrivateKey(der: Uint8Array): RsaPrivateKey {
  const root = parse(der);
  if (root instanceof asn1js.Sequence && root.valueBlock.value[2] instanceof asn1js.OctetString) {
    const octets = root.valueBlock.value[2] as asn1js.OctetString;
    return readPrivateKey(new Uint8Array(octets.valueBlock.valueHexView));
  }
  const [, n, e, d, p, q, dp, dq, qinv] = integers(root, 9) as bigint[];
  return { n: n!, e: e!, d: d!, p: p!, q: q!, dp: dp!, dq: dq!, qinv: qinv!, size: byteLength(n!) };
}

/** c = m^e mod n (RFC 8017 §5.1.1). */
export function rsaEncryptRaw(key: RsaPublicKey, message: bigint): bigint {
  if (message < 0n || message >= key.n) throw new Error("message representative out of range");
  return modPow(message, key.e, key.n);
}

/** m = c^d mod n with the CRT (RFC 8017 §5.1.2, 2.b). */
export function rsaDecryptRaw(key: RsaPrivateKey, ciphertext: bigint): bigint {
  if (ciphertext < 0n || ciphertext >= key.n) throw new Error("ciphertext representative out of range");
  const m1 = modPow(ciphertext, key.dp, key.p);
  const m2 = modPow(ciphertext, key.dq, key.q);
  let h = ((m1 - m2) * key.qinv) % key.p;
  if (h < 0n) h += key.p;
  return m2 + h * key.q;
}

export type RandomBytes = (length: number) => Uint8Array;

const cryptoRandom: RandomBytes = (length) => crypto.getRandomValues(new Uint8Array(length));

/** RSAES-PKCS1-V1_5-ENCRYPT (RFC 8017 §7.2.1). */
export function encryptPkcs1(key: RsaPublicKey, message: Uint8Array, random: RandomBytes = cryptoRandom): Uint8Array {
  const k = key.size;
  if (message.length > k - 11) throw new Error("message too long");
  const ps = new Uint8Array(k - message.length - 3);
  let filled = 0;
  while (filled < ps.length) {
    for (const byte of random(ps.length - filled)) {
      if (byte !== 0 && filled < ps.length) ps[filled++] = byte;
    }
  }
  const em = new Uint8Array(k);
  em[0] = 0x00;
  em[1] = 0x02;
  em.set(ps, 2);
  em[2 + ps.length] = 0x00;
  em.set(message, 3 + ps.length);
  return bigIntToBytes(rsaEncryptRaw(key, bytesToBigInt(em)), k);
}

/** RSAES-PKCS1-V1_5-DECRYPT (RFC 8017 §7.2.2); null on any decoding error. */
export function decryptPkcs1(key: RsaPrivateKey, ciphertext: Uint8Array): Uint8Array | null {
  const k = key.size;
  if (ciphertext.length !== k || k < 11) return null;
  let em: Uint8Array;
  try {
    em = bigIntToBytes(rsaDecryptRaw(key, bytesToBigInt(ciphertext)), k);
  } catch {
    return null;
  }
  // Walk the whole block whatever it holds, so the checks do not stop early.
  let bad = (em[0]! !== 0x00 ? 1 : 0) | (em[1]! !== 0x02 ? 1 : 0);
  let separator = 0;
  for (let i = 2; i < k; i++) {
    const isZero = em[i] === 0 ? 1 : 0;
    if (isZero && separator === 0) separator = i;
  }
  bad |= separator === 0 || separator < 10 ? 1 : 0;
  return bad ? null : em.slice(separator + 1);
}

/**
 * Key transport with the RFC 3218 countermeasure: the content-encryption key
 * when the padding is right and its length is `expectedLength`, otherwise
 * random bytes of that length.
 */
export function decryptKeyTransport(key: RsaPrivateKey, ciphertext: Uint8Array, expectedLength: number, random: RandomBytes = cryptoRandom): Uint8Array {
  const fallback = random(expectedLength);
  const decoded = decryptPkcs1(key, ciphertext);
  return decoded && decoded.length === expectedLength ? decoded : fallback;
}
