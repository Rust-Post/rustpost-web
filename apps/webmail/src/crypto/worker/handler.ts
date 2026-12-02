/**
 * The crypto Worker's operations (docs/crypto.md 7.1). Holds the unlocked
 * keys and the idle timer; everything else it is handed per call. Runs inside
 * the Worker in the browser and in-process in unit tests.
 */
import type { PrivateKey } from "openpgp/lightweight";
import { CryptoError, type CryptoOps, type HostOps, type OpName, type ProtectedSecret, type UnlockStatus } from "../protocol.ts";
import type { SmimeIdentity } from "../smime/cms.ts";

type OpenpgpModule = typeof import("../openpgp/index.ts");
type CmsModule = typeof import("../smime/cms.ts");
type Pkcs12Module = typeof import("../smime/pkcs12.ts");
type ChainModule = typeof import("../smime/chain.ts");
type X509Module = typeof import("../smime/x509.ts");

let openpgpModule: Promise<OpenpgpModule> | null = null;
let smimeModules: Promise<{ cms: CmsModule; pkcs12: Pkcs12Module; chain: ChainModule; x509: X509Module }> | null = null;

/** OpenPGP.js and PKI.js load on first use (section 7.1). */
const pgp = () => (openpgpModule ??= import("../openpgp/index.ts"));
const smime = () =>
  (smimeModules ??= Promise.all([import("../smime/cms.ts"), import("../smime/pkcs12.ts"), import("../smime/chain.ts"), import("../smime/x509.ts")]).then(([cms, pkcs12, chain, x509]) => ({ cms, pkcs12, chain, x509 })));

export interface Host {
  call<M extends keyof HostOps>(method: M, args: HostOps[M]["args"]): Promise<HostOps[M]["result"]>;
  /** The lock state changed by itself (the idle timer). */
  status(status: UnlockStatus): void;
}

export interface HandlerOptions {
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Delay after five wrong passphrases in a row (section 7.4). */
  failureDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

type Unlocked = { kind: "openpgp"; key: PrivateKey } | { kind: "smime"; identity: SmimeIdentity };

function fail(code: string, message = code, keyIds?: string[]): never {
  throw new CryptoError({ code, message, keyIds });
}

export function createHandler(host: Host, options: HandlerOptions = {}) {
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const unlocked = new Map<string, Unlocked>();
  let minutes = 15;
  let timer: unknown = null;
  let locksAt: number | null = null;
  let failures = 0;

  const status = (): UnlockStatus => ({ unlocked: [...unlocked.keys()], locksAt });

  const lock = () => {
    unlocked.clear();
    if (timer !== null) clearTimer(timer);
    timer = null;
    locksAt = null;
  };

  /** Any use of an unlocked key restarts the idle period. */
  const touch = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    locksAt = null;
    if (unlocked.size === 0 || minutes === 0) return;
    locksAt = now() + minutes * 60_000;
    timer = setTimer(() => {
      lock();
      host.status(status());
    }, minutes * 60_000);
  };

  const pgpKey = (fingerprint: string): PrivateKey => {
    const entry = unlocked.get(fingerprint.toUpperCase());
    if (!entry || entry.kind !== "openpgp") fail("locked", "key is locked", [fingerprint]);
    touch();
    return entry.key;
  };

  const identity = (fingerprint: string): SmimeIdentity => {
    const entry = unlocked.get(fingerprint.toUpperCase());
    if (!entry || entry.kind !== "smime") fail("locked", "certificate is locked", [fingerprint]);
    touch();
    return entry.identity;
  };

  const readKeys = async (armored: string[]) => {
    const { readKeys: read } = await pgp();
    const keys = await Promise.all(armored.map((text) => read(text).catch(() => [])));
    return keys.flat();
  };

  const openSecret = async (secret: ProtectedSecret, passphrase: string): Promise<Unlocked | null> => {
    try {
      if (secret.kind === "openpgp") {
        const module = await pgp();
        let key = await module.unlock(secret.data, passphrase);
        if (secret.publicKey) {
          // The server's copy may carry a newer expiry or a revocation.
          try {
            key = await key.update(await module.readKey(secret.publicKey));
          } catch {
            // A public key that does not match is ignored.
          }
        }
        return { kind: "openpgp", key };
      }
      const { pkcs12 } = await smime();
      return { kind: "smime", identity: await pkcs12.importPkcs12(secret.data, passphrase) };
    } catch {
      return null;
    }
  };

  const ops: { [K in OpName]: (args: CryptoOps[K]["args"]) => Promise<CryptoOps[K]["result"]> } = {
    status: async () => status(),
    lock: async () => {
      lock();
      return status();
    },
    setUnlockMinutes: async ({ minutes: next }) => {
      minutes = next;
      touch();
      return status();
    },
    unlock: async ({ secrets, passphrase, minutes: next }) => {
      if (failures >= 5) await sleep(options.failureDelayMs ?? 5000);
      minutes = next;
      const done: string[] = [];
      const failed: string[] = [];
      // One passphrase is tried on every locked key, so keys sharing it open together.
      for (const secret of secrets) {
        const fingerprint = secret.fingerprint.toUpperCase();
        if (unlocked.has(fingerprint)) {
          done.push(fingerprint);
          continue;
        }
        const opened = await openSecret(secret, passphrase);
        if (opened) {
          unlocked.set(fingerprint, opened);
          done.push(fingerprint);
        } else {
          failed.push(fingerprint);
        }
      }
      const any = secrets.some((secret) => done.includes(secret.fingerprint.toUpperCase()));
      failures = any ? 0 : failures + 1;
      touch();
      return { unlocked: done, failed, status: status() };
    },

    generateOpenpgp: async (args) => {
      const generated = await (await pgp()).generateKey(args);
      return { secret: generated.secret, publicKey: generated.publicArmored, revocationCertificate: generated.revocationCertificate, info: generated.info };
    },
    inspectOpenpgp: async ({ data }) => {
      const module = await pgp();
      let keys;
      try {
        keys = await module.readKeys(data);
      } catch (error) {
        fail("invalidKey", error instanceof Error ? error.message : String(error));
      }
      return { keys: await Promise.all(keys.map(async (key) => ({ info: await module.inspectKey(key), publicKey: module.armorPublic(key) }))) };
    },
    importOpenpgpSecret: async ({ data, passphrase, newPassphrase, argon2 }) => {
      const module = await pgp();
      let key;
      try {
        key = await module.readPrivateKey(data);
      } catch {
        fail("notSecret");
      }
      let open = key;
      if (!key.isDecrypted()) {
        if (passphrase === null) fail("needsPassphrase");
        try {
          open = await module.unlock(key.write(), passphrase);
        } catch {
          fail("wrongPassphrase");
        }
      }
      const secret = await module.protect(open, newPassphrase, argon2);
      return { secret, publicKey: module.armorPublic(open), info: await module.inspectKey(open.toPublic()) };
    },
    exportOpenpgpSecret: async ({ secret, passphrase, filePassphrase }) => {
      const module = await pgp();
      let key;
      try {
        key = await module.unlock(secret.data, passphrase);
      } catch {
        fail("wrongPassphrase");
      }
      return { armored: await module.exportSecret(key, filePassphrase) };
    },
    extendOpenpgp: async ({ fingerprint, expiresIn }) => {
      const module = await pgp();
      const key = await module.extendExpiry(pgpKey(fingerprint), expiresIn);
      unlocked.set(fingerprint.toUpperCase(), { kind: "openpgp", key });
      return { publicKey: module.armorPublic(key), info: await module.inspectKey(key.toPublic()) };
    },
    revokeOpenpgp: async ({ fingerprint, reason }) => {
      const module = await pgp();
      const key = await module.revoke(pgpKey(fingerprint), reason);
      unlocked.set(fingerprint.toUpperCase(), { kind: "openpgp", key });
      return { publicKey: module.armorPublic(key), info: await module.inspectKey(key.toPublic()) };
    },
    applyRevocation: async ({ publicKey, revocationCertificate }) => {
      const module = await pgp();
      return { publicKey: module.armorPublic(await module.applyRevocation(await module.readKey(publicKey), revocationCertificate)) };
    },
    autocryptKeydata: async ({ publicKey, address }) => {
      const module = await pgp();
      return { keydata: await module.autocryptKeydata(await module.readKey(publicKey), address) };
    },
    signOpenpgp: async ({ data, fingerprint }) => (await pgp()).signDetached(data, pgpKey(fingerprint)),
    encryptOpenpgp: async ({ data, recipients, signWith }) => {
      const module = await pgp();
      const keys = await readKeys(recipients);
      if (keys.length === 0) fail("noRecipients");
      return { armored: await module.encrypt(data, keys, signWith ? pgpKey(signWith) : undefined) };
    },
    messageKeyIds: async ({ data }) => {
      try {
        return { keyIds: await (await pgp()).encryptionKeyIds(data) };
      } catch (error) {
        fail("malformed", error instanceof Error ? error.message : String(error));
      }
    },
    decryptOpenpgp: async ({ data, verificationKeys }) => {
      const module = await pgp();
      let keyIds: string[];
      try {
        keyIds = await module.encryptionKeyIds(data);
      } catch (error) {
        fail("malformed", error instanceof Error ? error.message : String(error));
      }
      const candidates = [...unlocked.values()].flatMap((entry) => (entry.kind === "openpgp" ? [entry.key] : []));
      const usable = candidates.filter((key) => key.getKeyIDs().some((id) => keyIds.includes(id.toHex().toUpperCase())));
      if (usable.length === 0) fail("locked", "no unlocked key opens this message", keyIds);
      touch();
      try {
        return await module.decrypt(data, usable, await readKeys(verificationKeys));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        fail(/decompressed|too large/i.test(message) ? "tooLarge" : "decryptFailed", message);
      }
    },
    verifyOpenpgp: async ({ data, signature, keys }) => {
      try {
        return { signatures: await (await pgp()).verifyDetached(data, signature, await readKeys(keys)) };
      } catch (error) {
        fail("malformed", error instanceof Error ? error.message : String(error));
      }
    },
    verifyCleartext: async ({ text, keys }) => {
      const module = await pgp();
      try {
        const result = await module.verifyCleartext(text, await readKeys(keys));
        return { ...result, signerIds: await module.cleartextSignerIds(text) };
      } catch (error) {
        fail("malformed", error instanceof Error ? error.message : String(error));
      }
    },

    importPkcs12: async ({ data, passphrase, newPassphrase, iterations }) => {
      const { pkcs12, x509 } = await smime();
      let opened: SmimeIdentity;
      try {
        opened = await pkcs12.importPkcs12(data, passphrase);
      } catch (error) {
        const code = (error as { code?: string }).code ?? "invalidKey";
        fail(code, error instanceof Error ? error.message : String(error));
      }
      return { pkcs12: await pkcs12.exportPkcs12(opened, newPassphrase, iterations), certificate: opened.certificate, chain: opened.chain, info: await x509.certificateInfo(opened.certificate) };
    },
    exportPkcs12: async ({ secret, passphrase, filePassphrase, iterations }) => {
      const { pkcs12 } = await smime();
      let opened: SmimeIdentity;
      try {
        opened = await pkcs12.importPkcs12(secret.data, passphrase);
      } catch {
        fail("wrongPassphrase");
      }
      return { pkcs12: await pkcs12.exportPkcs12(opened, filePassphrase, iterations) };
    },
    inspectCertificate: async ({ der }) => {
      const { x509 } = await smime();
      try {
        return { info: await x509.certificateInfo(der) };
      } catch (error) {
        fail("invalidKey", error instanceof Error ? error.message : String(error));
      }
    },
    signSmime: async ({ data, fingerprint }) => ({ p7s: await (await smime()).cms.signDetached(data, identity(fingerprint)) }),
    encryptSmime: async ({ data, recipients }) => ({ der: await (await smime()).cms.encryptEnveloped(data, recipients) }),
    smimeRecipients: async ({ der, certificates }) => {
      const { cms } = await smime();
      try {
        return { fingerprints: certificates.filter((certificate) => cms.isRecipient(der, certificate.der)).map((certificate) => certificate.fingerprint) };
      } catch (error) {
        fail("malformed", error instanceof Error ? error.message : String(error));
      }
    },
    decryptSmime: async ({ der }) => {
      const { cms } = await smime();
      const identities = [...unlocked.entries()].flatMap(([fingerprint, entry]) => (entry.kind === "smime" ? [{ fingerprint, identity: entry.identity }] : []));
      const match = identities.find((candidate) => {
        try {
          return cms.isRecipient(der, candidate.identity.certificate);
        } catch {
          return false;
        }
      });
      if (!match) fail("locked", "no unlocked certificate opens this message");
      touch();
      try {
        return { data: await cms.decryptEnveloped(der, match.identity) };
      } catch (error) {
        fail("decryptFailed", error instanceof Error ? error.message : String(error));
      }
    },
    verifySmime: async ({ der, content, anchors, intermediates }) => {
      const { cms, chain, x509 } = await smime();
      let signature;
      try {
        signature = await cms.verifySignedData(der, content ?? undefined);
      } catch (error) {
        fail("malformed", error instanceof Error ? error.message : String(error));
      }
      if (!signature.signer || signature.status !== "valid") return { signature, chain: null, signer: signature.signer ? await x509.certificateInfo(signature.signer) : null };
      const signer = await x509.certificateInfo(signature.signer);
      const result = await chain.validateChain({
        signer: signature.signer,
        intermediates: [...signature.certificates, ...intermediates],
        anchors,
        date: chain.validationDate(signature.signingTime, signer),
        fetch: (requests) => host.call("pkiFetch", requests),
      });
      return { signature, chain: result, signer };
    },
  };

  return {
    async handle(op: OpName, args: unknown): Promise<unknown> {
      // `op` comes from a message: only the table's own entries, never
      // inherited ones such as `constructor` or `__proto__`.
      const run: unknown = typeof op === "string" && Object.hasOwn(ops, op) ? ops[op] : undefined;
      if (typeof run !== "function") fail("unknownOperation", String(op));
      return (run as (value: unknown) => Promise<unknown>)(args);
    },
    lock,
  };
}

export type Handler = ReturnType<typeof createHandler>;
