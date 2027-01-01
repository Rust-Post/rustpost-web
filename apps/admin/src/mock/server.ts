import type { Alias, Domain, FieldError, Grant, User, UserDirectory } from "../api/types.ts";
import {
  DOMAINS,
  SERVER_VERSION,
  buildAliases,
  buildUsers,
  emptyDirectory,
  type MockAlias,
  type MockDomain,
  type MockUser,
} from "./data.ts";
import { MockAntispam } from "./antispam.ts";
import { MockEngine } from "./engine.ts";
import { MockAttachments } from "./attachments.ts";
import { MockDns, type DkimFailure } from "./dns.ts";
import { MockSetup } from "./setup.ts";
import { MockSieve } from "./sieve.ts";
import { MockBranding } from "./branding.ts";
import { MockServerSettings } from "./serverSettings.ts";
import { MockTls } from "./tls.ts";
import { MockTracking } from "./tracking.ts";

/**
 * An in-memory implementation of the admin API contract
 * (docs/admin-api.md) and the auth endpoints of docs/web-api.md, good enough
 * to develop and demo the console without the server.
 */
export interface MockServerOptions {
  /** Artificial latency in ms (a range), so loading states are visible. */
  latency?: [number, number];
  /** Keeps the signed-in account across reloads. */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  now?: () => number;
  /** The log gets new lines as time passes (see mock/tracking.ts). */
  liveLog?: boolean;
}

const SESSION_KEY = "rustpost.mock.admin.session";
const STARTED_SECONDS_AGO = 3 * 86_400 + 7 * 3600 + 42 * 60;

type Json = Record<string, unknown>;

function problem(status: number, code: string, title: string, extra: Json = {}): Response {
  return new Response(JSON.stringify({ type: "about:blank", title, status, code, ...extra }), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });
}

function invalid(errors: FieldError[]): Response {
  return problem(422, "request.invalid", "Invalid request", { errors });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const noContent = () => new Response(null, { status: 204 });

const ADDRESS = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const DOMAIN_NAME = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

function domainOf(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1).toLowerCase();
}

function encodeCursor(offset: number): string {
  return btoa(`o:${offset}`).replace(/=+$/, "");
}

function decodeCursor(cursor: string | null): number | null {
  if (!cursor) return 0;
  try {
    const match = /^o:(\d+)$/.exec(atob(cursor));
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

export class MockAdminServer {
  #domains: MockDomain[] = DOMAINS.map((domain) => ({ ...domain }));
  #users: MockUser[];
  #aliases: MockAlias[];
  #session: string | null;
  #failures = 0;
  #options: MockServerOptions;
  #seq = 100;
  #dns = new MockDns(DOMAINS);
  #antispam: MockAntispam;
  #engine: MockEngine;
  #tracking: MockTracking;
  #sieve: MockSieve;
  #attachments: MockAttachments;
  #branding = new MockBranding(() => this.#now());
  #serverSettings = new MockServerSettings(() => this.#now());
  #setup = new MockSetup();
  #tls: MockTls;

  constructor(options: MockServerOptions = {}) {
    this.#options = options;
    this.#antispam = new MockAntispam(() => this.#now());
    this.#sieve = new MockSieve(() => this.#now());
    this.#attachments = new MockAttachments(() => this.#now());
    this.#users = buildUsers(this.#now());
    this.#aliases = buildAliases(this.#users);
    this.#session = options.storage?.getItem(SESSION_KEY) ?? null;
    this.#tracking = new MockTracking({ now: () => this.#now(), liveLog: options.liveLog });
    this.#engine = new MockEngine({
      now: () => this.#now(),
      domains: () => this.#domains.map((domain) => domain.name),
      hasAddress: (address) => this.#users.some((user) => user.address === address) || this.#aliases.some((alias) => alias.address === address),
      thresholds: () => this.#antispam.thresholds(),
      senders: () => this.#antispam.senderList(),
      traceIds: () => this.#tracking.traces.filter((trace) => trace.direction === "inbound").map((trace) => trace.id),
    });
    this.#tls = new MockTls(() => this.#now(), () => this.#domains.map((domain) => domain.name));
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  /** Test helper: start signed in as this account. */
  signInAs(username: string | null): void {
    this.#setSession(username);
  }

  get users(): readonly MockUser[] {
    return this.#users;
  }

  /** Mail filters, with their test helpers. */
  get sieve(): MockSieve {
    return this.#sieve;
  }

  /** Blocked attachment types, with their test helpers. */
  get attachments(): MockAttachments {
    return this.#attachments;
  }

  /** The look of the web apps, with its test helpers. */
  get branding(): MockBranding {
    return this.#branding;
  }

  /** The server-wide settings, with their test helper. */
  get serverSettings(): MockServerSettings {
    return this.#serverSettings;
  }

  /** The first-run setup API, as a server in setup mode answers it. */
  get setup(): MockSetup {
    return this.#setup;
  }

  /** The content filter, with its test helpers. */
  get engine(): MockEngine {
    return this.#engine;
  }

  /** The server's certificate, with its test helpers. */
  get tls(): MockTls {
    return this.#tls;
  }

  /** The tracking center and the log, with their test helpers. */
  get tracking(): MockTracking {
    return this.#tracking;
  }

  async handle(url: string, init: RequestInit = {}): Promise<Response | null> {
    const parsed = new URL(url, "http://mock.invalid");
    const { pathname, searchParams } = parsed;
    if (!pathname.startsWith("/api/")) return null;
    const [min, max] = this.#options.latency ?? [0, 0];
    if (max > 0) await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
    // Like the network: a request aborted meanwhile never reaches the server
    // (React's development double-mount would otherwise count as two checks).
    if (init.signal?.aborted) throw new DOMException("The request was aborted", "AbortError");

    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    // Setup mode has its own token instead of sessions (docs/setup.md).
    if (pathname.startsWith("/api/setup/")) return this.#setup.handle(method, pathname, headers, init.body);
    let body: Json = {};
    /** A policy's body is read after its domain is checked, as the server does: its error waits here. */
    let bodyError: Response | null = null;
    const policyPut = method === "PUT" && /^\/api\/admin\/domains\/[^/]+\/attachments$/.test(pathname);
    if (method !== "GET") {
      if (headers.get("X-RustPost-Request") !== "1") {
        return problem(403, "csrf.missing_header", "Missing X-RustPost-Request header");
      }
      // `activate` may come without a body; everything else needs JSON,
      // except a training file, which is the body itself.
      const bodiless = init.body == null && /\/dkim\/[^/]+\/activate$/.test(pathname);
      const file = method === "POST" && pathname === "/api/admin/antispam/engine/train";
      const withBody = (method === "PUT" || method === "DELETE") && init.body != null;
      if (policyPut) {
        // Required, even empty: no body is no policy.
        if (!headers.get("Content-Type")?.startsWith("application/json")) bodyError = problem(400, "request.invalid", "Expected a JSON body");
        else {
          try {
            body = JSON.parse(String(init.body ?? "")) as Json;
          } catch {
            bodyError = problem(400, "request.invalid", "Expected a JSON body");
          }
        }
      } else if ((method === "POST" || method === "PATCH" || withBody) && !bodiless && !file) {
        if (!headers.get("Content-Type")?.startsWith("application/json")) {
          return problem(400, "request.invalid", "Expected a JSON body");
        }
        try {
          body = JSON.parse(String(init.body ?? "{}")) as Json;
        } catch {
          return problem(400, "request.invalid", "Malformed JSON");
        }
      }
    }

    switch (`${method} ${pathname}`) {
      case "POST /api/auth/login":
        return this.#login(body);
      case "POST /api/auth/logout":
        this.#setSession(null);
        return noContent();
      case "GET /api/auth/me": {
        const me = this.#me();
        return me
          ? json({ accountId: me.id, username: me.address, displayName: me.displayName, admin: me.grants.length > 0 })
          : this.#authRequired();
      }
    }

    if (!pathname.startsWith("/api/admin/")) return problem(404, "not_found", "Not found");
    if (pathname === "/api/admin/openapi.json" && method === "GET") {
      return json({ openapi: "3.1.0", info: { title: "RustPost admin API (mock)", version: SERVER_VERSION } });
    }
    const me = this.#me();
    if (!me) return this.#authRequired();
    if (me.grants.length === 0) return problem(403, "admin.forbidden", "Admin role required");

    const route = pathname.slice("/api/admin".length);
    const segments = route.split("/").filter(Boolean).map(decodeURIComponent);
    const [collection, key, sub] = segments;
    const actor = new Actor(me);

    if (route === "/me") {
      return json({ accountId: me.id, username: me.address, displayName: me.displayName, grants: me.grants });
    }
    if (route === "/overview" && method === "GET") return json(this.#overview(actor));

    if (collection === "antispam" && key === "engine") {
      return this.#engine.handle(actor, method, segments.slice(2), body, searchParams, init.body);
    }
    if (collection === "antispam") {
      // The whole section is for server admins.
      if (!actor.serverAdmin) return this.#forbidden();
      const answer = this.#antispam.handle(method, segments.slice(1), body, searchParams);
      if (answer.errors) return invalid(answer.errors);
      if (answer.status === 404) return problem(404, "not_found", "Not found");
      return answer.status === 204 ? noContent() : json(answer.body, answer.status);
    }
    if (collection === "sieve") {
      // Server defaults are for server admins only.
      if (key !== "settings" || sub !== undefined) return problem(404, "not_found", "Not found");
      if (!actor.serverAdmin) return this.#forbidden();
      return this.#answer(this.#sieve.handleSettings(method, body));
    }
    if (collection === "branding") {
      if (!actor.serverAdmin) return this.#forbidden();
      if (key !== undefined) return problem(404, "not_found", "Not found");
      return this.#answer(this.#branding.handle(method, body));
    }
    if (collection === "settings" || collection === "server") {
      if (!actor.serverAdmin) return this.#forbidden();
      if (key !== undefined) return problem(404, "not_found", "Not found");
      if (collection === "settings") return this.#answer(this.#serverSettings.handle(method, body));
      return method === "GET" ? json(this.#serverSettings.info) : problem(404, "not_found", "Not found");
    }
    if (collection === "tls") {
      // The certificate is the server's.
      if (!actor.serverAdmin) return this.#forbidden();
      const answer = this.#tls.handle(method, segments.slice(1), body);
      if ("body" in answer) return json(answer.body, answer.status);
      const { status, code, detail, errors, headers } = answer;
      const response = problem(status, code, code, { ...(detail ? { detail } : {}), ...(errors ? { errors } : {}) });
      for (const [name, value] of Object.entries(headers ?? {})) response.headers.set(name, value);
      return response;
    }
    if (collection === "tracking" || collection === "logs") return this.#tracking.handle(actor, method, segments, searchParams);

    if (collection === "domains") {
      if (key && sub === "sieve") {
        const target = this.#domain(key);
        if (!target) return problem(404, "not_found", "Unknown domain");
        if (segments.length > 3) return problem(404, "not_found", "Not found");
        if (!actor.manages(target.name)) return this.#forbidden();
        if (method !== "GET" && !actor.serverAdmin) return this.#forbidden();
        return this.#answer(this.#sieve.handleDomain(method, target.name, body));
      }
      if (key && sub === "attachments") {
        // Server admins and the domain's own admins read and change it (docs/attachments.md rule 10).
        // The role is checked first: a domain the caller doesn't administer gets 403 even when it doesn't exist.
        if (segments.length > 3) return problem(404, "not_found", "Not found");
        // As the server: the name lower-cased, without a trailing dot, for the role and the lookup alike.
        const name = key.trim().toLowerCase().replace(/\.$/, "");
        if (!actor.manages(name)) return this.#forbidden();
        const target = this.#domain(name);
        if (!target) return problem(404, "not_found", "Unknown domain");
        // The body only now, after the domain: a missing domain is 404 whatever the body holds.
        if (bodyError) return bodyError;
        // A body that is JSON but no object (null, a list, a number) is no policy at all.
        if (method === "PUT" && (body === null || typeof body !== "object" || Array.isArray(body))) {
          return problem(400, "request.invalid", "Expected a JSON object");
        }
        return this.#answer(this.#attachments.handle(method, target.name, body));
      }
      if (key && (sub === "dns" || sub === "dkim")) {
        const target = this.#domain(key);
        if (!target) return problem(404, "not_found", "Unknown domain");
        return this.#dnsRoute(actor, target, method, segments.slice(2), body);
      }
      const domain = key ? this.#domain(key) : undefined;
      if (key && !domain) return problem(404, "not_found", "Unknown domain");
      if (!actor.serverAdmin) return this.#forbidden();
      if (!key && method === "GET") return this.#list(this.#domains.map((d) => this.#domainView(d)), searchParams, (d) => d.name);
      if (!key && method === "POST") return this.#createDomain(body);
      if (!domain) return problem(404, "not_found", "Not found");
      if (!sub && method === "GET") return json(this.#domainView(domain));
      if (!sub && method === "DELETE") return this.#deleteDomain(domain);
    }

    if (collection === "users") {
      if (!key && method === "GET") {
        const domain = searchParams.get("domain");
        const directory = searchParams.get("directory");
        if (directory !== null && directory !== "hidden" && directory !== "visible") {
          return invalid([{ field: "directory", code: "value.invalid" }]);
        }
        const users = this.#users
          .filter((user) => actor.manages(domainOf(user.address)))
          .filter((user) => !domain || domainOf(user.address) === domain.toLowerCase())
          .filter((user) => !directory || user.directory.hidden === (directory === "hidden"))
          .map((user) => this.#userView(user));
        return this.#list(users, searchParams, (user) => `${user.address} ${user.displayName} ${user.aliases.join(" ")}`);
      }
      if (!key && method === "POST") return this.#createUser(actor, body);
      const user = this.#users.find((candidate) => candidate.id === key);
      if (!user) return problem(404, "not_found", "Unknown user");
      if (!actor.manages(domainOf(user.address))) return this.#forbidden();
      if (sub === "sieve") return this.#answer(this.#sieve.handleUser(method, user.id, user.address, segments.slice(3), body, actor.user.address));
      if (sub !== undefined) return problem(404, "not_found", "Not found");
      if (method === "GET") return json(this.#userView(user));
      if (!actor.mayChange(user)) return this.#forbidden();
      if (method === "PATCH") return this.#updateUser(actor, user, body);
      if (method === "DELETE") {
        if (!this.#serverAdminRemains(user, { deleted: true })) {
          return problem(409, "admin.last_server_admin", "The server would be left without an enabled server_admin");
        }
        this.#users = this.#users.filter((candidate) => candidate !== user);
        this.#aliases = this.#aliases.filter((alias) => alias.userId !== user.id);
        if (this.#session === user.address) this.#setSession(null);
        return noContent();
      }
    }

    if (collection === "aliases") {
      if (!key && method === "GET") {
        const domain = searchParams.get("domain");
        const aliases = this.#aliases
          .filter((alias) => actor.manages(domainOf(alias.address)))
          .filter((alias) => !domain || domainOf(alias.address) === domain.toLowerCase())
          .map((alias) => this.#aliasView(alias));
        return this.#list(aliases, searchParams, (alias) => `${alias.address} ${alias.userAddress}`);
      }
      if (!key && method === "POST") return this.#createAlias(actor, body);
      if (key && method === "DELETE") {
        const address = key.toLowerCase();
        const primary = this.#users.some((user) => user.address === address);
        if (!primary && !this.#aliases.some((alias) => alias.address === address)) return problem(404, "not_found", "Unknown alias");
        if (!actor.manages(domainOf(address))) return this.#forbidden();
        if (primary) return problem(409, "alias.primary", "A user's primary address cannot be deleted");
        this.#aliases = this.#aliases.filter((alias) => alias.address !== address);
        return noContent();
      }
    }

    return problem(404, "not_found", "Not found");
  }

  #answer(answer: { status: number; body?: unknown; errors?: FieldError[]; code?: string }): Response {
    if (answer.errors) return invalid(answer.errors);
    if (answer.status === 404) return problem(404, "not_found", "Not found");
    if (answer.code) return problem(answer.status, answer.code, answer.code);
    return answer.status === 204 ? noContent() : json(answer.body, answer.status);
  }

  #authRequired() {
    return problem(401, "auth.required", "Authentication required");
  }

  #forbidden() {
    return problem(403, "admin.forbidden", "Not allowed for this admin role");
  }

  #me(): MockUser | undefined {
    const user = this.#session ? this.#users.find((candidate) => candidate.address === this.#session) : undefined;
    return user && !user.disabled ? user : undefined;
  }

  #setSession(username: string | null) {
    this.#session = username;
    if (username) this.#options.storage?.setItem(SESSION_KEY, username);
    else this.#options.storage?.removeItem(SESSION_KEY);
  }

  #login(body: Json): Response {
    if (this.#failures >= 5) {
      return new Response(JSON.stringify({ type: "about:blank", title: "Too many attempts", status: 429, code: "auth.rate_limited" }), {
        status: 429,
        headers: { "Content-Type": "application/problem+json", "Retry-After": "60" },
      });
    }
    const username = String(body.username ?? "").trim().toLowerCase();
    const user = this.#users.find((candidate) => candidate.address === username);
    if (!user || user.disabled || user.password !== body.password) {
      this.#failures += 1;
      return problem(401, "auth.invalid_credentials", "Invalid credentials");
    }
    this.#failures = 0;
    user.lastLoginAt = new Date(this.#now()).toISOString();
    this.#setSession(user.address);
    return json({ accountId: user.id, username: user.address, displayName: user.displayName });
  }

  #domain(name: string): MockDomain | undefined {
    return this.#domains.find((domain) => domain.name === name.toLowerCase());
  }

  #domainView(domain: MockDomain): Domain {
    return {
      name: domain.name,
      users: this.#users.filter((user) => domainOf(user.address) === domain.name).length,
      aliases: this.#aliases.filter((alias) => domainOf(alias.address) === domain.name).length,
      createdAt: domain.createdAt,
    };
  }

  #userView(user: MockUser): User {
    return {
      id: user.id,
      address: user.address,
      displayName: user.displayName,
      disabled: user.disabled,
      quotaBytes: user.quotaBytes,
      usedBytes: user.usedBytes,
      aliases: this.#aliases.filter((alias) => alias.userId === user.id).map((alias) => alias.address).sort(),
      grants: user.grants.map((grant) => ({ ...grant })),
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt,
      directory: { ...user.directory },
    };
  }

  /**
   * Validates a `directory` object (contacts.md 6.1): left-out fields keep
   * their value, null or "" clears a text field. Answers the merged entry, or
   * the field errors.
   */
  #directory(current: UserDirectory, value: unknown): UserDirectory | FieldError[] {
    if (value === undefined) return current;
    if (value === null || typeof value !== "object" || Array.isArray(value)) return [{ field: "directory", code: "value.invalid" }];
    const input = value as Json;
    const errors: FieldError[] = [];
    const next: UserDirectory = { ...current };
    if (input.hidden !== undefined) {
      if (typeof input.hidden === "boolean") next.hidden = input.hidden;
      else errors.push({ field: "directory.hidden", code: "value.invalid" });
    }
    for (const field of ["givenName", "surname", "title", "department", "workPhone", "mobilePhone"] as const) {
      const raw = input[field];
      if (raw === undefined) continue;
      if (raw === null || raw === "") {
        next[field] = null;
        continue;
      }
      if (typeof raw !== "string") {
        errors.push({ field: `directory.${field}`, code: "value.invalid" });
        continue;
      }
      const text = raw.trim();
      const phone = field === "workPhone" || field === "mobilePhone";
      if (phone) {
        if ([...text].length > 40 || !/^[0-9 +()\-./]*$/.test(text)) errors.push({ field: `directory.${field}`, code: "phone.invalid" });
        else next[field] = text || null;
      } else if ([...text].length > 100 || /\p{Cc}/u.test(raw)) {
        errors.push({ field: `directory.${field}`, code: "value.invalid" });
      } else {
        next[field] = text || null;
      }
    }
    return errors.length > 0 ? errors : next;
  }

  #aliasView(alias: MockAlias): Alias {
    return {
      address: alias.address,
      userId: alias.userId,
      userAddress: this.#users.find((user) => user.id === alias.userId)?.address ?? "",
    };
  }

  #overview(actor: Actor) {
    const users = this.#users.filter((user) => actor.manages(domainOf(user.address)));
    return {
      version: SERVER_VERSION,
      uptimeSeconds: STARTED_SECONDS_AGO,
      domains: this.#domains.filter((domain) => actor.manages(domain.name)).length,
      users: users.length,
      messages: users.reduce((sum, user) => sum + user.messages, 0),
      storageBytes: users.reduce((sum, user) => sum + user.usedBytes, 0),
    };
  }

  #list<T>(items: T[], params: URLSearchParams, text: (item: T) => string): Response {
    const q = params.get("q")?.trim().toLowerCase() ?? "";
    const limitParam = Number(params.get("limit") ?? 50);
    if (!Number.isInteger(limitParam) || limitParam < 1) return invalid([{ field: "limit", code: "value.invalid" }]);
    const limit = Math.min(limitParam, 500);
    const offset = decodeCursor(params.get("cursor"));
    if (offset === null) return invalid([{ field: "cursor", code: "value.invalid" }]);
    const matching = q ? items.filter((item) => text(item).toLowerCase().includes(q)) : items;
    const sorted = [...matching].sort((a, b) => text(a).localeCompare(text(b)));
    const page = sorted.slice(offset, offset + limit);
    const next = offset + limit < sorted.length ? encodeCursor(offset + limit) : null;
    return json({ items: page, nextCursor: next, total: sorted.length });
  }

  #createDomain(body: Json): Response {
    const name = String(body.name ?? "").trim().toLowerCase().replace(/\.$/, "");
    if (!DOMAIN_NAME.test(name)) return invalid([{ field: "name", code: "domain.invalid" }]);
    if (this.#domain(name)) return invalid([{ field: "name", code: "domain.taken" }]);
    const domain = { name, createdAt: new Date(this.#now()).toISOString().replace(/\.\d{3}Z$/, "Z") };
    this.#domains.push(domain);
    return json(this.#domainView(domain), 201);
  }

  #deleteDomain(domain: MockDomain): Response {
    const view = this.#domainView(domain);
    if (view.users > 0 || view.aliases > 0) {
      return problem(409, "domain.not_empty", "The domain still has users or aliases", { users: view.users, aliases: view.aliases });
    }
    this.#domains = this.#domains.filter((candidate) => candidate !== domain);
    this.#dns.forget(domain.name);
    this.#attachments.forget(domain.name);
    return noContent();
  }

  /** `.../dns`, `.../dns/check` and the DKIM keys under `.../dkim`. */
  #dnsRoute(actor: Actor, domain: MockDomain, method: string, [section, selector, action, ...rest]: string[], body: Json): Response {
    const notFound = () => problem(404, "not_found", "Not found");
    if (section === "dns") {
      if (method !== "GET" || action) return notFound();
      if (!actor.manages(domain.name)) return this.#forbidden();
      if (!selector) return json(this.#dns.records(domain));
      return selector === "check" ? json(this.#dns.check(domain, this.#now())) : notFound();
    }
    if (!actor.serverAdmin) return this.#forbidden();
    if (rest.length > 0) return notFound();
    const answer = (result: object | null | DkimFailure, status = 200): Response => {
      if (result === "not_found") return problem(404, "not_found", "Unknown DKIM key");
      if (typeof result === "string") return problem(409, result, "The DKIM key is not in the state this needs");
      return result ? json(result, status) : noContent();
    };
    if (!selector) {
      if (method === "GET") return json(this.#dns.keys(domain));
      if (method !== "POST") return notFound();
      if (body.algorithm !== "rsa" && body.algorithm !== "ed25519") {
        return invalid([{ field: "algorithm", code: body.algorithm === undefined ? "value.required" : "value.invalid" }]);
      }
      return answer(this.#dns.createKey(domain, body.algorithm, this.#now()), 201);
    }
    if (action === "activate" && method === "POST") {
      if (body.force !== undefined && typeof body.force !== "boolean") return invalid([{ field: "force", code: "value.invalid" }]);
      return answer(this.#dns.activateKey(domain, selector, body.force === true, this.#now()));
    }
    if (!action && method === "DELETE") return answer(this.#dns.deleteKey(domain, selector));
    return notFound();
  }

  #addressErrors(address: string, field = "address"): FieldError[] {
    if (!address) return [{ field, code: "value.required" }];
    if (!ADDRESS.test(address)) return [{ field, code: "address.invalid" }];
    if (!this.#domain(domainOf(address))) return [{ field, code: "domain.unknown" }];
    const taken =
      this.#users.some((user) => user.address === address) || this.#aliases.some((alias) => alias.address === address);
    return taken ? [{ field, code: "address.taken" }] : [];
  }

  /** Parses `grants`, or returns field errors named like `grants[0].role`. */
  #parseGrants(value: unknown): Grant[] | FieldError[] {
    if (!Array.isArray(value)) return [{ field: "grants", code: "value.invalid" }];
    const grants: Grant[] = [];
    const errors: FieldError[] = [];
    (value as Json[]).forEach((entry, index) => {
      const scope = typeof entry?.scope === "string" ? entry.scope.toLowerCase() : "";
      if (entry?.role === "server_admin") {
        if (scope && scope !== "*") errors.push({ field: `grants[${index}].scope`, code: "grant.invalid" });
        else grants.push({ role: "server_admin", scope: "*" });
      } else if (entry?.role === "domain_admin") {
        if (!scope || scope === "*") errors.push({ field: `grants[${index}].scope`, code: "grant.invalid" });
        else if (!this.#domain(scope)) errors.push({ field: `grants[${index}].scope`, code: "domain.unknown" });
        else grants.push({ role: "domain_admin", scope });
      } else {
        errors.push({ field: `grants[${index}].role`, code: "grant.invalid" });
      }
    });
    return errors.length > 0 ? errors : grants;
  }

  /** False when the change would leave no enabled server_admin. */
  #serverAdminRemains(target: MockUser, change: { deleted?: boolean; disabled?: boolean; grants?: Grant[] }): boolean {
    return this.#users.some((user) => {
      if (user === target) {
        if (change.deleted) return false;
        const disabled = change.disabled ?? user.disabled;
        const grants = change.grants ?? user.grants;
        return !disabled && grants.some((grant) => grant.role === "server_admin");
      }
      return !user.disabled && user.grants.some((grant) => grant.role === "server_admin");
    });
  }

  #createUser(actor: Actor, body: Json): Response {
    const address = String(body.address ?? "").trim().toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    const errors = this.#addressErrors(address);
    if (typeof body.displayName !== "string" || !body.displayName.trim()) errors.push({ field: "displayName", code: "value.required" });
    if (!password) errors.push({ field: "password", code: "value.required" });
    else if (password.length < 10) errors.push({ field: "password", code: "password.weak" });
    if (errors.length === 0 && !actor.manages(domainOf(address))) return this.#forbidden();
    let grants: Grant[] = [];
    if (body.grants !== undefined) {
      const parsed = this.#parseGrants(body.grants);
      if (parsed.some((entry) => "field" in entry)) errors.push(...(parsed as FieldError[]));
      else if (parsed.length > 0 && !actor.serverAdmin) return this.#forbidden();
      else grants = parsed as Grant[];
    }
    const quota = body.quotaBytes;
    if (quota !== undefined && quota !== null && !(typeof quota === "number" && Number.isInteger(quota) && quota >= 0)) {
      errors.push({ field: "quotaBytes", code: "value.invalid" });
    }
    const directory = this.#directory(emptyDirectory(), body.directory);
    if (Array.isArray(directory)) errors.push(...directory);
    if (errors.length > 0 || Array.isArray(directory)) return invalid(errors);
    this.#seq += 1;
    const user: MockUser = {
      id: `0193b7d0-${this.#seq.toString(16).padStart(4, "0")}-7000-8000-${Date.now().toString(16).padStart(12, "0").slice(-12)}`,
      address,
      displayName: String(body.displayName ?? "").trim() || address.slice(0, address.indexOf("@")),
      password,
      disabled: false,
      quotaBytes: typeof quota === "number" ? quota : null,
      usedBytes: 0,
      messages: 0,
      grants,
      createdAt: new Date(this.#now()).toISOString().replace(/\.\d{3}Z$/, "Z"),
      lastLoginAt: null,
      directory,
    };
    this.#users.push(user);
    return json(this.#userView(user), 201);
  }

  #updateUser(actor: Actor, user: MockUser, body: Json): Response {
    const errors: FieldError[] = [];
    if (body.displayName !== undefined && (typeof body.displayName !== "string" || !body.displayName.trim())) {
      errors.push({ field: "displayName", code: "value.required" });
    }
    if (body.password !== undefined) {
      if (typeof body.password !== "string" || !body.password) errors.push({ field: "password", code: "value.required" });
      else if (body.password.length < 10) errors.push({ field: "password", code: "password.weak" });
    }
    if (body.disabled !== undefined && typeof body.disabled !== "boolean") errors.push({ field: "disabled", code: "value.invalid" });
    const quota = body.quotaBytes;
    if (quota !== undefined && quota !== null && !(typeof quota === "number" && Number.isInteger(quota) && quota >= 0)) {
      errors.push({ field: "quotaBytes", code: "value.invalid" });
    }
    let grants: Grant[] | undefined;
    if (body.grants !== undefined) {
      const parsed = this.#parseGrants(body.grants);
      if (parsed.some((entry) => "field" in entry)) errors.push(...(parsed as FieldError[]));
      else grants = parsed as Grant[];
    }
    const directory = this.#directory(user.directory, body.directory);
    if (Array.isArray(directory)) errors.push(...directory);
    if (errors.length > 0 || Array.isArray(directory)) return invalid(errors);
    if (grants && !actor.serverAdmin) {
      // Grants sent back unchanged are not a change.
      const key = (list: Grant[]) => list.map((grant) => `${grant.role}:${grant.scope}`).sort().join(",");
      if (key(grants) !== key(user.grants)) return this.#forbidden();
      grants = undefined;
    }
    const isSelf = user.id === actor.user.id;
    const losesOwnServerAdmin =
      isSelf &&
      user.grants.some((grant) => grant.role === "server_admin") &&
      ((grants && !grants.some((grant) => grant.role === "server_admin")) || body.disabled === true);
    const disabled = typeof body.disabled === "boolean" ? body.disabled : undefined;
    if (losesOwnServerAdmin || !this.#serverAdminRemains(user, { disabled, grants })) {
      return problem(409, "admin.last_server_admin", "The change would leave you or the server without server_admin");
    }
    if (typeof body.displayName === "string") user.displayName = body.displayName.trim() || user.displayName;
    if (typeof body.password === "string") user.password = body.password;
    if (typeof body.disabled === "boolean") user.disabled = body.disabled;
    if (quota !== undefined) user.quotaBytes = quota as number | null;
    if (grants) user.grants = grants;
    user.directory = directory;
    return json(this.#userView(user));
  }

  #createAlias(actor: Actor, body: Json): Response {
    const address = String(body.address ?? "").trim().toLowerCase();
    const errors = this.#addressErrors(address);
    const owner = this.#users.find((user) => user.id === body.userId);
    if (!body.userId) errors.push({ field: "userId", code: "value.required" });
    else if (!owner) errors.push({ field: "userId", code: "user.unknown" });
    if (errors.length > 0) return invalid(errors);
    if (!actor.manages(domainOf(address)) || !owner || !actor.manages(domainOf(owner.address))) return this.#forbidden();
    const alias = { address, userId: owner.id };
    this.#aliases.push(alias);
    return json(this.#aliasView(alias), 201);
  }
}

/** What the signed-in admin may touch. */
class Actor {
  readonly user: MockUser;
  readonly serverAdmin: boolean;
  readonly #domains: Set<string>;

  constructor(user: MockUser) {
    this.user = user;
    this.serverAdmin = user.grants.some((grant) => grant.role === "server_admin");
    this.#domains = new Set(user.grants.filter((grant) => grant.role === "domain_admin").map((grant) => grant.scope));
  }

  manages(domain: string): boolean {
    return this.serverAdmin || this.#domains.has(domain.toLowerCase());
  }

  /** A domain admin can't touch users with grants beyond their own domains. */
  mayChange(user: MockUser): boolean {
    if (this.serverAdmin) return true;
    return user.grants.every((grant) => grant.role === "domain_admin" && this.#domains.has(grant.scope));
  }
}
