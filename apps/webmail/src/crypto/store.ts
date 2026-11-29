/**
 * The webmail's crypto state on the page (docs/crypto.md 5, 7.4): own keys,
 * settings, correspondents' keys, the keys kept in this browser, lookups,
 * and unlocking. Talks to the server through the JMAP client and to the
 * crypto Worker through `CryptoClient`; holds no key material itself.
 */
import {
  CRYPTO_CAPABILITY,
  MethodError,
  type CryptoAccountCapability,
  type CryptoKey,
  type CryptoSettings,
  type Id,
  type JmapClient,
  type KeyLookup,
  type KeyType,
  type PeerKey,
  type PeerKeySource,
  type Session,
  type SetError,
} from "@rustpost/jmap-client";
import { useSyncExternalStore } from "react";
import { cryptoClient, type CryptoClient } from "./client.ts";
import { defaultKeyStorage, type KeyStorage } from "./keystore.ts";
import { fromBase64, toBase64 } from "./mime/bytes.ts";
import type { Argon2Params, ProtectedSecret } from "./protocol.ts";
import { clearReadCache } from "./reading/cache.ts";

export const DEFAULT_SETTINGS: CryptoSettings = {
  id: "singleton",
  defaultType: "openpgp",
  signByDefault: false,
  encryptByDefault: false,
  autocryptSend: true,
  autocryptCollect: true,
  lookupWkd: true,
  lookupKeyserver: false,
  unlockMinutes: 15,
  smimeHideSubject: false,
};

const KEY_PROPERTIES = [
  "id", "type", "fingerprint", "publicKey", "chain", "hasSecretKeyOnServer", "addresses", "userIds", "algorithm", "version",
  "createdAt", "expiresAt", "revokedAt", "status", "canEncrypt", "canSign", "isDefault", "publish", "label",
] as const;

/** Re-read keys and settings when older than this (section 5.1). */
const STALE_MS = 5 * 60_000;
const LOOKUP_TTL_MS = 5 * 60_000;

export interface CryptoState {
  status: "idle" | "loading" | "ready" | "unavailable" | "error";
  capability: CryptoAccountCapability | null;
  keys: CryptoKey[];
  settings: CryptoSettings;
  /** Fingerprints of own keys whose secret part is in this browser. */
  browserKeys: string[];
  peers: PeerKey[];
  peersStatus: "idle" | "loading" | "ready" | "error";
  loadedAt: number;
}

export class CryptoSetError extends Error {
  readonly setError: SetError;
  constructor(setError: SetError) {
    super(setError.description ?? setError.type);
    this.name = "CryptoSetError";
    this.setError = setError;
  }
}

export function cryptoCapability(session: Session | null, accountId: Id): CryptoAccountCapability | null {
  if (!session?.capabilities[CRYPTO_CAPABILITY]) return null;
  return (session.accounts[accountId]?.accountCapabilities[CRYPTO_CAPABILITY] as CryptoAccountCapability | undefined) ?? null;
}

export interface CreateKeyOptions {
  name: string;
  emails: string[];
  /** Seconds; 0 never expires. */
  expiresIn: number;
  passphrase: string;
  escrow: boolean;
  argon2?: Argon2Params;
}

export class CryptoStore {
  readonly client: JmapClient;
  readonly accountId: Id;
  readonly crypto: CryptoClient;
  readonly keystore: KeyStorage;
  #state: CryptoState = {
    status: "idle",
    capability: null,
    keys: [],
    settings: DEFAULT_SETTINGS,
    browserKeys: [],
    peers: [],
    peersStatus: "idle",
    loadedAt: 0,
  };
  #listeners = new Set<() => void>();
  #loading: Promise<void> | null = null;
  #lookups = new Map<string, { at: number; remote: boolean; value: KeyLookup }>();
  #trust: Promise<Uint8Array[]> | null = null;
  /** Tests lower the Argon2 cost; production uses the design's parameters. */
  argon2: Argon2Params | undefined;

  constructor(client: JmapClient, accountId: Id, crypto: CryptoClient = cryptoClient(), keystore: KeyStorage = defaultKeyStorage()) {
    this.client = client;
    this.accountId = accountId;
    this.crypto = crypto;
    this.keystore = keystore;
    // Decrypted messages are forgotten whenever the keys are locked (section 7.3).
    crypto.subscribe(() => {
      if (crypto.getStatus().unlocked.length === 0) clearReadCache();
    });
    crypto.setHost({
      pkiFetch: async (requests) => {
        const response = await this.client.call("CryptoPki/fetch", { accountId: this.accountId, requests });
        return response.list.map((result) => ({ id: result.id, status: result.status, data: result.data }));
      },
    });
  }

  getState = (): CryptoState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(patch: Partial<CryptoState>) {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  /** Keys, settings and the browser's keys; once, or again when stale. */
  load(force = false): Promise<void> {
    if (this.#loading) return this.#loading;
    const fresh = this.#state.status === "ready" && Date.now() - this.#state.loadedAt < STALE_MS;
    if (fresh && !force) return Promise.resolve();
    this.#loading = this.#load().finally(() => {
      this.#loading = null;
    });
    return this.#loading;
  }

  async #load(): Promise<void> {
    if (this.#state.status === "idle") this.#set({ status: "loading" });
    try {
      const session = await this.client.session();
      const capability = cryptoCapability(session, this.accountId);
      if (!capability) {
        this.#set({ status: "unavailable", capability: null });
        return;
      }
      const batch = this.client.batch();
      const keys = batch.call("CryptoKey/get", { accountId: this.accountId, ids: null, properties: [...KEY_PROPERTIES] });
      const settings = batch.call("CryptoSettings/get", { accountId: this.accountId, ids: ["singleton"] });
      const result = await batch.send();
      const browser = await this.keystore.list(this.accountId);
      this.#set({
        status: "ready",
        capability,
        keys: result.get(keys).list,
        settings: result.get(settings).list[0] ?? DEFAULT_SETTINGS,
        browserKeys: browser.map((key) => key.fingerprint),
        loadedAt: Date.now(),
      });
      void this.crypto.call("setUnlockMinutes", { minutes: this.#state.settings.unlockMinutes }).catch(() => {});
    } catch (error) {
      this.#set({ status: this.#state.status === "ready" ? "ready" : "error" });
      throw error;
    }
  }

  ownKeys(type?: KeyType): CryptoKey[] {
    return this.#state.keys.filter((key) => !type || key.type === type);
  }

  defaultKey(type: KeyType): CryptoKey | undefined {
    const keys = this.ownKeys(type).filter((key) => key.status === "active");
    return keys.find((key) => key.isDefault) ?? keys[0];
  }

  /** Whether the key's secret part can be used here: in this browser or as a server copy. */
  usable(key: CryptoKey): boolean {
    return this.#state.browserKeys.includes(key.fingerprint.toUpperCase()) || key.hasSecretKeyOnServer;
  }

  isUnlocked(fingerprint: string): boolean {
    return this.crypto.getStatus().unlocked.includes(fingerprint.toUpperCase());
  }

  // Keys -----------------------------------------------------------------------

  async #createKey(object: Record<string, unknown>): Promise<CryptoKey> {
    const response = await this.client.call("CryptoKey/set", { accountId: this.accountId, create: { k1: object } });
    const created = response.created?.k1;
    if (!created) throw new CryptoSetError(response.notCreated?.k1 ?? { type: "serverFail" });
    await this.load(true);
    return this.#state.keys.find((key) => key.id === created.id) ?? (created as CryptoKey);
  }

  async #updateKey(id: Id, patch: Record<string, unknown>): Promise<void> {
    const response = await this.client.call("CryptoKey/set", { accountId: this.accountId, update: { [id]: patch } });
    const error = response.notUpdated?.[id];
    if (error) throw new CryptoSetError(error);
    await this.load(true);
  }

  async #keepInBrowser(fingerprint: string, kind: KeyType, data: Uint8Array) {
    await this.keystore.put({ account: this.accountId, fingerprint, kind, data, addedAt: Date.now() });
    this.#set({ browserKeys: [...new Set([...this.#state.browserKeys, fingerprint.toUpperCase()])] });
  }

  /** Generates a v4 Ed25519 + Cv25519 key, stores it here (and on the server when asked). */
  async createOpenpgpKey(options: CreateKeyOptions): Promise<{ key: CryptoKey; revocationCertificate: string; secret: Uint8Array }> {
    const generated = await this.crypto.call("generateOpenpgp", {
      name: options.name,
      emails: options.emails,
      expiresIn: options.expiresIn,
      passphrase: options.passphrase,
      argon2: options.argon2 ?? this.argon2,
    });
    const key = await this.#createKey({
      type: "openpgp",
      publicKey: generated.publicKey,
      publish: true,
      ...(options.escrow ? { secretKey: toBase64(generated.secret) } : {}),
    });
    await this.#keepInBrowser(key.fingerprint, "openpgp", generated.secret);
    return { key, revocationCertificate: generated.revocationCertificate, secret: generated.secret };
  }

  /** A secret key from a file, protected again under `newPassphrase` for storage. */
  async importOpenpgpKey(data: Uint8Array | string, passphrase: string | null, newPassphrase: string, escrow: boolean): Promise<CryptoKey> {
    const imported = await this.crypto.call("importOpenpgpSecret", { data, passphrase, newPassphrase, argon2: this.argon2 });
    const existing = this.#state.keys.find((key) => key.fingerprint === imported.info.fingerprint);
    let key: CryptoKey;
    if (existing) {
      // The backup of a key the server knows: this browser gets its secret part.
      key = existing;
      if (escrow && !existing.hasSecretKeyOnServer) await this.#updateKey(existing.id, { secretKey: toBase64(imported.secret) });
    } else {
      key = await this.#createKey({ type: "openpgp", publicKey: imported.publicKey, publish: true, ...(escrow ? { secretKey: toBase64(imported.secret) } : {}) });
    }
    await this.#keepInBrowser(key.fingerprint, "openpgp", imported.secret);
    return key;
  }

  async importPkcs12(data: Uint8Array, passphrase: string, newPassphrase: string, escrow: boolean): Promise<CryptoKey> {
    const imported = await this.crypto.call("importPkcs12", { data, passphrase, newPassphrase });
    const key = await this.#createKey({
      type: "smime",
      publicKey: toBase64(imported.certificate),
      chain: imported.chain.map(toBase64),
      publish: true,
      ...(escrow ? { secretKey: toBase64(imported.pkcs12) } : {}),
    });
    await this.#keepInBrowser(key.fingerprint, "smime", imported.pkcs12);
    return key;
  }

  setDefault(key: CryptoKey): Promise<void> {
    return this.#updateKey(key.id, { isDefault: true });
  }

  setPublish(key: CryptoKey, publish: boolean): Promise<void> {
    return this.#updateKey(key.id, { publish });
  }

  setLabel(key: CryptoKey, label: string): Promise<void> {
    return this.#updateKey(key.id, { label });
  }

  /** Keeps a copy of the protected secret on the server, or removes it. */
  async setEscrow(key: CryptoKey, on: boolean): Promise<void> {
    if (!on) return this.#updateKey(key.id, { secretKey: null });
    const stored = await this.keystore.get(this.accountId, key.fingerprint);
    if (!stored) throw new Error("not in this browser");
    return this.#updateKey(key.id, { secretKey: toBase64(stored.data) });
  }

  /** Removes the key from the server and from this browser. */
  async deleteKey(key: CryptoKey): Promise<void> {
    const response = await this.client.call("CryptoKey/set", { accountId: this.accountId, destroy: [key.id] });
    const error = response.notDestroyed?.[key.id];
    if (error) throw new CryptoSetError(error);
    await this.keystore.remove(this.accountId, key.fingerprint);
    this.#set({ browserKeys: this.#state.browserKeys.filter((fingerprint) => fingerprint !== key.fingerprint.toUpperCase()) });
    await this.load(true);
  }

  /** Whether a copy of the secret part exists besides this browser (for the double confirmation). */
  hasOtherCopy(key: CryptoKey): boolean {
    return key.hasSecretKeyOnServer;
  }

  async revoke(key: CryptoKey, reason: "compromised" | "superseded" | "retired"): Promise<void> {
    const revoked = await this.crypto.call("revokeOpenpgp", { fingerprint: key.fingerprint, reason });
    await this.#updateKey(key.id, { publicKey: revoked.publicKey });
  }

  async extend(key: CryptoKey, years: number): Promise<void> {
    const extended = await this.crypto.call("extendOpenpgp", { fingerprint: key.fingerprint, expiresIn: Math.round((Date.now() - new Date(key.createdAt ?? Date.now()).getTime()) / 1000) + years * 365 * 86400 });
    await this.#updateKey(key.id, { publicKey: extended.publicKey });
  }

  /** The protected secret: from this browser, else the server copy (kept here from then on). */
  async secretFor(key: CryptoKey): Promise<ProtectedSecret | null> {
    const stored = await this.keystore.get(this.accountId, key.fingerprint);
    if (stored) return { fingerprint: key.fingerprint, kind: key.type, data: stored.data, publicKey: key.type === "openpgp" ? key.publicKey : undefined };
    if (!key.hasSecretKeyOnServer) return null;
    const response = await this.client.call("CryptoKey/get", { accountId: this.accountId, ids: [key.id], properties: ["id", "secretKey"] });
    const secret = response.list[0]?.secretKey;
    if (!secret) return null;
    return { fingerprint: key.fingerprint, kind: key.type, data: fromBase64(secret), publicKey: key.type === "openpgp" ? key.publicKey : undefined };
  }

  /**
   * Tries the passphrase on every locked own key (or the given ones). Keys
   * that opened from a server copy are kept in this browser afterwards.
   */
  async unlock(passphrase: string, fingerprints?: string[], minutes: number = this.#state.settings.unlockMinutes): Promise<{ unlocked: string[]; failed: string[] }> {
    const wanted = this.#state.keys.filter((key) => key.status !== "revoked" && (!fingerprints || fingerprints.includes(key.fingerprint.toUpperCase())) && !this.isUnlocked(key.fingerprint));
    const secrets: ProtectedSecret[] = [];
    const fromServer = new Set<string>();
    for (const key of wanted) {
      const inBrowser = this.#state.browserKeys.includes(key.fingerprint.toUpperCase());
      const secret = await this.secretFor(key);
      if (!secret) continue;
      if (!inBrowser) fromServer.add(secret.fingerprint.toUpperCase());
      secrets.push(secret);
    }
    const result = await this.crypto.call("unlock", { secrets, passphrase, minutes });
    for (const secret of secrets) {
      if (fromServer.has(secret.fingerprint.toUpperCase()) && result.unlocked.includes(secret.fingerprint.toUpperCase())) {
        await this.#keepInBrowser(secret.fingerprint, secret.kind, secret.data);
      }
    }
    this.#set({});
    return { unlocked: result.unlocked, failed: result.failed };
  }

  async lock(): Promise<void> {
    await this.crypto.lock();
    this.#set({});
  }

  async removeBrowserKeys(): Promise<void> {
    await this.crypto.lock();
    await this.keystore.clear(this.accountId);
    this.#set({ browserKeys: [] });
  }

  async exportSecret(key: CryptoKey, passphrase: string, filePassphrase: string): Promise<Uint8Array | string> {
    const secret = await this.secretFor(key);
    if (!secret) throw new Error("no secret here");
    if (key.type === "openpgp") return (await this.crypto.call("exportOpenpgpSecret", { secret, passphrase, filePassphrase })).armored;
    return (await this.crypto.call("exportPkcs12", { secret, passphrase, filePassphrase })).pkcs12;
  }

  // Settings -------------------------------------------------------------------

  async updateSettings(patch: Partial<CryptoSettings>): Promise<void> {
    const previous = this.#state.settings;
    this.#set({ settings: { ...previous, ...patch } });
    try {
      const response = await this.client.call("CryptoSettings/set", { accountId: this.accountId, update: { singleton: patch } });
      const error = response.notUpdated?.singleton;
      if (error) throw new CryptoSetError(error);
      if (patch.unlockMinutes !== undefined) await this.crypto.call("setUnlockMinutes", { minutes: patch.unlockMinutes });
      if (patch.lookupWkd !== undefined || patch.lookupKeyserver !== undefined) this.#lookups.clear();
    } catch (error) {
      this.#set({ settings: previous });
      throw error;
    }
  }

  // Correspondents' keys ---------------------------------------------------------

  async loadPeers(): Promise<void> {
    this.#set({ peersStatus: this.#state.peersStatus === "ready" ? "ready" : "loading" });
    try {
      const response = await this.client.call("PeerKey/get", { accountId: this.accountId, ids: null });
      this.#set({ peers: response.list.sort((a, b) => a.email.localeCompare(b.email)), peersStatus: "ready" });
    } catch (error) {
      this.#set({ peersStatus: "error" });
      throw error;
    }
  }

  /** Stores or updates a peer key (an existing fingerprint for that email is updated). */
  async savePeer(object: { type: KeyType; email: string; publicKey: string; chain?: string[]; source: Exclude<PeerKeySource, "autocrypt">; verified?: boolean }): Promise<Id> {
    const response = await this.client.call("PeerKey/set", { accountId: this.accountId, create: { p1: { chain: [], verified: false, ...object, email: object.email.toLowerCase() } } });
    const created = response.created?.p1;
    if (!created) throw new CryptoSetError(response.notCreated?.p1 ?? { type: "serverFail" });
    this.#lookups.delete(object.email.toLowerCase());
    if (this.#state.peersStatus !== "idle") await this.loadPeers();
    return created.id;
  }

  async verifyPeer(id: Id, verified = true): Promise<void> {
    const response = await this.client.call("PeerKey/set", { accountId: this.accountId, update: { [id]: { verified } } });
    const error = response.notUpdated?.[id];
    if (error) throw new CryptoSetError(error);
    this.#lookups.clear();
    await this.loadPeers();
  }

  async deletePeer(id: Id): Promise<void> {
    const response = await this.client.call("PeerKey/set", { accountId: this.accountId, destroy: [id] });
    const error = response.notDestroyed?.[id];
    if (error) throw new CryptoSetError(error);
    this.#lookups.clear();
    await this.loadPeers();
  }

  // Lookups --------------------------------------------------------------------

  /** `KeyLookup/get`, cached per address; `remote: false` is the cheap typing-speed variant. */
  async lookup(addresses: string[], remote: boolean, types?: KeyType[]): Promise<Map<string, KeyLookup>> {
    const out = new Map<string, KeyLookup>();
    const wanted: string[] = [];
    for (const raw of addresses) {
      const address = raw.trim().toLowerCase();
      const cached = this.#lookups.get(address);
      if (cached && Date.now() - cached.at < LOOKUP_TTL_MS && (cached.remote || !remote)) out.set(address, cached.value);
      else if (!wanted.includes(address)) wanted.push(address);
    }
    const max = this.#state.capability?.maxLookupAddresses ?? 50;
    for (let i = 0; i < wanted.length; i += max) {
      const chunk = wanted.slice(i, i + max);
      const response = await this.client.call("KeyLookup/get", { accountId: this.accountId, addresses: chunk, remote, ...(types ? { types } : {}) });
      for (const entry of response.list) {
        const address = (entry.address ?? "").toLowerCase();
        out.set(address, entry);
        this.#lookups.set(address, { at: Date.now(), remote, value: entry });
      }
    }
    return out;
  }

  async lookupFingerprints(fingerprints: string[]): Promise<KeyLookup[]> {
    if (fingerprints.length === 0) return [];
    try {
      const response = await this.client.call("KeyLookup/get", { accountId: this.accountId, fingerprints: fingerprints.slice(0, 10).map((fp) => fp.toUpperCase()) });
      return response.list;
    } catch (error) {
      if (error instanceof MethodError) return [];
      throw error;
    }
  }

  forgetLookups(): void {
    this.#lookups.clear();
  }

  /** S/MIME trust anchors: the shipped Mozilla email roots and the administrator's roots. */
  trustAnchors(): Promise<Uint8Array[]> {
    this.#trust ??= (async () => {
      const [shipped, admin] = await Promise.all([
        import("./smime/roots.ts").then((module) => module.shippedRoots()).catch(() => [] as Uint8Array[]),
        this.client.call("CryptoTrust/get", { accountId: this.accountId }).then((response) => response.list.map((root) => fromBase64(root.der))).catch(() => [] as Uint8Array[]),
      ]);
      return [...shipped, ...admin];
    })();
    return this.#trust;
  }
}

const stores = new Map<string, CryptoStore>();

export function getCryptoStore(client: JmapClient, accountId: Id): CryptoStore {
  const id = accountId;
  let store = stores.get(id);
  if (!store || store.client !== client) {
    store = new CryptoStore(client, accountId);
    stores.set(id, store);
  }
  return store;
}

/** Sign-out, session expiry and tests: forget everything and lock the Worker. */
export function resetCryptoStores(): void {
  for (const store of stores.values()) void store.crypto.lock().catch(() => {});
  stores.clear();
  cryptoClient().reset();
}

export function useCryptoState<T>(store: CryptoStore, select: (state: CryptoState) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.getState()), () => select(store.getState()));
}

export function useUnlockStatus(store: CryptoStore) {
  return useSyncExternalStore(store.crypto.subscribe, store.crypto.getStatus, store.crypto.getStatus);
}
