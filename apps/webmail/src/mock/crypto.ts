import type { CryptoKey, CryptoSettings, Email, EmailSecurity, KeyCandidate, KeyLookup, KeyStatus, PeerKey } from "@rustpost/jmap-client";
import { fromBase64, toBase64, utf8 } from "../crypto/mime/bytes.ts";
import { buildPayload, buildPgpEncrypted, buildPgpSigned, buildSmimeSigned, type MessageFields } from "../crypto/mime/build.ts";
import * as pgp from "../crypto/openpgp/index.ts";
import { signDetached as smimeSign } from "../crypto/smime/cms.ts";
import { isProtectedPkcs12 } from "../crypto/smime/pkcs12.ts";
import { certificateInfo, type CertificateInfo } from "../crypto/smime/x509.ts";
import { createTestCa } from "../crypto/testing/ca.ts";
import { ANA } from "./calendarData.ts";
import { ACCOUNT_ID, ME } from "./data.ts";

/**
 * The crypto half of the mock server: every method of section 5 of
 * docs/crypto.md, answered from memory, a fake WKD with two remote keys, a
 * fake keys.openpgp.org, and sample protected messages generated with
 * OpenPGP.js and PKI.js on first use, so the mock exercises real decryption
 * and verification. The demo user's key is on the "server" as escrow,
 * protected with `DEMO_KEY_PASSPHRASE`.
 */

export const CRYPTO = "https://rustpost.org/ns/jmap/crypto";
export const DEMO_KEY_PASSPHRASE = "demo passphrase";

type Json = Record<string, unknown>;
type SetError = { type: string; description?: string; properties?: string[]; existingId?: string };

class Failure extends Error {
  readonly error: SetError;
  constructor(error: SetError) {
    super(error.type);
    this.error = error;
  }
}

const fail = (type: string, properties?: string[], description?: string, extra: Partial<SetError> = {}): never => {
  throw new Failure({ type, ...(properties ? { properties } : {}), ...(description ? { description } : {}), ...extra });
};

const MAX_KEYS = 20;
const MAX_KEY_SIZE = 262_144;

export interface MockCryptoPolicy {
  mayEscrow: boolean;
  mayLookupExternal: boolean;
  mayUseKeyserver: boolean;
}

export interface MockCryptoOptions {
  now: () => number;
  ownAddresses: () => string[];
  /** Raw bytes of the sample messages go into the server's blob store. */
  storeBlob: (id: string, data: Uint8Array, type: string) => void;
  policy?: Partial<MockCryptoPolicy>;
  /** Start without the demo user's key (for key creation flows). */
  noDemoKey?: boolean;
  /** Lower Argon2 cost for unit tests. */
  argon2?: pgp.Argon2Params;
}

interface StoredKey extends CryptoKey {
  secretKeyData: string | null;
  createdOrder: number;
}

interface Person {
  name: string;
  email: string;
}

const BO: Person = { name: "Bo Ek", email: "bo@remote.test" };
const CY: Person = { name: "Cy Nakamura", email: "cy@remote.test" };
const DANA: Person = { name: "Dana Ruiz", email: "dana@keys.test" };
const MARTA: Person = { name: "Marta Soler", email: "marta@partner.test" };
const LOCAL_ANA: Person = { name: ANA.name, email: ANA.login };

interface Sample {
  id: string;
  from: Person;
  subject: string;
  outerSubject: string;
  security: EmailSecurity;
  ago: number;
  text: string;
  unread?: boolean;
}

/** About four weeks back, below the messages other specs and screenshots use. */
const OLD = 26 * 24 * 60;

const SAMPLES: Sample[] = [
  {
    id: "Ecr1x1",
    from: LOCAL_ANA,
    subject: "Salary review — confidential",
    outerSubject: "[...]",
    security: "pgp-encrypted",
    ago: OLD + 35,
    text: "Hi,\n\nthe salary review for the platform team is attached as agreed. Please keep it to yourself until Friday.\n\nAna",
    unread: true,
  },
  { id: "Ecr2x2", from: BO, subject: "Signed release notes 4.2", outerSubject: "Signed release notes 4.2", security: "pgp-signed", ago: OLD + 160, text: "Release 4.2 is out. Checksums are in the notes.\n\nBo" },
  { id: "Ecr3x3", from: CY, subject: "Bank details for the invoice", outerSubject: "Bank details for the invoice", security: "pgp-signed", ago: OLD + 260, text: "Please pay invoice 2026-118 to the account below.\n\nCy" },
  { id: "Ecr4x4", from: BO, subject: "Door code for the lab", outerSubject: "[...]", security: "pgp-encrypted", ago: OLD + 600, text: "The new door code is 4711.\n\nBo" },
  { id: "Ecr5x5", from: MARTA, subject: "Contract countersigned", outerSubject: "Contract countersigned", security: "smime-signed", ago: OLD + 900, text: "Hello,\n\nthe countersigned contract is on its way by post.\n\nMarta Soler\nPartner Legal" },
  { id: "Ecr6x6", from: BO, subject: "Inline signed note", outerSubject: "Inline signed note", security: "pgp-inline-signed", ago: OLD + 1500, text: "This note is signed inline." },
];

const isoAgo = (now: number, minutes: number) => {
  const date = new Date(now - minutes * 60_000);
  date.setSeconds(0, 0);
  return date.toISOString();
};

/** Metadata of the sample messages, known before the bytes exist. */
export function cryptoSampleEmails(now: number, inbox: string): Email[] {
  return SAMPLES.map((sample): Email => {
    const encrypted = sample.security === "pgp-encrypted";
    const text = encrypted ? "" : sample.text;
    return {
      id: sample.id,
      blobId: `M${sample.id}`,
      threadId: `T${sample.id}`,
      mailboxIds: { [inbox]: true },
      keywords: sample.unread ? {} : { $seen: true as const },
      size: 2400,
      receivedAt: isoAgo(now, sample.ago),
      messageId: [`${sample.id}@mock.invalid`],
      inReplyTo: null,
      references: null,
      sender: null,
      from: [{ name: sample.from.name, email: sample.from.email }],
      to: [{ name: ME.name, email: ME.email }],
      cc: null,
      bcc: null,
      replyTo: null,
      subject: sample.outerSubject,
      sentAt: isoAgo(now, sample.ago),
      hasAttachment: false,
      preview: encrypted ? "" : text.replace(/\s+/g, " ").slice(0, 256),
      textBody: encrypted ? [] : [{ partId: "1", blobId: `${sample.id}-1`, size: text.length, name: null, type: "text/plain", charset: "utf-8", disposition: null, cid: null }],
      htmlBody: encrypted ? [] : [{ partId: "1", blobId: `${sample.id}-1`, size: text.length, name: null, type: "text/plain", charset: "utf-8", disposition: null, cid: null }],
      attachments: [],
      bodyValues: encrypted ? ({} as Email["bodyValues"]) : { "1": { value: text, isEncodingProblem: false, isTruncated: false } },
      security: sample.security,
    };
  });
}

interface PgpPerson extends Person {
  key: pgp.PgpPrivateKey;
  publicKey: string;
}

interface Seed {
  demoSecret: Uint8Array | null;
  demoPublic: string | null;
  ana: PgpPerson;
  bo: PgpPerson;
  cy: PgpPerson;
  dana: PgpPerson;
  marta: { certificate: Uint8Array; chain: Uint8Array[] };
}

export class MockCrypto {
  readonly #options: MockCryptoOptions;
  #keys: StoredKey[] = [];
  #peers: PeerKey[] = [];
  #settings: CryptoSettings = {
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
  #policy: MockCryptoPolicy;
  #state = 1;
  #counter = 0;
  #seed: Promise<Seed> | null = null;
  #info = new Map<string, Promise<pgp.PgpKeyInfo[]>>();
  /** Every KeyLookup/get, for tests. */
  readonly lookups: Json[] = [];

  constructor(options: MockCryptoOptions) {
    this.#options = options;
    this.#policy = { mayEscrow: true, mayLookupExternal: true, mayUseKeyserver: true, ...options.policy };
  }

  handles(name: string): boolean {
    return /^(CryptoKey|PeerKey|KeyLookup|CryptoSettings|CryptoPki|CryptoTrust)\//.test(name);
  }

  sessionCapability(): Json {
    return {};
  }

  accountCapability(): Json {
    const domains = [...new Set(this.#options.ownAddresses().map((address) => address.split("@")[1]!))];
    return { openpgp: true, smime: true, ...this.#policy, wkdDomains: domains, maxKeys: MAX_KEYS, maxKeySize: MAX_KEY_SIZE, maxPeerKeys: 5000, maxLookupAddresses: 50 };
  }

  get keys(): readonly CryptoKey[] {
    return this.#keys;
  }

  get peers(): readonly PeerKey[] {
    return this.#peers;
  }

  /** Generates keys and sample messages once. */
  ready(): Promise<Seed> {
    this.#seed ??= this.#makeSeed();
    return this.#seed;
  }

  async #person(person: Person, date: Date): Promise<PgpPerson> {
    const generated = await pgp.generateKey({ name: person.name, emails: [person.email], expiresIn: 3 * 365 * 86400, passphrase: "x", argon2: { passes: 1, parallelism: 1, memoryExponent: 10 }, date });
    const key = await pgp.unlock(generated.secret, "x");
    return { ...person, key, publicKey: generated.publicArmored };
  }

  async #makeSeed(): Promise<Seed> {
    const now = this.#options.now();
    const date = new Date(now - 200 * 86400_000);
    const [ana, bo, cy, dana] = await Promise.all([this.#person(LOCAL_ANA, date), this.#person(BO, date), this.#person(CY, date), this.#person(DANA, date)]);
    let demoSecret: Uint8Array | null = null;
    let demoPublic: string | null = null;
    let demoKey: pgp.PgpPrivateKey | null = null;
    if (!this.#options.noDemoKey) {
      const generated = await pgp.generateKey({ name: ME.name ?? "Demo User", emails: [ME.email], expiresIn: 3 * 365 * 86400, passphrase: DEMO_KEY_PASSPHRASE, argon2: this.#options.argon2, date });
      demoSecret = generated.secret;
      demoPublic = generated.publicArmored;
      demoKey = await pgp.unlock(generated.secret, DEMO_KEY_PASSPHRASE);
      await this.#addKey({ type: "openpgp", publicKey: demoPublic, secretKey: toBase64(demoSecret), isDefault: true, publish: true });
    }
    // S/MIME: a partner's certificate from a CA nobody trusts here.
    const ca = await createTestCa("Partner Legal");
    const marta = await ca.user(MARTA.email, { kind: "ec" });
    const seed: Seed = { demoSecret, demoPublic, ana, bo, cy, dana, marta: { certificate: marta.der, chain: [ca.intermediate.der] } };
    for (const sample of SAMPLES) {
      const raw = await this.#sampleRaw(sample, seed, demoKey, { certificate: marta.der, chain: [ca.intermediate.der], privateKey: marta.privateKey });
      this.#options.storeBlob(`M${sample.id}`, raw, "message/rfc822");
    }
    return seed;
  }

  async #sampleRaw(sample: Sample, seed: Seed, demoKey: pgp.PgpPrivateKey | null, marta: { certificate: Uint8Array; chain: Uint8Array[]; privateKey: Uint8Array }): Promise<Uint8Array> {
    const now = this.#options.now();
    const fields: MessageFields = {
      from: { name: sample.from.name, email: sample.from.email },
      to: [{ name: ME.name, email: ME.email }],
      cc: [],
      bcc: [],
      replyTo: [],
      subject: sample.subject,
      date: new Date(isoAgo(now, sample.ago)),
      messageId: `<${sample.id}@mock.invalid>`,
      inReplyTo: null,
      references: null,
    };
    const html = `<!DOCTYPE html><html><body>${sample.text.split("\n\n").map((paragraph) => `<p>${paragraph.replace(/\n/g, "<br>")}</p>`).join("")}</body></html>`;
    const body = { text: sample.text, html, attachments: [] };
    const signer = sample.from.email === BO.email ? seed.bo : sample.from.email === CY.email ? seed.cy : seed.ana;
    if (sample.security === "pgp-inline-signed") {
      const openpgp = await import("openpgp/lightweight");
      const signed = await openpgp.sign({ message: await openpgp.createCleartextMessage({ text: `${sample.text}\n` }), signingKeys: signer.key });
      const lines = [
        `From: ${sample.from.name} <${sample.from.email}>`,
        `To: ${ME.name} <${ME.email}>`,
        `Subject: ${sample.subject}`,
        `Date: ${new Date(isoAgo(now, sample.ago)).toUTCString().replace("GMT", "+0000")}`,
        `Message-ID: <${sample.id}@mock.invalid>`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Text above the signed block is not protected.",
        "",
        signed.replace(/\r?\n/g, "\r\n").trimEnd(),
        "",
      ];
      return utf8(lines.join("\r\n"));
    }
    if (sample.security === "smime-signed") {
      const payload = buildPayload(fields, body, { hp: "clear" });
      const p7s = await smimeSign(payload, marta);
      return buildSmimeSigned(fields, payload, p7s);
    }
    if (sample.security === "pgp-signed") {
      const payload = buildPayload(fields, body, { hp: "clear" });
      const signature = await pgp.signDetached(payload, signer.key);
      const raw = buildPgpSigned(fields, payload, signature);
      if (sample.from.email !== CY.email) return raw;
      // Changed in transit: the account number in the signed part no longer matches.
      const text = Array.from(raw, (byte) => String.fromCharCode(byte)).join("").replace("Please pay invoice 2026-118", "Please pay invoice 2026-119");
      return Uint8Array.from(text, (char) => char.charCodeAt(0));
    }
    // Encrypted to the demo user (and the sender): signed by Ana, not signed by Bo.
    const payload = buildPayload(fields, body, { hp: "cipher", outerSubject: "[...]" });
    const recipients = [signer.key.toPublic(), ...(demoKey ? [demoKey.toPublic()] : [])];
    const armored = await pgp.encrypt(payload, recipients, sample.from.email === LOCAL_ANA.email ? signer.key : undefined);
    return buildPgpEncrypted({ ...fields }, armored, { subject: "[...]" });
  }

  // Inspection -------------------------------------------------------------------

  #inspectPgp(publicKey: string): Promise<pgp.PgpKeyInfo[]> {
    let found = this.#info.get(publicKey);
    if (!found) {
      found = (async () => {
        const data = publicKey.includes("-----BEGIN") ? publicKey : fromBase64(publicKey);
        const keys = await pgp.readKeys(data);
        return Promise.all(keys.map((key) => pgp.inspectKey(key)));
      })();
      this.#info.set(publicKey, found);
    }
    return found;
  }

  #statusOf(info: { revoked: boolean; expiresAt: string | null }): KeyStatus {
    if (info.revoked) return "revoked";
    if (info.expiresAt && new Date(info.expiresAt).getTime() < this.#options.now()) return "expired";
    return "active";
  }

  async #describe(type: "openpgp" | "smime", publicKey: string): Promise<{ fingerprint: string; emails: string[]; userIds: string[]; algorithm: string; version: number; createdAt: string; expiresAt: string | null; revokedAt: string | null; status: KeyStatus; canEncrypt: boolean; canSign: boolean; isPrivate: boolean; info?: CertificateInfo }> {
    if (type === "openpgp") {
      let infos: pgp.PgpKeyInfo[];
      try {
        infos = await this.#inspectPgp(publicKey);
      } catch {
        return fail("invalidProperties", ["publicKey"], "crypto.invalidKey");
      }
      const info = infos[0];
      if (!info) return fail("invalidProperties", ["publicKey"], "crypto.invalidKey");
      const status = this.#statusOf(info);
      return { ...info, revokedAt: info.revoked ? new Date(this.#options.now()).toISOString() : null, status };
    }
    let info: CertificateInfo;
    try {
      info = await certificateInfo(fromBase64(publicKey));
    } catch {
      return fail("invalidProperties", ["publicKey"], "crypto.invalidKey");
    }
    const status: KeyStatus = new Date(info.notAfter).getTime() < this.#options.now() ? "expired" : "active";
    return {
      fingerprint: info.fingerprint,
      emails: info.emails,
      userIds: [info.subject],
      algorithm: info.algorithm,
      version: 3,
      createdAt: info.notBefore,
      expiresAt: info.notAfter,
      revokedAt: null,
      status,
      canEncrypt: info.canEncrypt,
      canSign: info.canSign,
      isPrivate: false,
      info,
    };
  }

  // Methods ----------------------------------------------------------------------

  async call(name: string, args: Json): Promise<[string, Json][]> {
    if (args.accountId !== ACCOUNT_ID) throw new Error("accountNotFound");
    await this.ready();
    switch (name) {
      case "CryptoKey/get": {
        const ids = args.ids as string[] | null | undefined;
        const properties = args.properties as string[] | undefined;
        const list = this.#keys
          .filter((key) => !ids || ids.includes(key.id))
          .map((key) => {
            const { secretKeyData, createdOrder, ...rest } = key;
            void createdOrder;
            const object: Json = { ...rest, status: key.status };
            if (properties?.includes("secretKey")) object.secretKey = secretKeyData;
            return properties ? Object.fromEntries(Object.entries(object).filter(([property]) => properties.includes(property))) : object;
          });
        return [[name, { accountId: ACCOUNT_ID, state: `k${this.#state}`, list, notFound: (ids ?? []).filter((id) => !this.#keys.some((key) => key.id === id)) }]];
      }
      case "CryptoKey/set":
        return [[name, await this.#keySet(args)]];
      case "PeerKey/get": {
        const ids = args.ids as string[] | null | undefined;
        return [[name, { accountId: ACCOUNT_ID, state: `p${this.#state}`, list: this.#peers.filter((peer) => !ids || ids.includes(peer.id)), notFound: (ids ?? []).filter((id) => !this.#peers.some((peer) => peer.id === id)) }]];
      }
      case "PeerKey/query": {
        const filter = (args.filter ?? {}) as { email?: string; text?: string };
        const sort = ((args.sort ?? [{ property: "email" }]) as { property: string; isAscending?: boolean }[])[0];
        let list = this.#peers.filter((peer) => (!filter.email || peer.email === filter.email.toLowerCase()) && (!filter.text || `${peer.email} ${peer.userIds.join(" ")}`.toLowerCase().includes(filter.text.toLowerCase())));
        list = [...list].sort((a, b) => (sort?.property === "lastSeenAt" ? a.lastSeenAt.localeCompare(b.lastSeenAt) : a.email.localeCompare(b.email)) * (sort?.isAscending === false ? -1 : 1));
        return [[name, { accountId: ACCOUNT_ID, queryState: `p${this.#state}`, canCalculateChanges: false, position: 0, ids: list.map((peer) => peer.id), total: list.length }]];
      }
      case "PeerKey/set":
        return [[name, await this.#peerSet(args)]];
      case "KeyLookup/get":
        this.lookups.push(args);
        return [[name, await this.#lookup(args)]];
      case "CryptoSettings/get":
        return [[name, { accountId: ACCOUNT_ID, state: `c${this.#state}`, list: [this.#settings], notFound: [] }]];
      case "CryptoSettings/set":
        return [[name, this.#settingsSet(args)]];
      case "CryptoPki/fetch": {
        const requests = (args.requests ?? []) as { id: string }[];
        if (requests.length > 10) throw new Error("requestTooLarge");
        return [[name, { accountId: ACCOUNT_ID, list: requests.map((request) => ({ id: request.id, status: "error", contentType: null, data: null })) }]];
      }
      case "CryptoTrust/get":
        return [[name, { accountId: ACCOUNT_ID, state: "1", list: [] }]];
      case "CryptoKey/changes":
      case "PeerKey/changes":
      case "CryptoSettings/changes":
        throw new Error("cannotCalculateChanges");
      default:
        throw new Error("unknownMethod");
    }
  }

  #nextId(prefix: string) {
    return `${prefix}${++this.#counter}`;
  }

  #respond(oldState: number, results: Partial<Record<"created" | "updated" | "destroyed" | "notCreated" | "notUpdated" | "notDestroyed", unknown>>, prefix: string): Json {
    return { accountId: ACCOUNT_ID, oldState: `${prefix}${oldState}`, newState: `${prefix}${this.#state}`, created: null, updated: null, destroyed: null, notCreated: null, notUpdated: null, notDestroyed: null, ...results };
  }

  async #checkSecret(type: "openpgp" | "smime", secretKey: unknown, fingerprint: string): Promise<string | null> {
    if (secretKey === null || secretKey === undefined) return null;
    if (!this.#policy.mayEscrow) fail("forbidden", ["secretKey"], "crypto.escrowDisabled");
    if (typeof secretKey !== "string") fail("invalidProperties", ["secretKey"], "crypto.invalidKey");
    const data = fromBase64(secretKey as string);
    if (data.length > MAX_KEY_SIZE) fail("tooLarge", ["secretKey"]);
    if (type === "openpgp") {
      let key: pgp.PgpKey;
      try {
        key = await pgp.readKey(data);
      } catch {
        return fail("invalidProperties", ["secretKey"], "crypto.invalidKey");
      }
      if (!key.isPrivate()) fail("invalidProperties", ["secretKey"], "crypto.invalidKey");
      if (key.getFingerprint().toUpperCase() !== fingerprint) fail("invalidProperties", ["secretKey"], "crypto.fingerprintMismatch");
      if (!(await pgp.inspectKey(key)).isProtected) fail("invalidProperties", ["secretKey"], "crypto.unprotectedSecret");
    } else if (!isProtectedPkcs12(data)) {
      fail("invalidProperties", ["secretKey"], "crypto.unprotectedSecret");
    }
    return secretKey as string;
  }

  async #addKey(object: Json): Promise<StoredKey> {
    const type = object.type;
    if (type !== "openpgp" && type !== "smime") return fail("invalidProperties", ["type"]);
    if (typeof object.publicKey !== "string") return fail("invalidProperties", ["publicKey"]);
    if (object.publicKey.length > MAX_KEY_SIZE) fail("tooLarge", ["publicKey"]);
    if (this.#keys.length >= MAX_KEYS) fail("overQuota");
    if (type === "openpgp" && /PRIVATE KEY BLOCK/.test(object.publicKey)) fail("invalidProperties", ["publicKey"], "crypto.secretInPublic");
    const facts = await this.#describe(type, object.publicKey);
    if (facts.isPrivate) fail("invalidProperties", ["publicKey"], "crypto.secretInPublic");
    if (type === "smime" && facts.info && !facts.info.emailProtection) fail("invalidProperties", ["publicKey"], "crypto.notEmailCert");
    const own = this.#options.ownAddresses().map((address) => address.toLowerCase());
    const addresses = facts.emails.filter((email) => own.includes(email));
    if (addresses.length === 0) fail("invalidProperties", ["publicKey"], "crypto.noOwnAddress");
    if (!facts.canEncrypt) fail("invalidProperties", ["publicKey"], "crypto.cannotEncrypt");
    const existing = this.#keys.find((key) => key.type === type && key.fingerprint === facts.fingerprint);
    if (existing) fail("alreadyExists", undefined, undefined, { existingId: existing.id });
    const secretKeyData = await this.#checkSecret(type, object.secretKey, facts.fingerprint);
    const first = !this.#keys.some((key) => key.type === type);
    const isDefault = first || object.isDefault === true;
    if (isDefault) this.#keys = this.#keys.map((key) => (key.type === type ? { ...key, isDefault: false } : key));
    const now = new Date(this.#options.now()).toISOString();
    const key: StoredKey = {
      id: this.#nextId("W"),
      type,
      fingerprint: facts.fingerprint,
      publicKey: type === "openpgp" && !object.publicKey.includes("-----BEGIN") ? pgp.armorPublic(await pgp.readKey(fromBase64(object.publicKey))) : object.publicKey,
      chain: Array.isArray(object.chain) ? (object.chain as string[]) : [],
      hasSecretKeyOnServer: secretKeyData !== null,
      addresses,
      userIds: facts.userIds,
      algorithm: facts.algorithm,
      version: facts.version,
      createdAt: facts.createdAt ?? now,
      expiresAt: facts.expiresAt,
      revokedAt: facts.revokedAt,
      status: facts.status,
      canEncrypt: facts.canEncrypt,
      canSign: facts.canSign,
      isDefault,
      publish: object.publish !== false,
      label: typeof object.label === "string" ? object.label.slice(0, 100) : "",
      secretKeyData,
      createdOrder: this.#counter,
    };
    this.#keys.push(key);
    this.#state++;
    return key;
  }

  async #keySet(args: Json): Promise<Json> {
    const old = this.#state;
    const created: Json = {};
    const notCreated: Json = {};
    const updated: Json = {};
    const notUpdated: Json = {};
    const destroyed: string[] = [];
    const notDestroyed: Json = {};
    for (const [creationId, object] of Object.entries((args.create ?? {}) as Record<string, Json>)) {
      try {
        const key = await this.#addKey(object);
        const { secretKeyData, createdOrder, publicKey, chain, ...rest } = key;
        void [secretKeyData, createdOrder, publicKey, chain];
        created[creationId] = rest;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        notCreated[creationId] = error.error;
      }
    }
    for (const [id, patch] of Object.entries((args.update ?? {}) as Record<string, Json>)) {
      try {
        const key = this.#keys.find((candidate) => candidate.id === id) ?? fail("notFound");
        let next: StoredKey = { ...key };
        for (const [property, value] of Object.entries(patch)) {
          if (property === "publicKey") {
            if (typeof value !== "string") fail("invalidProperties", ["publicKey"]);
            const facts = await this.#describe(key.type, value as string);
            if (facts.fingerprint !== key.fingerprint) fail("invalidProperties", ["publicKey"], "crypto.fingerprintMismatch");
            next = { ...next, publicKey: value as string, userIds: facts.userIds, expiresAt: facts.expiresAt, revokedAt: facts.revokedAt, status: facts.status, canEncrypt: facts.canEncrypt, canSign: facts.canSign };
          } else if (property === "secretKey") {
            const data = await this.#checkSecret(key.type, value, key.fingerprint);
            next = { ...next, secretKeyData: data, hasSecretKeyOnServer: data !== null };
          } else if (property === "isDefault") {
            if (value === true) this.#keys = this.#keys.map((candidate) => (candidate.type === key.type ? { ...candidate, isDefault: candidate.id === id } : candidate));
            next = { ...(this.#keys.find((candidate) => candidate.id === id) ?? next), ...Object.fromEntries(Object.entries(next).filter(([name]) => name !== "isDefault")), isDefault: value === true || next.isDefault };
          } else if (property === "publish") {
            next = { ...next, publish: value === true };
          } else if (property === "label") {
            if (typeof value !== "string" || value.length > 100) fail("invalidProperties", ["label"]);
            next = { ...next, label: value as string };
          } else {
            fail("invalidProperties", [property]);
          }
        }
        this.#keys = this.#keys.map((candidate) => (candidate.id === id ? next : candidate));
        updated[id] = null;
        this.#state++;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        notUpdated[id] = error.error;
      }
    }
    for (const id of (args.destroy ?? []) as string[]) {
      const key = this.#keys.find((candidate) => candidate.id === id);
      if (!key) {
        notDestroyed[id] = { type: "notFound" };
        continue;
      }
      this.#keys = this.#keys.filter((candidate) => candidate.id !== id);
      if (key.isDefault) {
        const next = this.#keys.filter((candidate) => candidate.type === key.type && candidate.status === "active").sort((a, b) => b.createdOrder - a.createdOrder)[0];
        if (next) this.#keys = this.#keys.map((candidate) => (candidate.id === next.id ? { ...candidate, isDefault: true } : candidate));
      }
      destroyed.push(id);
      this.#state++;
    }
    const nonEmpty = (value: Json) => (Object.keys(value).length > 0 ? value : null);
    return this.#respond(old, { created: nonEmpty(created), notCreated: nonEmpty(notCreated), updated: nonEmpty(updated), notUpdated: nonEmpty(notUpdated), destroyed: destroyed.length ? destroyed : null, notDestroyed: nonEmpty(notDestroyed) }, "k");
  }

  async #peerSet(args: Json): Promise<Json> {
    const old = this.#state;
    const created: Json = {};
    const notCreated: Json = {};
    const updated: Json = {};
    const notUpdated: Json = {};
    const destroyed: string[] = [];
    const notDestroyed: Json = {};
    for (const [creationId, object] of Object.entries((args.create ?? {}) as Record<string, Json>)) {
      try {
        const type = object.type;
        if (type !== "openpgp" && type !== "smime") fail("invalidProperties", ["type"]);
        if (typeof object.email !== "string" || !object.email.includes("@")) fail("invalidProperties", ["email"]);
        if (!["import", "smime", "lookup"].includes(String(object.source ?? "import"))) fail("invalidProperties", ["source"]);
        if (typeof object.publicKey !== "string") fail("invalidProperties", ["publicKey"]);
        const email = (object.email as string).toLowerCase();
        const facts = await this.#describe(type as "openpgp" | "smime", object.publicKey as string);
        if (facts.isPrivate) fail("invalidProperties", ["publicKey"], "crypto.secretInPublic");
        if (!facts.emails.includes(email)) fail("invalidProperties", ["email"], "crypto.noUserIdForEmail");
        const now = new Date(this.#options.now()).toISOString();
        const existing = this.#peers.find((peer) => peer.type === type && peer.email === email && peer.fingerprint === facts.fingerprint);
        const peer: PeerKey = {
          id: existing?.id ?? this.#nextId("Z"),
          type: type as "openpgp" | "smime",
          email,
          fingerprint: facts.fingerprint,
          publicKey: object.publicKey as string,
          chain: Array.isArray(object.chain) ? (object.chain as string[]) : [],
          source: (object.source as PeerKey["source"]) ?? "import",
          verified: object.verified === true || Boolean(existing?.verified),
          userIds: facts.userIds,
          algorithm: facts.algorithm,
          version: facts.version,
          createdAt: facts.createdAt,
          expiresAt: facts.expiresAt,
          revokedAt: facts.revokedAt,
          status: facts.status,
          canEncrypt: facts.canEncrypt,
          canSign: facts.canSign,
          autocrypt: null,
          firstSeenAt: existing?.firstSeenAt ?? now,
          lastSeenAt: now,
        };
        this.#peers = existing ? this.#peers.map((candidate) => (candidate.id === existing.id ? peer : candidate)) : [...this.#peers, peer];
        created[creationId] = { id: peer.id, fingerprint: peer.fingerprint, userIds: peer.userIds, status: peer.status };
        this.#state++;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        notCreated[creationId] = error.error;
      }
    }
    for (const [id, patch] of Object.entries((args.update ?? {}) as Record<string, Json>)) {
      const peer = this.#peers.find((candidate) => candidate.id === id);
      if (!peer) {
        notUpdated[id] = { type: "notFound" };
        continue;
      }
      const unknown = Object.keys(patch).filter((property) => property !== "verified");
      if (unknown.length > 0 || typeof patch.verified !== "boolean") {
        notUpdated[id] = { type: "invalidProperties", properties: unknown.length ? unknown : ["verified"] };
        continue;
      }
      this.#peers = this.#peers.map((candidate) => (candidate.id === id ? { ...candidate, verified: patch.verified as boolean } : candidate));
      updated[id] = null;
      this.#state++;
    }
    for (const id of (args.destroy ?? []) as string[]) {
      if (!this.#peers.some((peer) => peer.id === id)) {
        notDestroyed[id] = { type: "notFound" };
        continue;
      }
      this.#peers = this.#peers.filter((peer) => peer.id !== id);
      destroyed.push(id);
      this.#state++;
    }
    const nonEmpty = (value: Json) => (Object.keys(value).length > 0 ? value : null);
    return this.#respond(old, { created: nonEmpty(created), notCreated: nonEmpty(notCreated), updated: nonEmpty(updated), notUpdated: nonEmpty(notUpdated), destroyed: destroyed.length ? destroyed : null, notDestroyed: nonEmpty(notDestroyed) }, "p");
  }

  #settingsSet(args: Json): Json {
    if (args.create || args.destroy) {
      const notCreated = Object.fromEntries(Object.keys((args.create ?? {}) as Json).map((id) => [id, { type: "forbidden" }]));
      const notDestroyed = Object.fromEntries(((args.destroy ?? []) as string[]).map((id) => [id, { type: "forbidden" }]));
      return this.#respond(this.#state, { notCreated: Object.keys(notCreated).length ? notCreated : null, notDestroyed: Object.keys(notDestroyed).length ? notDestroyed : null }, "c");
    }
    const old = this.#state;
    const update = (args.update ?? {}) as Record<string, Json>;
    const notUpdated: Json = {};
    const updated: Json = {};
    for (const [id, patch] of Object.entries(update)) {
      if (id !== "singleton") {
        notUpdated[id] = { type: "notFound" };
        continue;
      }
      const next = { ...this.#settings };
      let error: SetError | null = null;
      for (const [property, value] of Object.entries(patch)) {
        if (property === "defaultType" && (value === "openpgp" || value === "smime")) next.defaultType = value;
        else if (property === "unlockMinutes" && [0, 5, 15, 60].includes(value as number)) next.unlockMinutes = value as CryptoSettings["unlockMinutes"];
        else if (property === "lookupKeyserver" && value === true && !this.#policy.mayUseKeyserver) error = { type: "forbidden", description: "crypto.keyserverDisabled" };
        else if (["signByDefault", "encryptByDefault", "autocryptSend", "autocryptCollect", "lookupWkd", "lookupKeyserver", "smimeHideSubject"].includes(property) && typeof value === "boolean") (next as unknown as Json)[property] = value;
        else error = { type: "invalidProperties", properties: [property] };
      }
      if (error) {
        notUpdated[id] = error;
        continue;
      }
      this.#settings = next;
      updated[id] = null;
      this.#state++;
    }
    return this.#respond(old, { updated: Object.keys(updated).length ? updated : null, notUpdated: Object.keys(notUpdated).length ? notUpdated : null }, "c");
  }

  // Lookups ------------------------------------------------------------------------

  async #candidate(type: "openpgp" | "smime", source: KeyCandidate["source"], publicKey: string, extra: Partial<KeyCandidate> = {}): Promise<KeyCandidate> {
    const facts = await this.#describe(type, publicKey);
    return {
      type,
      source,
      peerKeyId: null,
      verified: false,
      fingerprint: facts.fingerprint,
      publicKey,
      chain: [],
      status: facts.status,
      expiresAt: facts.expiresAt,
      canEncrypt: facts.canEncrypt,
      fetchedAt: null,
      ...extra,
    };
  }

  async #lookup(args: Json): Promise<Json> {
    const seed = await this.ready();
    const addresses = ((args.addresses ?? []) as string[]).map((address) => address.toLowerCase());
    const fingerprints = ((args.fingerprints ?? []) as string[]).map((fp) => fp.toUpperCase());
    if (addresses.length > 50 || fingerprints.length > 10) throw new Error("requestTooLarge");
    if (addresses.length === 0 && fingerprints.length === 0) throw new Error("invalidArguments");
    const types = (args.types ?? ["openpgp", "smime"]) as string[];
    const remote = args.remote !== false;
    const nowIso = new Date(this.#options.now()).toISOString();
    const localUsers: Record<string, string> = { [LOCAL_ANA.email]: seed.ana.publicKey };
    const wkd: Record<string, string> = { [BO.email]: seed.bo.publicKey, [CY.email]: seed.cy.publicKey };
    const vks: Record<string, string> = { [DANA.email]: seed.dana.publicKey };
    const own = this.#options.ownAddresses().map((address) => address.toLowerCase());
    const list: KeyLookup[] = [];
    for (const address of addresses) {
      const candidates: KeyCandidate[] = [];
      const domain = address.split("@")[1] ?? "";
      const isLocal = domain === "rustpost.test";
      if (own.includes(address)) {
        for (const key of this.#keys.filter((candidate) => candidate.addresses.includes(address) && candidate.publish && candidate.status !== "revoked" && types.includes(candidate.type))) {
          candidates.push(await this.#candidate(key.type, "local", key.publicKey, { chain: key.chain }));
        }
      } else if (localUsers[address] && types.includes("openpgp")) {
        candidates.push(await this.#candidate("openpgp", "local", localUsers[address]!));
      }
      if (!isLocal) {
        const peers = this.#peers.filter((peer) => peer.email === address && types.includes(peer.type)).sort((a, b) => Number(b.verified) - Number(a.verified));
        for (const peer of peers) candidates.push(await this.#candidate(peer.type, "peer", peer.publicKey, { peerKeyId: peer.id, verified: peer.verified, chain: peer.chain }));
      }
      let wkdStatus: KeyLookup["wkd"] = "skipped";
      let vksStatus: KeyLookup["vks"] = "skipped";
      if (!isLocal && types.includes("openpgp")) {
        if (!this.#policy.mayLookupExternal || !this.#settings.lookupWkd) wkdStatus = "disabled";
        else if (remote) {
          if (wkd[address]) {
            wkdStatus = "found";
            candidates.push(await this.#candidate("openpgp", "wkd", wkd[address]!, { fetchedAt: nowIso }));
          } else {
            wkdStatus = "notFound";
          }
        }
        const hasOpenpgp = candidates.some((candidate) => candidate.type === "openpgp");
        if (!this.#policy.mayUseKeyserver || !this.#settings.lookupKeyserver) vksStatus = "disabled";
        else if (remote && !hasOpenpgp) {
          if (vks[address]) {
            vksStatus = "found";
            candidates.push(await this.#candidate("openpgp", "vks", vks[address]!, { fetchedAt: nowIso }));
          } else {
            vksStatus = "notFound";
          }
        }
      }
      list.push({ address, wkd: wkdStatus, vks: vksStatus, contacts: "used", autocrypt: null, candidates });
    }
    for (const fingerprint of fingerprints) {
      const candidates: KeyCandidate[] = [];
      for (const key of this.#keys.filter((candidate) => candidate.fingerprint === fingerprint)) candidates.push(await this.#candidate(key.type, "local", key.publicKey));
      for (const peer of this.#peers.filter((candidate) => candidate.fingerprint === fingerprint)) candidates.push(await this.#candidate(peer.type, "peer", peer.publicKey, { peerKeyId: peer.id, verified: peer.verified }));
      for (const publicKey of Object.values(localUsers)) {
        const [info] = await this.#inspectPgp(publicKey);
        if (info?.fingerprint === fingerprint) candidates.push(await this.#candidate("openpgp", "local", publicKey));
      }
      let vksStatus: KeyLookup["vks"] = "skipped";
      if (!this.#policy.mayUseKeyserver || !this.#settings.lookupKeyserver) vksStatus = "disabled";
      else {
        vksStatus = "notFound";
        for (const publicKey of [...Object.values(wkd), ...Object.values(vks)]) {
          const [info] = await this.#inspectPgp(publicKey);
          if (info?.fingerprint === fingerprint) {
            vksStatus = "found";
            candidates.push(await this.#candidate("openpgp", "vks", publicKey, { fetchedAt: nowIso }));
          }
        }
      }
      list.push({ fingerprint, wkd: "skipped", vks: vksStatus, contacts: "used", autocrypt: null, candidates });
    }
    return { accountId: ACCOUNT_ID, list };
  }
}

