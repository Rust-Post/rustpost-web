/**
 * The PKI.js crypto engine with our RSAES-PKCS1-v1_5 plugged in (docs/crypto.md
 * 2.1, risk 4). PKI.js asks the engine to import a key as "RSAES-PKCS1-v1_5"
 * and to encrypt or decrypt with it; Web Crypto refuses, so those three calls
 * are answered here and everything else goes to Web Crypto.
 *
 * The engine can also capture the content-encryption key PKI.js unwraps,
 * which lets `cms.ts` read AuthEnvelopedData (AES-GCM), a structure PKI.js
 * does not know, with PKI.js's own recipient handling.
 */
import * as pkijs from "pkijs";
import { decryptKeyTransport, encryptPkcs1, readPrivateKey, readPublicKey, type RsaPrivateKey, type RsaPublicKey } from "./rsa-pkcs1.ts";

const PKCS1 = "RSAES-PKCS1-V1_5";

interface Pkcs1Key {
  type: "public" | "private";
  algorithm: { name: "RSAES-PKCS1-v1_5" };
  extractable: boolean;
  usages: KeyUsage[];
  rsa: RsaPublicKey | RsaPrivateKey;
}

function nameOf(algorithm: unknown): string {
  if (typeof algorithm === "string") return algorithm.toUpperCase();
  if (algorithm && typeof algorithm === "object" && "name" in algorithm) return String((algorithm as { name: unknown }).name).toUpperCase();
  return "";
}

function bytesOf(data: BufferSource): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function isPkcs1Key(key: unknown): key is Pkcs1Key {
  return Boolean(key && typeof key === "object" && "rsa" in key);
}

export class RustPostEngine extends pkijs.CryptoEngine {
  /** Length of the content-encryption key the next RSA decryption must yield (RFC 3218). */
  expectedKeyLength = 32;
  /** When set, the raw content-encryption key PKI.js unwraps is kept here. */
  capture: { key: Uint8Array | null } | null = null;

  constructor() {
    super({ name: "rustpost", crypto: globalThis.crypto });
  }

  // One implementation for both overloads of the base class.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override async importKey(format: any, keyData: any, algorithm: any, extractable: boolean, keyUsages: any): Promise<CryptoKey> {
    if (nameOf(algorithm) === PKCS1 && (format === "spki" || format === "pkcs8")) {
      const der = bytesOf(keyData as BufferSource);
      const key: Pkcs1Key = {
        type: format === "spki" ? "public" : "private",
        algorithm: { name: "RSAES-PKCS1-v1_5" },
        extractable,
        usages: [...(keyUsages as Iterable<KeyUsage>)],
        rsa: format === "spki" ? readPublicKey(der) : readPrivateKey(der),
      };
      return key as unknown as CryptoKey;
    }
    const imported = await super.importKey(format, keyData, algorithm, extractable, keyUsages);
    if (this.capture && format === "raw" && /^AES-(CBC|GCM)$/.test(nameOf(algorithm)) && [...(keyUsages as Iterable<KeyUsage>)].includes("decrypt")) {
      this.capture.key = bytesOf(keyData as BufferSource).slice();
    }
    return imported;
  }

  override async unwrapKey(...args: Parameters<SubtleCrypto["unwrapKey"]>): Promise<CryptoKey> {
    const key = await super.unwrapKey(...args);
    if (this.capture && key.extractable && /^AES-(CBC|GCM)$/.test(nameOf(key.algorithm))) {
      this.capture.key = new Uint8Array(await this.exportKey("raw", key));
    }
    return key;
  }

  override async encrypt(...args: Parameters<SubtleCrypto["encrypt"]>): Promise<ArrayBuffer> {
    const [algorithm, key, data] = args;
    if (nameOf(algorithm) === PKCS1 && isPkcs1Key(key)) {
      const out = encryptPkcs1(key.rsa, bytesOf(data));
      return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
    }
    return super.encrypt(...args);
  }

  override async decrypt(...args: Parameters<SubtleCrypto["decrypt"]>): Promise<ArrayBuffer> {
    const [algorithm, key, data] = args;
    if (nameOf(algorithm) === PKCS1 && isPkcs1Key(key)) {
      if (key.type !== "private") throw new Error("not a private key");
      const out = decryptKeyTransport(key.rsa as RsaPrivateKey, bytesOf(data), this.expectedKeyLength);
      return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
    }
    return super.decrypt(...args);
  }
}

let shared: RustPostEngine | null = null;

/** The engine, also installed as PKI.js's global one (certificate parsing uses it). */
export function engine(): RustPostEngine {
  if (!shared) {
    shared = new RustPostEngine();
    pkijs.setEngine("rustpost", shared);
  }
  return shared;
}
