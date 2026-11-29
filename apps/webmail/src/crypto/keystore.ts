/**
 * Secret keys kept in this browser (docs/crypto.md 2.2): IndexedDB database
 * `rustpost-crypto` of the origin, one record per key and account, holding
 * only the passphrase-protected bundle (the same as the escrow). Passphrases
 * and unlocked keys are never stored here. Without IndexedDB (private modes,
 * tests) the records live in memory for the tab.
 */
import type { KeyKind } from "./protocol.ts";

export interface StoredKey {
  account: string;
  fingerprint: string;
  kind: KeyKind;
  /** OpenPGP: protected transferable secret key. S/MIME: PKCS #12 DER. */
  data: Uint8Array;
  addedAt: number;
}

export interface KeyStorage {
  list(account: string): Promise<StoredKey[]>;
  get(account: string, fingerprint: string): Promise<StoredKey | null>;
  put(key: StoredKey): Promise<void>;
  remove(account: string, fingerprint: string): Promise<void>;
  clear(account: string): Promise<void>;
}

const DB = "rustpost-crypto";
const STORE = "keys";

export class MemoryKeyStorage implements KeyStorage {
  #keys = new Map<string, StoredKey>();
  #id = (account: string, fingerprint: string) => `${account}\n${fingerprint.toUpperCase()}`;
  async list(account: string) {
    return [...this.#keys.values()].filter((key) => key.account === account);
  }
  async get(account: string, fingerprint: string) {
    return this.#keys.get(this.#id(account, fingerprint)) ?? null;
  }
  async put(key: StoredKey) {
    this.#keys.set(this.#id(key.account, key.fingerprint), { ...key, fingerprint: key.fingerprint.toUpperCase() });
  }
  async remove(account: string, fingerprint: string) {
    this.#keys.delete(this.#id(account, fingerprint));
  }
  async clear(account: string) {
    for (const [id, key] of this.#keys) if (key.account === account) this.#keys.delete(id);
  }
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export class IndexedDbKeyStorage implements KeyStorage {
  #db: Promise<IDBDatabase> | null = null;

  #open(): Promise<IDBDatabase> {
    this.#db ??= new Promise((resolve, reject) => {
      const open = indexedDB.open(DB, 1);
      open.onupgradeneeded = () => {
        const store = open.result.createObjectStore(STORE, { keyPath: ["account", "fingerprint"] });
        store.createIndex("account", "account");
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    return this.#db;
  }

  async #store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.#open()).transaction(STORE, mode).objectStore(STORE);
  }

  async list(account: string): Promise<StoredKey[]> {
    return request((await this.#store("readonly")).index("account").getAll(account)) as Promise<StoredKey[]>;
  }

  async get(account: string, fingerprint: string): Promise<StoredKey | null> {
    return ((await request((await this.#store("readonly")).get([account, fingerprint.toUpperCase()]))) as StoredKey | undefined) ?? null;
  }

  async put(key: StoredKey): Promise<void> {
    await request((await this.#store("readwrite")).put({ ...key, fingerprint: key.fingerprint.toUpperCase() }));
  }

  async remove(account: string, fingerprint: string): Promise<void> {
    await request((await this.#store("readwrite")).delete([account, fingerprint.toUpperCase()]));
  }

  async clear(account: string): Promise<void> {
    for (const key of await this.list(account)) await this.remove(account, key.fingerprint);
  }
}

/** IndexedDB when the browser offers it, else memory. */
export function defaultKeyStorage(): KeyStorage {
  if (typeof indexedDB === "undefined") return new MemoryKeyStorage();
  const idb = new IndexedDbKeyStorage();
  const memory = new MemoryKeyStorage();
  // A browser that refuses IndexedDB (some private modes) falls back to memory for the tab.
  const safe = <T>(run: (storage: KeyStorage) => Promise<T>) => run(idb).catch(() => run(memory));
  return {
    list: (account) => safe((storage) => storage.list(account)),
    get: (account, fingerprint) => safe((storage) => storage.get(account, fingerprint)),
    put: (key) => safe((storage) => storage.put(key)),
    remove: (account, fingerprint) => safe((storage) => storage.remove(account, fingerprint)),
    clear: (account) => safe((storage) => storage.clear(account)),
  };
}
