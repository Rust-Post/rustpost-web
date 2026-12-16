import type { FieldError } from "../api/types.ts";
import {
  LETS_ENCRYPT,
  type AcmeStatus,
  type CandidateNames,
  type NextTlsKey,
  type PreflightResult,
  type ServedCertificate,
  type TlsState,
} from "../api/tls.ts";
import { SERVER_HOSTNAME } from "./data.ts";
import { TLSA_NEXT, TLSA_SERVED } from "./dns.ts";

/**
 * The server's certificate (server docs/acme.md, section 11), in memory.
 * An order moves one phase further with every read, so the console's
 * polling shows it run. A few inputs fail on purpose so every error shows:
 * a directory URL containing `unreachable`, an upload whose certificate
 * contains `expired` or `otherhost`, a key without `SAME` while a TLSA record
 * is published (the DANE warning), and a fourth order within an hour.
 */

type Json = Record<string, unknown>;

export type MockTlsAnswer =
  | { status: number; body: unknown; headers?: Record<string, string> }
  | { status: number; code: string; detail?: string; errors?: FieldError[]; headers?: Record<string, string> };

const DAY = 86_400_000;
const ACTIVE = ["ordering", "authorizing", "finalizing", "downloading", "installing"];
const HOSTNAME_ADDRESSES = ["192.0.2.10", "2001:db8::10"];
/** The most names the server takes in one request. */
const MAX_NAMES = 99;
const HOST_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const OTHER_TLSA = `3 1 1 ${"7e".repeat(32)}`;

const iso = (time: number) => new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z");

/** What DNS says about an optional name. */
function lookup(name: string): PreflightResult {
  const [label = "", ...rest] = name.split(".");
  const domain = rest.join(".");
  if (domain === "acme.example" && label !== "autoconfig") return { name, status: "dns.failed", addresses: [] };
  if (label === "autoconfig") return { name, status: "ok", addresses: HOSTNAME_ADDRESSES };
  if (label === "autodiscover") return domain === "example.org" ? { name, status: "dns.elsewhere", addresses: ["203.0.113.7"] } : { name, status: "ok", addresses: HOSTNAME_ADDRESSES };
  if (label === "openpgpkey" && domain === "rustpost.test") return { name, status: "ok", addresses: HOSTNAME_ADDRESSES };
  return { name, status: "dns.missing", addresses: [] };
}

export class MockTls {
  #now: () => number;
  #domains: () => string[];
  #generation = 7;
  #orders: number[] = [];
  #readsSinceStaged = 0;
  #epoch = 0;
  /** Bumped on each EAB key saved: a replaced key is a change, though the flag stays true. */
  #eabVersion = 0;
  /** Keys staged so far: each gets its own TLSA record. */
  #stagedKeys = 0;
  #epochOf = "";
  /**
   * The settings' version: it moves whenever the saved settings change, also
   * when a test changes them in place (another administrator); null before any.
   */
  #settingsEpoch(): number | null {
    const acme = this.acme;
    if (!acme) return null;
    const key = JSON.stringify([acme.directory, acme.contact, acme.challenge, acme.keyType, [...acme.names].sort(), acme.eab, this.#eabVersion]);
    if (key !== this.#epochOf) {
      this.#epoch += 1;
      this.#epochOf = key;
    }
    return this.#epoch;
  }

  /** Stored, not served yet: the listener picks it up at the next read (pendingGeneration). */
  #pending: ServedCertificate | null = null;
  /** A secure TLSA record is published for the served key (the upload warns). */
  danePublished = true;
  /** Test helper: a published TLSA record pins the certificate, so even the same key needs a new record. */
  pinsCertificate = false;
  /** Test helper: the TLSA lookup fails, so no key is staged (tls.dns_failed). */
  dnsFails = false;
  hostname = SERVER_HOSTNAME;
  source: TlsState["source"] = "acme";
  editable = true;
  httpChallengeAvailable = false;
  certificate: ServedCertificate | null;
  acme: AcmeStatus | null;
  keys: TlsState["keys"];
  /** Bodies of the changes sent, for tests. */
  sent: { method: string; path: string; body: Json }[] = [];

  constructor(now: () => number, domains: () => string[]) {
    this.#now = now;
    this.#domains = domains;
    const time = now();
    this.certificate = {
      generation: this.#generation,
      names: [SERVER_HOSTNAME, "autoconfig.rustpost.test", "autoconfig.example.org"],
      issuer: "CN=E7, O=Let's Encrypt, C=US",
      notBefore: iso(time - 40 * DAY),
      notAfter: iso(time + 50 * DAY),
      keyType: "ecdsa-p256",
      tlsa: TLSA_SERVED,
      selfSigned: false,
    };
    this.acme = {
      directory: LETS_ENCRYPT,
      contact: "mailto:postmaster@rustpost.test",
      challenge: "tls-alpn-01",
      keyType: "ecdsa-p256",
      names: ["autoconfig.rustpost.test", "autoconfig.example.org", "autodiscover.example.org"],
      eab: false,
      phase: "idle",
      renewAt: iso(time + 20 * DAY),
      nextAttempt: null,
      renewRequested: false,
      lastError: null,
      leftOut: [{ name: "autodiscover.example.org", reason: "dns.elsewhere", detail: null, until: null }],
    };
    this.keys = { current: { keyType: "ecdsa-p256", tlsa: TLSA_SERVED, createdAt: iso(time - 200 * DAY) }, next: null };
  }

  /** Test helper: the served certificate ends this many days from now. */
  expireIn(days: number): void {
    if (this.certificate) this.certificate.notAfter = iso(this.#now() + days * DAY);
  }

  /** Test helper: the certificate comes from the configuration file, as on a server that uses certbot. */
  managedByFile(): void {
    this.source = "files";
    this.editable = false;
    this.acme = null;
    if (this.certificate) Object.assign(this.certificate, { generation: null, issuer: "CN=R11, O=Let's Encrypt, C=US" });
  }

  /** Test helper: a fresh install that serves a self-signed certificate. */
  selfSigned(): void {
    this.source = "selfSigned";
    this.acme = null;
    if (this.certificate) {
      Object.assign(this.certificate, { names: [this.hostname], issuer: `CN=${this.hostname}`, selfSigned: true, notAfter: iso(this.#now() + 300 * DAY) });
    }
  }

  candidates(): CandidateNames[] {
    return this.#domains().map((domain) => ({
      domain,
      names: ["autoconfig", "autodiscover", "mta-sts", "openpgpkey"].map((label) => `${label}.${domain}`),
    }));
  }

  view(): TlsState {
    return structuredClone({
      hostname: this.hostname,
      source: this.source,
      editable: this.editable,
      httpChallengeAvailable: this.httpChallengeAvailable,
      certificate: this.certificate,
      acme: this.acme,
      keys: this.keys,
      candidates: this.candidates(),
      pendingGeneration: this.#pending?.generation ?? null,
      settingsEpoch: this.#settingsEpoch(),
    });
  }

  handle(method: string, segments: string[], body: Json): MockTlsAnswer {
    const route = `${method} /${segments.join("/")}`;
    if (method !== "GET") this.sent.push({ method, path: route.slice(method.length + 1), body });
    switch (route) {
      case "GET /":
        this.#advance();
        return { status: 200, body: this.view() };
      case "POST /preflight":
        return this.#preflight(body);
    }
    if (!this.editable && route !== "POST /preflight") {
      return { status: 409, code: "tls.managed_by_file", detail: "[tls] names certificate files" };
    }
    switch (route) {
      case "PUT /acme":
        return this.#setAcme(body);
      case "POST /acme/renew":
        return this.#renew();
      case "PUT /upload":
        return this.#upload(body);
      case "POST /key/next":
        // As the server: an uploaded certificate brings its own key.
        if (this.source !== "acme") return { status: 409, code: "tls.not_acme", detail: "the certificate is not from ACME" };
        if (this.dnsFails && !this.keys.next) return { status: 502, code: "tls.dns_failed", detail: "TLSA lookup failed" };
        return this.#stage();
      case "POST /key/switch":
      case "DELETE /key/next": {
        if (route === "POST /key/switch" && this.source !== "acme") return { status: 409, code: "tls.not_acme", detail: "the certificate is not from ACME" };
        // Both name the staged key the page showed (server PR #34).
        if (typeof body.tlsa !== "string") return { status: 422, code: "request.invalid", errors: [{ field: "tlsa", code: "value.required" }] };
        if (!this.keys.next || this.keys.next.tlsa !== body.tlsa) return { status: 409, code: "tls.key_changed", detail: "another key is staged" };
        if (route === "DELETE /key/next") {
          this.keys.next = null;
          return { status: 200, body: this.view() };
        }
        return this.#switch();
      }
    }
    return { status: 404, code: "not_found" };
  }

  /** An order moves on by one phase with every read; a staged key gets seen in DNS. */
  #advance(): void {
    const now = this.#now();
    // A stored certificate is served from the next read on.
    if (this.#pending) {
      this.certificate = this.#pending;
      this.#pending = null;
    }
    const next = this.keys.next;
    if (next && !next.switchAllowedAt) {
      // Found in DNS at the second read; at the fourth it has been there a day
      // (the server waits at least 24 h, and the TTL).
      this.#readsSinceStaged += 1;
      if (this.#readsSinceStaged === 2) next.firstSeenInDns = iso(now - DAY + 60_000);
      if (this.#readsSinceStaged >= 4) next.switchAllowedAt = iso(now);
    }
    const acme = this.acme;
    if (!acme) return;
    // An accepted renewal starts once any backoff is over.
    const waited = !acme.nextAttempt || Date.parse(acme.nextAttempt) <= now;
    if (acme.renewRequested && (acme.phase === "idle" || (acme.phase === "backoff" && waited))) {
      acme.renewRequested = false;
      acme.phase = "ordering";
      return;
    }
    const index = ACTIVE.indexOf(acme.phase);
    if (index < 0) return;
    if (index < ACTIVE.length - 1) {
      acme.phase = ACTIVE[index + 1]!;
      return;
    }
    const results = acme.names.map(lookup);
    const kept = results.filter((result) => result.status === "ok").map((result) => result.name);
    acme.leftOut = results
      .filter((result) => result.status !== "ok")
      .map((result) => ({ name: result.name, reason: result.status, detail: null, until: null }));
    this.#generation += 1;
    const key = this.keys.current;
    this.#pending = {
      generation: this.#generation,
      names: [this.hostname, ...kept],
      issuer: acme.directory === LETS_ENCRYPT ? "CN=E7, O=Let's Encrypt, C=US" : "CN=(STAGING) Ersatz Edamame E1, O=(STAGING) Let's Encrypt, C=US",
      notBefore: iso(now),
      notAfter: iso(now + 90 * DAY),
      keyType: key?.keyType ?? acme.keyType,
      tlsa: key?.tlsa ?? TLSA_SERVED,
      selfSigned: false,
    };
    this.source = "acme";
    acme.phase = "idle";
    acme.renewAt = iso(now + 60 * DAY);
    acme.lastError = null;
  }

  #preflight(body: Json): MockTlsAnswer {
    if (!Array.isArray(body.names) || body.names.some((name) => typeof name !== "string")) {
      return { status: 422, code: "request.invalid", errors: [{ field: "names", code: "value.invalid" }] };
    }
    if (body.names.length > MAX_NAMES) return { status: 422, code: "request.invalid", errors: [{ field: "names", code: "names.too_many" }] };
    return { status: 200, body: { results: (body.names as string[]).map(lookup), hostnameAddresses: HOSTNAME_ADDRESSES } };
  }

  #setAcme(body: Json): MockTlsAnswer {
    const errors: FieldError[] = [];
    const directory = typeof body.directory === "string" ? body.directory : "";
    let url: URL | null = null;
    try {
      url = new URL(directory);
    } catch {
      url = null;
    }
    if (!url || url.protocol !== "https:") errors.push({ field: "directory", code: directory ? "url.invalid" : "value.required" });
    const contact = body.contact;
    if (contact !== null && contact !== undefined && (typeof contact !== "string" || !/^[^@\s]+@[^@\s]+$/.test(contact))) {
      errors.push({ field: "contact", code: "address.invalid" });
    }
    if (body.challenge !== "tls-alpn-01" && !(body.challenge === "http-01" && this.httpChallengeAvailable)) {
      errors.push({ field: "challenge", code: body.challenge === "http-01" ? "challenge.unavailable" : "value.invalid" });
    }
    if (body.keyType !== "ecdsa-p256" && body.keyType !== "rsa-2048") errors.push({ field: "keyType", code: "value.invalid" });
    // Any name under a hosted domain, as the server takes.
    const domains = this.#domains();
    const names = Array.isArray(body.names) ? (body.names as unknown[]) : null;
    if (!names) errors.push({ field: "names", code: "value.invalid" });
    else if (names.length > MAX_NAMES) errors.push({ field: "names", code: "names.too_many" });
    else {
      names.forEach((name, index) => {
        if (typeof name !== "string" || !HOST_NAME.test(name)) errors.push({ field: `names[${index}]`, code: "name.invalid" });
        else if (!domains.some((domain) => name === domain || name.endsWith(`.${domain}`))) errors.push({ field: `names[${index}]`, code: "name.unknown" });
      });
    }
    const eab = body.eab as { keyId?: unknown; hmacKey?: unknown } | null | undefined;
    // As the server: the object itself, then each part; the HMAC key is base64url.
    if (eab !== null && eab !== undefined && typeof eab !== "object") {
      errors.push({ field: "eab", code: "value.invalid" });
    } else if (eab) {
      if (typeof eab.keyId !== "string" || !eab.keyId) errors.push({ field: "eab.keyId", code: "value.required" });
      if (typeof eab.hmacKey !== "string" || !eab.hmacKey) errors.push({ field: "eab.hmacKey", code: "value.required" });
      else if (!/^[A-Za-z0-9_-]+$/.test(eab.hmacKey)) errors.push({ field: "eab.hmacKey", code: "value.invalid" });
    }
    if (errors.length > 0) return { status: 422, code: "request.invalid", errors };
    // Compare-and-set: settings changed since the form read them are not overwritten.
    if (body.expectedEpoch !== undefined && body.expectedEpoch !== this.#settingsEpoch()) {
      return { status: 409, code: "tls.settings_changed", detail: "the settings changed since expectedEpoch" };
    }
    if (body.agreeTerms !== true) return { status: 422, code: "acme.terms", detail: "the terms of service must be agreed to" };
    if (directory.includes("unreachable")) {
      return { status: 502, code: "acme.unreachable", detail: `error sending request for url (${directory}): connection refused` };
    }
    const keyType = body.keyType as "ecdsa-p256" | "rsa-2048";
    // As the server: the very same settings change nothing (no new epoch, no order).
    const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
    const current = this.acme;
    if (
      this.source === "acme" &&
      current &&
      !eab &&
      current.directory === directory &&
      current.contact === (typeof contact === "string" ? `mailto:${contact}` : null) &&
      current.challenge === body.challenge &&
      current.keyType === keyType &&
      same(current.names, names as string[])
    ) {
      return { status: 200, body: this.view() };
    }

    if (eab) this.#eabVersion += 1;
    this.acme = {
      directory,
      contact: typeof contact === "string" ? `mailto:${contact}` : null,
      challenge: body.challenge as "tls-alpn-01",
      keyType,
      names: names as string[],
      // A stored key belongs to its directory: another directory doesn't have one.
      eab: Boolean(eab) || (this.acme?.directory === directory && (this.acme?.eab ?? false)),
      phase: "ordering",
      renewAt: null,
      nextAttempt: null,
      renewRequested: false,
      lastError: null,
      leftOut: [],
    };
    // As the server: the key type applies to the next key; the current key stays.
    if (!this.keys.current) {
      this.keys.current = { keyType, tlsa: TLSA_SERVED, createdAt: iso(this.#now()) };
    }
    this.source = "acme";
    this.#orders.push(this.#now());
    return { status: 200, body: this.view() };
  }

  #renew(): MockTlsAnswer {
    const acme = this.acme;
    if (!acme) return { status: 409, code: "tls.not_acme", detail: "the certificate is not from ACME" };
    const now = this.#now();
    // As the server: no order before the next allowed attempt (backoff, limits).
    const next = acme.nextAttempt ? Date.parse(acme.nextAttempt) : Number.NaN;
    if (Number.isFinite(next) && next > now) {
      const retry = Math.ceil((next - now) / 1000);
      return { status: 429, code: "acme.rate_limited", detail: "the next attempt is not allowed yet", headers: { "Retry-After": String(retry) } };
    }
    this.#orders = this.#orders.filter((time) => time > now - 3_600_000);
    if (this.#orders.length >= 3) {
      const retry = Math.ceil((this.#orders[0]! + 3_600_000 - now) / 1000);
      acme.nextAttempt = iso(now + retry * 1000);
      return { status: 429, code: "acme.rate_limited", detail: "at most 3 orders per hour", headers: { "Retry-After": String(retry) } };
    }
    this.#orders.push(now);
    acme.renewRequested = true;
    return { status: 200, body: this.view() };
  }

  #upload(body: Json): MockTlsAnswer {
    const cert = typeof body.cert === "string" ? body.cert : "";
    const key = typeof body.key === "string" ? body.key : "";
    if (!cert.includes("-----BEGIN CERTIFICATE-----")) return { status: 422, code: "tls.invalid", detail: "no certificate found in the PEM chain" };
    if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(key)) return { status: 422, code: "tls.invalid", detail: "no private key found in the PEM key" };
    if (cert.includes("expired")) return { status: 422, code: "tls.invalid", detail: "the certificate expired on 2026-11-30T00:00:00Z" };
    if (cert.includes("otherhost")) return { status: 422, code: "tls.invalid", detail: `the certificate does not name ${this.hostname}` };
    const sameKey = key.includes("SAME");
    // As the server: no published TLSA record accepts the new certificate (another key, or a
    // record that pins the certificate itself, 3 0 1 or 2 x x).
    const refused = this.danePublished && (!sameKey || this.pinsCertificate);
    if (refused && body.confirmKeyChange !== true) {
      return { status: 409, code: "tls.dane_key_change", detail: "No published TLSA record accepts the new certificate" };
    }
    const now = this.#now();
    const tlsa = sameKey ? (this.keys.current?.tlsa ?? TLSA_SERVED) : OTHER_TLSA;
    this.#generation += 1;
    // As the server: stored now, served once the listener loads it (pendingGeneration).
    this.#pending = {
      generation: this.#generation,
      names: [this.hostname],
      issuer: "CN=Example Issuing CA, O=Example Trust, C=US",
      notBefore: iso(now - DAY),
      notAfter: iso(now + 365 * DAY),
      keyType: "rsa-2048",
      tlsa,
      selfSigned: false,
    };
    this.keys.current = { keyType: "rsa-2048", tlsa, createdAt: iso(now) };
    this.source = "uploaded";
    this.acme = null;
    return { status: 200, body: this.view() };
  }

  #stage(): MockTlsAnswer {
    if (!this.keys.next) {
      const next: NextTlsKey = {
        keyType: this.acme?.keyType ?? "ecdsa-p256",
        // The first staged key is TLSA_NEXT; every later one its own record.
        tlsa: this.#stagedKeys === 0 ? TLSA_NEXT : `3 1 1 ${(this.#stagedKeys + 0xabc).toString(16).padStart(64, "0")}`,
        createdAt: iso(this.#now()),
        firstSeenInDns: null,
        switchAllowedAt: this.danePublished ? null : iso(this.#now()),
      };
      this.keys.next = next;
      this.#readsSinceStaged = 0;
      this.#stagedKeys += 1;
    }
    return { status: 200, body: this.view() };
  }

  #switch(): MockTlsAnswer {
    const next = this.keys.next;
    const allowed = next?.switchAllowedAt ? Date.parse(next.switchAllowedAt) <= this.#now() : false;
    if (!next || !allowed) return { status: 409, code: "tls.key_switch_early", detail: "the TLSA record of the next key has not been in DNS for its TTL" };
    this.keys.current = { keyType: next.keyType, tlsa: next.tlsa, createdAt: next.createdAt };
    this.keys.next = null;
    if (this.acme) this.acme.renewRequested = true;
    return { status: 200, body: this.view() };
  }

  /** Test helper: the staged key's record was found in DNS and its TTL passed. */
  allowSwitch(): void {
    const next = this.keys.next;
    if (!next) return;
    next.firstSeenInDns = iso(this.#now() - 7_200_000);
    next.switchAllowedAt = iso(this.#now() - 3_600_000);
  }

  /** Test helper: the last order failed. */
  failed(code: string, detail: string | null, names: string[] = []): void {
    if (!this.acme) return;
    this.acme.lastError = { at: iso(this.#now() - 600_000), code, detail, names };
    this.acme.phase = "backoff";
    this.acme.nextAttempt = iso(this.#now() + 1_800_000);
  }

  /** Is an order running now? */
  get ordering(): boolean {
    return Boolean(this.acme && ACTIVE.includes(this.acme.phase));
  }
}
