import type { DkimKey, DnsCheck, DnsRecord, DnsRecordCheck } from "../api/types.ts";
import { SERVER_HOSTNAME, type MockDomain } from "./data.ts";

/**
 * The DNS side of the mock: each domain's records, a pretend public DNS to
 * check them against, and its DKIM keys.
 *
 * There is no DNS to publish to, so the mock decides what "DNS answers":
 *
 * - `rustpost.test` has everything right.
 * - `example.org` has a steady mix of warnings, a mismatch, missing records
 *   and a lookup that times out.
 * - `acme.example` shows a different set of problems on every check, so
 *   pressing "Check again" walks through every `detail` code of the contract.
 * - A domain added while the mock runs has nothing published: all missing.
 * - A key created while the mock runs is missing on the first check after
 *   its creation and found from the second one on, as if the administrator
 *   had published it in between. Activating it before that answers
 *   409 `dkim.not_published`.
 *
 * DNSSEC and DANE (docs/dane.md 6): `rustpost.test` is signed and the
 * server's TLSA record matches; `example.org` is signed, but the TLSA record
 * holds an old key and the certificate file a new one (`dane.other_key`
 * and `dane.next_key`); `acme.example` is unsigned, and its checks walk
 * through the other DNSSEC and DANE codes. A real server's checks of its
 * own name are the same for every domain; the mock varies them by domain
 * so that each case can be seen.
 */

type Outcome = Pick<DnsRecordCheck, "status" | "found" | "detail">;
/** Outcomes by record key (see `baseRecords`); records not named are `ok`. */
type Scenario = Record<string, Outcome>;

interface KeyedRecord extends DnsRecord {
  key: string;
}

interface MockKey {
  selector: string;
  algorithm: "rsa" | "ed25519";
  state: "pending" | "active" | "retired";
  createdAt: string;
  activatedAt: string | null;
  publicKey: string;
  /** Seeded keys follow the domain's scenario; others the two flags below. */
  seeded: boolean;
  published: boolean;
  /** A check has already looked for this key's record. */
  seen: boolean;
}

export type DkimFailure = "not_found" | "dkim.pending_exists" | "dkim.not_published" | "dkim.not_pending" | "dkim.active";

const HOST = `${SERVER_HOSTNAME}.`;
export const SERVER_IPV4 = "192.0.2.25";
export const SERVER_IPV6 = "2001:db8::25";

const out = (status: Outcome["status"], found: string[] = [], detail: string | null = null): Outcome => ({ status, found, detail });

function baseRecords(domain: string): KeyedRecord[] {
  return [
    { key: "mx", type: "MX", name: `${domain}.`, value: `10 ${HOST}`, purpose: "mx", required: true },
    { key: "spf", type: "TXT", name: `${domain}.`, value: "v=spf1 mx -all", purpose: "spf", required: true },
    {
      key: "dmarc",
      type: "TXT",
      name: `_dmarc.${domain}.`,
      value: `v=DMARC1; p=quarantine; rua=mailto:postmaster@${domain}`,
      purpose: "dmarc",
      required: true,
    },
    { key: "autoconfig", type: "CNAME", name: `autoconfig.${domain}.`, value: HOST, purpose: "autoconfig", required: false },
    { key: "autodiscover", type: "CNAME", name: `autodiscover.${domain}.`, value: HOST, purpose: "autoconfig", required: false },
    { key: "srv.submissions", type: "SRV", name: `_submissions._tcp.${domain}.`, value: `0 1 465 ${HOST}`, purpose: "srv", required: false },
    { key: "srv.imaps", type: "SRV", name: `_imaps._tcp.${domain}.`, value: `0 1 993 ${HOST}`, purpose: "srv", required: false },
    { key: "srv.autodiscover", type: "SRV", name: `_autodiscover._tcp.${domain}.`, value: `0 1 443 ${HOST}`, purpose: "srv", required: false },
  ];
}

const OTHER_KEY = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAx0ldK3yFromAnotherMailProvider";

/** Nothing to copy: the zone's signer makes the DS record. Last in the list. */
function dnssecRecord(name: string): DnsRecord {
  return { type: "DS", name, value: "", purpose: "dnssec", required: false };
}

const SECURE = out("ok", ["secure"]);
const INSECURE = out("warning", ["insecure"], "dnssec.insecure");

const STEADY: Scenario = {
  mx: out("warning", ["5 mx.backup-mail.example.", `10 ${HOST}`], "mx.not_first"),
  spf: out("warning", ["v=spf1 mx ~all"], "spf.soft_fail"),
  dmarc: out("warning", ["v=DMARC1; p=none; rua=mailto:postmaster@example.org"], "dmarc.policy_none"),
  "dkim.ed25519": out("missing"),
  autodiscover: out("mismatch", ["autodiscover.old-host.example."]),
  "srv.imaps": out("missing"),
  "srv.autodiscover": out("error", [], "dns.timeout"),
  dnssec: SECURE,
};

/** One per check of the domain, in turn. Together with `STEADY` and the
 * server checks they cover every `detail` code. */
const ROUNDS: Scenario[] = [
  {
    mx: out("mismatch", ["10 mx1.oldmail.example.", "20 mx2.oldmail.example."], "mx.other_host"),
    spf: out("mismatch", ["v=spf1 ip4:198.51.100.7 -all"], "spf.not_authorized"),
    dmarc: out("mismatch", ["p=reject; v=DMARC1"], "dmarc.invalid"),
    "dkim.rsa": out("mismatch", [`v=DKIM1; k=rsa; p=${OTHER_KEY}`], "dkim.other_key"),
    "dkim.ed25519": out("mismatch", ["v=DKIM1; k=ed25519; p="], "dkim.revoked"),
    autoconfig: out("missing"),
    autodiscover: out("missing"),
    "srv.submissions": out("missing"),
    "srv.imaps": out("missing"),
    "srv.autodiscover": out("missing"),
  },
  {
    mx: out("error", [], "dns.failed"),
    spf: out("mismatch", ["v=spf1 mx -all", "v=spf1 include:_spf.oldmail.example ~all"], "spf.multiple"),
    dmarc: out("mismatch", ["v=DMARC1; p=none", "v=DMARC1; p=reject; rua=mailto:dmarc@acme.example"], "dmarc.multiple"),
  },
  {
    spf: out("warning", ["v=spf1 mx ?all"], "spf.neutral"),
    dmarc: out("warning", ["v=DMARC1; p=reject"], "dmarc.no_reports"),
  },
  { spf: out("warning", ["v=spf1 mx +all"], "spf.pass_all") },
  { spf: out("warning", ["v=spf1 include:_spf.oldmail.example -all"], "spf.unverified_include") },
];
// The zone is unsigned, except for a signing that went wrong and a resolver
// that strips the signatures.
const ROTATING: Scenario[] = ROUNDS.map((round, index) => ({
  dnssec: index === 1 ? out("error", [], "dnssec.unavailable") : index === 2 ? out("mismatch", ["bogus"], "dnssec.bogus") : INSECURE,
  ...round,
}));

/** A deterministic stand-in for key material: base64 text of `length`. */
function fakeBase64(seed: string, length: number): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let state = 2166136261;
  for (const char of seed) state = Math.imul(state ^ char.charCodeAt(0), 16777619) >>> 0;
  let text = "";
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    text += alphabet[state >>> 26];
  }
  return text;
}

/** A deterministic stand-in for a SHA-256 digest, in hex. */
function fakeSha256(seed: string): string {
  return [...fakeBase64(seed, 64)].map((char) => (char.charCodeAt(0) % 16).toString(16)).join("");
}

function publicKey(algorithm: MockKey["algorithm"], seed: string): string {
  return algorithm === "rsa"
    ? `MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA${fakeBase64(seed, 342)}IDAQAB`
    : `${fakeBase64(seed, 43)}=`;
}

/** Selectors are `rsa-YYYYMMDD` and `ed-YYYYMMDD`. */
const PREFIX = { rsa: "rsa", ed25519: "ed" } as const;

const isoSeconds = (time: number) => new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z");
const dayStamp = (iso: string) => iso.slice(0, 10).replaceAll("-", "");

export class MockDns {
  #keys = new Map<string, MockKey[]>();
  #checks = new Map<string, number>();
  /** Domains that exist from the start; the others have published nothing. */
  #seeded: Set<string>;

  constructor(seeded: readonly MockDomain[]) {
    this.#seeded = new Set(seeded.map((domain) => domain.name));
  }

  forget(domain: string): void {
    this.#keys.delete(domain);
    this.#checks.delete(domain);
    this.#seeded.delete(domain);
  }

  /** Asking for the keys creates them if the domain has none yet. */
  #keysOf(domain: MockDomain): MockKey[] {
    let keys = this.#keys.get(domain.name);
    if (!keys) {
      const key = (algorithm: MockKey["algorithm"], state: MockKey["state"], createdAt: string, activatedAt: string | null): MockKey => {
        const selector = `${PREFIX[algorithm]}-${dayStamp(createdAt)}`;
        return { selector, algorithm, state, createdAt, activatedAt, publicKey: publicKey(algorithm, `${domain.name}/${selector}`), seeded: true, published: false, seen: false };
      };
      const created = domain.createdAt;
      keys = [key("rsa", "active", created, created), key("ed25519", "active", created, created)];
      if (this.#seeded.has(domain.name) && domain.name === "example.org") {
        // A rotation that already happened: the first key is retired.
        keys[0]!.state = "retired";
        keys.push(key("rsa", "active", "2026-09-01T08:30:00Z", "2026-09-03T10:15:00Z"));
      }
      if (this.#seeded.has(domain.name) && domain.name === "acme.example") {
        // A rotation under way: the new key waits to be published.
        keys.push({ ...key("rsa", "pending", "2026-11-20T14:00:00Z", null), seeded: false });
      }
      this.#keys.set(domain.name, keys);
    }
    return keys;
  }

  #record(domain: string, key: MockKey): DnsRecord {
    return {
      type: "TXT",
      name: `${key.selector}._domainkey.${domain}.`,
      value: `v=DKIM1; k=${key.algorithm}; p=${key.publicKey}`,
      purpose: "dkim",
      required: key.state === "active" && key.algorithm === "rsa",
    };
  }

  #view(domain: string, key: MockKey): DkimKey {
    const { selector, algorithm, state, createdAt, activatedAt } = key;
    return { selector, algorithm, state, createdAt, activatedAt, record: this.#record(domain, key) };
  }

  /** Active keys first, then pending ones; RSA before Ed25519. */
  #listed(domain: MockDomain): MockKey[] {
    const rank = (key: MockKey) => (key.state === "active" ? 0 : 2) + (key.algorithm === "rsa" ? 0 : 1);
    return this.#keysOf(domain)
      .filter((key) => key.state !== "retired")
      .sort((a, b) => rank(a) - rank(b));
  }

  records(domain: MockDomain): DnsRecord[] {
    return [
      ...baseRecords(domain.name).map(({ key: _key, ...record }) => record),
      ...this.#listed(domain).map((key) => this.#record(domain.name, key)),
      dnssecRecord(`${domain.name}.`),
    ];
  }

  /** The domain's scenario, and how many checks of it came before. */
  #scenario(domain: string): { scenario: Scenario | "empty"; round: number } {
    const round = this.#checks.get(domain) ?? 0;
    if (!this.#seeded.has(domain)) return { scenario: "empty", round };
    this.#checks.set(domain, round + 1);
    if (domain === "example.org") return { scenario: STEADY, round };
    if (domain === "acme.example") return { scenario: ROTATING[round % ROTATING.length]!, round };
    return { scenario: {}, round };
  }

  check(domain: MockDomain, now: number): DnsCheck {
    const { scenario, round } = this.#scenario(domain.name);
    const judge = (record: DnsRecord, key: string): DnsRecordCheck => ({
      ...record,
      ...(scenario === "empty" ? out("missing") : (scenario[key] ?? (key === "dnssec" ? SECURE : out("ok", [record.value])))),
    });
    const records = baseRecords(domain.name).map(({ key, ...record }) => judge(record, key));
    for (const key of this.#listed(domain)) {
      const record = this.#record(domain.name, key);
      if (key.seeded) {
        records.push(judge(record, `dkim.${key.algorithm}`));
        key.published = records.at(-1)!.status === "ok";
        continue;
      }
      // Found from the second look on, as if it was published in between.
      if (key.seen && scenario !== "empty") key.published = true;
      key.seen = true;
      records.push({ ...record, ...(key.published ? out("ok", [record.value]) : out("missing")) });
    }
    records.push(judge(dnssecRecord(`${domain.name}.`), "dnssec"));
    const server = this.#seeded.has(domain.name) ? domain.name : "rustpost.test";
    return { checkedAt: isoSeconds(now), records, server: serverChecks(server, round) };
  }

  keys(domain: MockDomain): DkimKey[] {
    return [...this.#keysOf(domain)]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((key) => this.#view(domain.name, key));
  }

  createKey(domain: MockDomain, algorithm: MockKey["algorithm"], now: number): DkimKey | DkimFailure {
    const keys = this.#keysOf(domain);
    if (keys.some((key) => key.algorithm === algorithm && key.state === "pending")) return "dkim.pending_exists";
    const createdAt = isoSeconds(now);
    const base = `${PREFIX[algorithm]}-${dayStamp(createdAt)}`;
    let selector = base;
    // A second key on the same day gets a number: rsa-20261127-2.
    for (let count = 2; keys.some((key) => key.selector === selector); count += 1) selector = `${base}-${count}`;
    const key: MockKey = {
      selector,
      algorithm,
      state: "pending",
      createdAt,
      activatedAt: null,
      publicKey: publicKey(algorithm, `${domain.name}/${selector}/${now}`),
      seeded: false,
      published: false,
      seen: false,
    };
    keys.push(key);
    return this.#view(domain.name, key);
  }

  activateKey(domain: MockDomain, selector: string, force: boolean, now: number): DkimKey | DkimFailure {
    const keys = this.#keysOf(domain);
    const key = keys.find((candidate) => candidate.selector === selector);
    if (!key) return "not_found";
    if (key.state !== "pending") return "dkim.not_pending";
    if (!key.published && !force) return "dkim.not_published";
    for (const other of keys) {
      if (other.algorithm === key.algorithm && other.state === "active") other.state = "retired";
    }
    key.state = "active";
    key.activatedAt = isoSeconds(now);
    return this.#view(domain.name, key);
  }

  deleteKey(domain: MockDomain, selector: string): null | DkimFailure {
    const keys = this.#keysOf(domain);
    const key = keys.find((candidate) => candidate.selector === selector);
    if (!key) return "not_found";
    if (key.state === "active") return "dkim.active";
    keys.splice(keys.indexOf(key), 1);
    return null;
  }
}

/** `3 1 1` records: the key the server serves, the new one in its certificate file, and an old one. */
export const TLSA_SERVED = `3 1 1 ${fakeSha256("served")}`;
export const TLSA_NEXT = `3 1 1 ${fakeSha256("next")}`;
const TLSA_OLD = `3 1 1 ${fakeSha256("old")}`;
/** PKIX-EE: senders that use DANE can't check a certificate with it. */
const TLSA_PKIX = `1 0 1 ${fakeSha256("pkix")}`;

/** DNSSEC of the server's name and its TLSA records, by domain (see the top of this file). */
function daneChecks(domain: string, round: number): DnsRecordCheck[] {
  const dnssec = dnssecRecord(HOST);
  const dane = (value: string): DnsRecord => ({ type: "TLSA", name: `_25._tcp.${HOST}`, value, purpose: "dane", required: false });
  if (domain === "example.org") {
    return [
      { ...dnssec, ...SECURE },
      { ...dane(TLSA_SERVED), ...out("mismatch", [TLSA_OLD], "dane.other_key") },
      { ...dane(TLSA_NEXT), ...out("warning", [TLSA_OLD], "dane.next_key") },
    ];
  }
  if (domain === "acme.example") {
    const rounds: [Outcome, Outcome][] = [
      [INSECURE, out("warning", [TLSA_SERVED], "dane.insecure")],
      [out("error", [], "dnssec.unavailable"), out("error", [], "dnssec.unavailable")],
      [out("mismatch", ["bogus"], "dnssec.bogus"), out("mismatch", [], "dnssec.bogus")],
      [SECURE, out("mismatch", [TLSA_PKIX], "dane.unusable")],
      [SECURE, out("missing")],
      // The served key's record while another key is on its way.
      [SECURE, out("warning", [TLSA_SERVED, TLSA_NEXT], "dane.in_use")],
    ];
    const [host, tlsa] = rounds[round % rounds.length]!;
    return [
      { ...dnssec, ...host },
      { ...dane(TLSA_SERVED), ...tlsa },
    ];
  }
  return [
    { ...dnssec, ...SECURE },
    { ...dane(TLSA_SERVED), ...out("ok", [TLSA_SERVED]) },
  ];
}

/** The server's own name: fine except for the IPv6 reverse DNS, then DNSSEC and DANE. */
function serverChecks(domain: string, round: number): DnsRecordCheck[] {
  const v6Reverse = "5.2.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa.";
  return [
    // Any address will do, so `host` entries recommend no value.
    { type: "A", name: HOST, value: "", purpose: "host", required: true, ...out("ok", [SERVER_IPV4]) },
    { type: "AAAA", name: HOST, value: "", purpose: "host", required: true, ...out("ok", [SERVER_IPV6]) },
    { type: "PTR", name: "25.2.0.192.in-addr.arpa.", value: HOST, purpose: "ptr", required: true, ...out("ok", [HOST]) },
    {
      type: "PTR",
      name: v6Reverse,
      value: HOST,
      purpose: "ptr",
      required: true,
      ...out("mismatch", ["static-25.hosting-provider.example."], "ptr.other_name"),
    },
    ...daneChecks(domain, round),
  ];
}
