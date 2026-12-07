import type {
  Email,
  EmailAddress,
  EmailBodyPart,
  EmailSubmission,
  Identity,
  Mailbox,
  ResultReference,
  Session,
} from "@rustpost/jmap-client";
import { MOCK_BLOBS, MOCK_SESSION_COOKIE } from "./blobs.ts";
import { CALENDARS, MockCalendar, PRINCIPALS, RUSTPOST_CALENDARS } from "./calendar.ts";
import { CONTACTS, MockContacts, RUSTPOST_CONTACTS } from "./contacts.ts";
import { CRYPTO, MockCrypto, cryptoSampleEmails, type MockCryptoOptions } from "./crypto.ts";
import { emailFromRaw, removeTopBcc } from "./cryptoDetect.ts";
import { DEMO_PASSWORD, DEMO_USERNAME, OTHER_ACCOUNT } from "./credentials.ts";
import { MockOAuth, type MockOAuthOptions } from "./oauth.ts";
import { listIdOf, MockSieve, RUSTPOST_SIEVE, SIEVE, VACATION, type MockSieveOptions } from "./sieve.ts";
import {
  ACCOUNT_ID,
  ME,
  arrivingEmail,
  buildEmails,
  identities as buildIdentities,
  mailboxes as buildMailboxes,
} from "./data.ts";

/**
 * An in-memory implementation of the web API contract (docs/web-api.md, v1
 * and "Webmail v2"), good enough to develop and demo the webmail without the
 * server.
 */
export interface MockServerOptions {
  /** Artificial latency in ms (a range), so loading states are visible. */
  latency?: [number, number];
  /** Persist the signed-in flag across reloads. */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  /** Deliver one new message after this many ms (0 = never). */
  arrivalAfterMs?: number;
  now?: () => number;
  /** False makes every submission fail with `forbiddenToSend`. */
  canSend?: boolean;
  /**
   * The real server sends through a queue: a message to a local recipient
   * lands in their inbox a moment after the send succeeds. 0 delivers at once.
   */
  deliveryDelayMs?: number;
  /**
   * Answer downloads of the sample blobs with placeholder bytes. In the
   * browser the dev-server middleware generates real files instead.
   */
  serveSampleBlobs?: boolean;
  /** The zone the sample calendar events are written in (the browser's by default). */
  calendarZone?: string;
  /** Filters and out of office: sample scripts, policy, suspension (sieve.md 5). */
  sieve?: Partial<Pick<MockSieveOptions, "seed" | "suspended" | "filters" | "vacation" | "redirect" | "runDurationMs">>;
  /** OpenPGP and S/MIME (docs/crypto.md 5); false hides the capability. */
  crypto?: false | (Pick<MockCryptoOptions, "noDemoKey" | "policy" | "argon2"> & { samples?: boolean });
  /** AI access (docs/mcp.md 6); false leaves `mcp` out of `Me` and the endpoints unanswered. */
  oauth?: false | Pick<MockOAuthOptions, "noGrants">;
  /**
   * True while another tab has replaced this browser's sign-in with
   * OTHER_ACCOUNT: the session cookie is shared, so `Me`, the JMAP session,
   * the mail methods and the consent decision then answer for that account.
   */
  signedInElsewhere?: () => boolean;
  /** True makes a consent decision take effect and then answer 502, as when the answer is lost on the way back. */
  decisionAnswerLost?: () => boolean;
}

const USERNAME = DEMO_USERNAME;
const PASSWORD = DEMO_PASSWORD;
const SIGNED_IN_KEY = "rustpost.mock.signedIn";
const SUBMISSION = "urn:ietf:params:jmap:submission";
export const MAX_UPLOAD_BYTES = 50_000_000;
const MAX_RECIPIENTS = 100;
const MAX_KEYWORDS = 30;
/** "1-<c>-<a>": the calendar and address book share states (contacts.md 5.1). */
const SESSION_STATE = "1-1-1";

type Json = Record<string, unknown>;
type SetError = { type: string; description?: string; properties?: string[]; notFound?: string[] };

class SetFailure extends Error {
  readonly error: SetError;
  constructor(error: SetError) {
    super(error.type);
    this.error = error;
  }
}

const fail = (type: string, properties?: string[], description?: string): never => {
  throw new SetFailure({ type, ...(properties ? { properties } : {}), ...(description ? { description } : {}) });
};

function problem(status: number, code: string, title: string): Response {
  return new Response(JSON.stringify({ type: "about:blank", title, status, code }), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** RFC 6901 pointer with the JMAP `*` extension (RFC 8620 §3.7). */
function resolvePointer(value: unknown, path: string): unknown {
  const tokens = path.split("/").slice(1).map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
  const walk = (current: unknown, rest: string[]): unknown => {
    if (rest.length === 0) return current;
    const [token, ...tail] = rest;
    if (token === "*" && Array.isArray(current)) {
      return current.flatMap((item) => {
        const result = walk(item, tail);
        return Array.isArray(result) ? result : [result];
      });
    }
    if (current && typeof current === "object" && token !== undefined && token in current) {
      return walk((current as Json)[token], tail);
    }
    throw new Error("invalidResultReference");
  };
  return walk(value, tokens);
}

function textPreview(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 256);
}

const ENTITIES = new Map([["nbsp", " "], ["amp", "&"], ["lt", "<"], ["gt", ">"]]);

function htmlToText(html: string): string {
  return (
    html
      .replace(/<style[\s\S]*?<\/style[^>]*>/gi, " ")
      .replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|blockquote|h\d)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      // One pass, so "&amp;lt;" becomes "&lt;" and not "<".
      .replace(/&([a-z]+);/gi, (_, name: string) => ENTITIES.get(name.toLowerCase()) ?? " ")
  );
}

async function bytesOf(body: unknown): Promise<ArrayBuffer> {
  if (body instanceof ArrayBuffer) return body;
  if (ArrayBuffer.isView(body)) return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer;
  if (typeof body === "string") return new TextEncoder().encode(body).buffer as ArrayBuffer;
  if (body && typeof body === "object" && "arrayBuffer" in body && typeof body.arrayBuffer === "function") {
    return (await (body as Blob).arrayBuffer()) as ArrayBuffer;
  }
  if (typeof FileReader !== "undefined" && body instanceof Blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(body);
    });
  }
  return new ArrayBuffer(0);
}

const KEYWORD = /^[\x21-\x7e]{1,255}$/;
const FORBIDDEN_KEYWORD_CHARS = /[()\]{%*"\\]/;

export interface StoredBlob {
  id: string;
  type: string;
  size: number;
  data: ArrayBuffer;
}

export class MockServer {
  #emails: Email[];
  #mailboxes: Mailbox[];
  #identities: Identity[];
  #submissions: EmailSubmission[] = [];
  #blobs = new Map<string, StoredBlob>();
  #state = 1;
  #identityState = 1;
  #counter = 0;
  #failures = 0;
  #signedIn: boolean;
  #options: MockServerOptions;
  #arrived = false;
  #startedAt: number;
  readonly calendar: MockCalendar;
  readonly contacts: MockContacts;
  readonly sieve: MockSieve;
  readonly crypto: MockCrypto | null;
  readonly oauth: MockOAuth | null;
  /** Every JMAP request body, in order, for tests. */
  readonly requests: { using: string[]; methodCalls: [string, Json, string][] }[] = [];

  constructor(options: MockServerOptions = {}) {
    this.#options = options;
    const now = options.now?.() ?? Date.now();
    this.#startedAt = now;
    this.#mailboxes = buildMailboxes();
    this.calendar = new MockCalendar({
      now: () => this.#now(),
      zone: options.calendarZone,
      mailboxRole: (emailId) => {
        const email = this.#emails.find((candidate) => candidate.id === emailId);
        return this.#mailboxes.find((mailbox) => email?.mailboxIds[mailbox.id])?.role ?? null;
      },
    });
    this.crypto =
      options.crypto === false
        ? null
        : new MockCrypto({
            ...options.crypto,
            now: () => this.#now(),
            ownAddresses: () => this.#identities.map((identity) => identity.email),
            storeBlob: (id, data, type) => this.#blobs.set(id, { id, type, size: data.length, data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer }),
          });
    this.contacts = new MockContacts({
      now: () => this.#now(),
      blob: (id) => this.#blobs.get(id),
      sessionAccounts: () => this.calendar.sharers().map((user) => user.accountId),
    });
    const inbox = this.#mailboxes.find((mailbox) => mailbox.role === "inbox")!.id;
    this.#emails = [...buildEmails(now), ...this.calendar.emails(), ...(this.crypto && options.crypto && options.crypto.samples ? cryptoSampleEmails(now, inbox) : [])];
    this.sieve = new MockSieve({
      ...options.sieve,
      now: () => this.#now(),
      mailboxes: () => this.#mailboxes,
      blob: (id) => this.#blobs.get(id)?.data,
      countIn: (mailboxId) => this.#emails.filter((email) => email.mailboxIds[mailboxId]).length,
    });
    this.#identities = buildIdentities();
    this.oauth =
      options.oauth === false
        ? null
        : new MockOAuth({
            ...options.oauth,
            now: () => this.#now(),
            origin: () => (typeof window !== "undefined" && window.location.origin.startsWith("http") ? window.location.origin : "https://mail.example.test"),
            accountId: () => this.#me().accountId,
            storage: options.storage,
          });
    this.#signedIn = options.storage?.getItem(SIGNED_IN_KEY) === "1";
  }

  get emails(): readonly Email[] {
    return this.#emails;
  }

  get mailboxes(): readonly Mailbox[] {
    return this.#mailboxes;
  }

  get identities(): readonly Identity[] {
    return this.#identities;
  }

  get submissions(): readonly EmailSubmission[] {
    return this.#submissions;
  }

  blob(id: string): StoredBlob | undefined {
    return this.#blobs.get(id);
  }

  /** Test hook: replace emails (for example, to build real threads). */
  mutateEmails(change: (emails: Email[]) => Email[]): void {
    this.#emails = change(this.#emails);
    this.#state++;
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  #nextId(prefix: string): string {
    this.#counter++;
    return `${prefix}${this.#counter.toString(36)}x${(this.#counter * 7919) % 997}`;
  }

  async handle(url: string, init: RequestInit = {}): Promise<Response | null> {
    const { pathname, searchParams } = new URL(url, "http://mock.invalid");
    const method = (init.method ?? "GET").toUpperCase();
    // Public, like the real one: the MCP address the server announces.
    if (this.oauth && method === "GET" && pathname === "/.well-known/oauth-protected-resource/mcp") {
      return json({ resource: `${globalThis.location?.origin ?? "http://mock.invalid"}/mcp` });
    }
    if (!/^\/(api|jmap)\//.test(pathname) && pathname !== "/.well-known/jmap") return null;
    if (pathname.startsWith("/jmap/download/")) {
      // The sample protected messages are generated on first use.
      if (this.crypto && /\/M?Ecr\d/.test(pathname)) await this.crypto.ready();
      return this.#download(pathname);
    }
    const [min, max] = this.#options.latency ?? [0, 0];
    if (max > 0) await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
    this.#maybeDeliver();

    const headers = new Headers(init.headers);
    if ((method === "POST" || method === "DELETE") && headers.get("X-RustPost-Request") !== "1") {
      return problem(403, "csrf.missing_header", "Missing X-RustPost-Request header");
    }
    const upload = /^\/jmap\/upload\/([^/]+)\/?$/.exec(pathname);
    if (upload && method === "POST") {
      if (!this.#signedIn) return problem(401, "auth.required", "Authentication required");
      const target = decodeURIComponent(upload[1] ?? "");
      // The account of whoever holds the session; for the demo user also a shared
      // account, when the user may write one of its books (contacts.md 5.8).
      const own = this.#accountId();
      if (target !== own && (own !== ACCOUNT_ID || !this.contacts.mayUploadTo(target))) return problem(404, "not_found", "Not found");
      return this.#upload(init.body, headers.get("Content-Type") ?? "application/octet-stream", target);
    }
    if (method === "POST" && !headers.get("Content-Type")?.startsWith("application/json")) {
      return problem(400, "request.invalid", "Expected a JSON body");
    }
    let body: Json = {};
    if (method === "POST") {
      try {
        body = JSON.parse(String(init.body ?? "{}")) as Json;
      } catch {
        return problem(400, "request.invalid", "Malformed JSON");
      }
    }

    switch (`${method} ${pathname}`) {
      case "POST /api/auth/login":
        return this.#login(body);
      case "POST /api/auth/logout":
        this.#setSignedIn(false);
        return new Response(null, { status: 204 });
      case "GET /api/auth/me":
        return this.#signedIn ? json(this.#me()) : problem(401, "auth.required", "Authentication required");
    }
    if (!this.#signedIn) return problem(401, "auth.required", "Authentication required");
    switch (`${method} ${pathname}`) {
      case "GET /jmap/session":
      case "GET /.well-known/jmap":
        return json(this.#session());
      case "POST /jmap/api":
        return json(await this.#api(body));
    }
    if (this.oauth) {
      const answer = (result: ReturnType<MockOAuth["check"]>) => ("problem" in result ? problem(result.status ?? 400, ...result.problem) : json(result.body, result.status));
      const grant = /^\/api\/oauth\/grants\/([^/]+)$/.exec(pathname);
      if (grant && method === "DELETE") {
        const refused = this.oauth.remove(decodeURIComponent(grant[1] ?? ""), searchParams.get("accountId"));
        return refused ? problem(refused.status ?? 400, ...refused.problem) : new Response(null, { status: 204 });
      }
      switch (`${method} ${pathname}`) {
        case "POST /api/oauth/authorize/check":
          return answer(this.oauth.check(body));
        case "POST /api/oauth/authorize/decide": {
          const decided = this.oauth.decide(body);
          return this.#options.decisionAnswerLost?.() ? problem(502, "server.error", "Bad gateway") : answer(decided);
        }
        case "GET /api/oauth/grants":
          return json(this.oauth.list());
      }
    }
    return problem(404, "not_found", "Not found");
  }

  async #upload(body: unknown, type: string, accountId = ACCOUNT_ID): Promise<Response> {
    const data = await bytesOf(body);
    if (data.byteLength > MAX_UPLOAD_BYTES) return problem(413, "request.invalid", "Upload too large");
    const id = this.#nextId("B");
    this.#blobs.set(id, { id, type, size: data.byteLength, data });
    return json({ accountId, blobId: id, type, size: data.byteLength }, 201);
  }

  #download(pathname: string): Response | null {
    const match = /^\/jmap\/download\/([^/]+)\/([^/]+)\/([^/?]+)/.exec(pathname);
    if (!match) return null;
    const blobId = decodeURIComponent(match[2] ?? "");
    const stored = this.#blobs.get(blobId);
    if (stored) {
      if (!this.#signedIn) return problem(401, "auth.required", "Authentication required");
      return new Response(stored.data.slice(0), {
        status: 200,
        headers: {
          "Content-Type": stored.type,
          "Content-Disposition": "attachment",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox",
        },
      });
    }
    const contact = this.#signedIn ? this.contacts.download(blobId) : null;
    if (contact) {
      const body = typeof contact.body === "string" ? new TextEncoder().encode(contact.body) : contact.body;
      return new Response(body.slice(0), {
        status: 200,
        headers: {
          "Content-Type": contact.type,
          "Content-Disposition": "attachment",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox",
        },
      });
    }
    const script = this.sieve.download(blobId);
    if (script !== null) {
      if (!this.#signedIn) return problem(401, "auth.required", "Authentication required");
      return new Response(new TextEncoder().encode(script), { status: 200, headers: { "Content-Type": "application/sieve", "X-Content-Type-Options": "nosniff" } });
    }
    const sample = MOCK_BLOBS.find((candidate) => candidate.id === blobId);
    if (sample && this.#options.serveSampleBlobs) {
      return new Response(new TextEncoder().encode(`sample ${sample.name}`), {
        status: 200,
        headers: { "Content-Type": sample.type },
      });
    }
    return null; // served by the dev server
  }

  /** The mail account of whoever holds the session: a request that names another one is refused, as on the server. */
  #accountId(): string {
    return this.#options.signedInElsewhere?.() ? OTHER_ACCOUNT.accountId : ACCOUNT_ID;
  }

  #me() {
    const mcp = this.oauth ? { mcp: true } : {};
    if (this.#options.signedInElsewhere?.()) return { ...OTHER_ACCOUNT, admin: false, ...mcp };
    return { accountId: ACCOUNT_ID, username: USERNAME, displayName: ME.name, admin: true, ...mcp };
  }

  #setSignedIn(value: boolean) {
    this.#signedIn = value;
    if (value) this.#options.storage?.setItem(SIGNED_IN_KEY, "1");
    else this.#options.storage?.removeItem(SIGNED_IN_KEY);
    if (typeof document !== "undefined") {
      document.cookie = value
        ? `${MOCK_SESSION_COOKIE}=1; Path=/; SameSite=Strict`
        : `${MOCK_SESSION_COOKIE}=; Path=/; Max-Age=0; SameSite=Strict`;
    }
  }

  #login(body: Json): Response {
    if (typeof body.username !== "string" || typeof body.password !== "string") {
      return problem(400, "request.invalid", "username and password are required");
    }
    if (this.#failures >= 5) return problem(429, "auth.rate_limited", "Too many attempts");
    if (body.username.trim().toLowerCase() !== USERNAME || body.password !== PASSWORD) {
      this.#failures++;
      return problem(401, "auth.invalid_credentials", "Invalid credentials");
    }
    this.#failures = 0;
    this.#setSignedIn(true);
    return json(this.#me());
  }

  #session(): Session {
    const own = this.#accountId();
    const { username } = this.#me();
    return {
      capabilities: {
        "urn:ietf:params:jmap:core": { maxSizeUpload: MAX_UPLOAD_BYTES, maxCallsInRequest: 16, maxObjectsInGet: 256 },
        "urn:ietf:params:jmap:mail": { mayCreateTopLevelMailbox: true },
        [SUBMISSION]: { maxDelayedSend: 0, submissionExtensions: {} },
        [CALENDARS]: {},
        [PRINCIPALS]: {},
        [RUSTPOST_CALENDARS]: {},
        [CONTACTS]: {},
        [RUSTPOST_CONTACTS]: {},
        ...this.sieve.sessionCapabilities(),
        ...(this.crypto ? { [CRYPTO]: this.crypto.sessionCapability() } : {}),
      },
      accounts: {
        [own]: {
          name: username,
          isPersonal: true,
          isReadOnly: false,
          accountCapabilities: { [SUBMISSION]: { maxDelayedSend: 0, submissionExtensions: {} }, ...this.calendar.ownCapabilities(), ...this.contacts.ownCapabilities(), ...this.sieve.ownCapabilities(), ...(this.crypto ? { [CRYPTO]: this.crypto.accountCapability() } : {}) },
        },
        ...this.#sharedAccounts(),
        ...this.contacts.directoryAccount(),
      } as Session["accounts"],
      primaryAccounts: {
        "urn:ietf:params:jmap:core": own,
        "urn:ietf:params:jmap:mail": own,
        [SUBMISSION]: own,
        [CALENDARS]: own,
        [PRINCIPALS]: own,
        [RUSTPOST_CALENDARS]: own,
        [CONTACTS]: own,
        [RUSTPOST_CONTACTS]: own,
        [SIEVE]: own,
        [VACATION]: own,
        [RUSTPOST_SIEVE]: own,
        ...(this.crypto ? { [CRYPTO]: own } : {}),
      },
      username,
      apiUrl: "/jmap/api",
      downloadUrl: "/jmap/download/{accountId}/{blobId}/{name}?type={type}",
      uploadUrl: "/jmap/upload/{accountId}/",
      eventSourceUrl: "/jmap/eventsource?types={types}&closeafter={closeafter}&ping={ping}",
      state: SESSION_STATE,
    };
  }

  /**
   * One account per user who shares a calendar or an address book. A user who
   * shares both gets one account with both capabilities; it is read-only only
   * when every share from that owner is read-only (contacts.md 5.1).
   */
  #sharedAccounts(): Record<string, Json> {
    const merged: Record<string, Json> = {};
    const calendars = this.calendar.sharedAccounts() as Record<string, { name: string; isReadOnly: boolean; accountCapabilities: Json }>;
    const contacts = this.contacts.sharedAccounts();
    for (const id of new Set([...Object.keys(calendars), ...Object.keys(contacts)])) {
      const parts = [calendars[id], contacts[id]].filter((part) => part !== undefined);
      merged[id] = {
        name: parts[0]!.name,
        isPersonal: false,
        isReadOnly: parts.every((part) => part.isReadOnly),
        accountCapabilities: Object.assign({}, ...parts.map((part) => part.accountCapabilities)),
      };
    }
    return merged;
  }

  #maybeDeliver() {
    const after = this.#options.arrivalAfterMs ?? 0;
    const now = this.#now();
    if (!this.#arrived && after > 0 && now - this.#startedAt >= after) {
      this.#arrived = true;
      this.#emails = [arrivingEmail(now), ...this.#emails];
      this.#state++;
    }
  }

  async #api(request: Json) {
    const calls = (request.methodCalls ?? []) as [string, Json, string][];
    const using = Array.isArray(request.using) ? (request.using as string[]) : [];
    this.requests.push({ using, methodCalls: calls });
    const capabilities = new Set(using);
    const responses: [string, Json, string][] = [];
    /** Creation ids (RFC 8620 §5.3) of this request, mapped to the real ids. */
    const created = new Map<string, string>();
    for (const [name, rawArgs, callId] of calls) {
      try {
        if ((name.startsWith("Identity/") || name.startsWith("EmailSubmission/")) && !capabilities.has(SUBMISSION)) {
          throw new Error("unknownMethod");
        }
        const args = this.#resolveReferences(rawArgs, responses);
        for (const [responseName, response] of await this.#call(name, args, created, capabilities)) {
          responses.push([responseName, response, callId]);
        }
      } catch (error) {
        const type = error instanceof Error ? error.message : "serverFail";
        responses.push(["error", { type }, callId]);
      }
    }
    return { methodResponses: responses, sessionState: SESSION_STATE };
  }

  #resolveReferences(args: Json, responses: [string, Json, string][]): Json {
    const resolved: Json = {};
    for (const [key, value] of Object.entries(args)) {
      if (key.startsWith("#")) {
        const ref = value as ResultReference;
        const source = responses.find(([name, , id]) => id === ref.resultOf && name === ref.name);
        if (!source) throw new Error("invalidResultReference");
        resolved[key.slice(1)] = resolvePointer(source[1], ref.path);
      } else {
        resolved[key] = value;
      }
    }
    return resolved;
  }

  #counts(mailbox: Mailbox): Mailbox {
    const inBox = this.#emails.filter((email) => email.mailboxIds[mailbox.id]);
    const unread = inBox.filter((email) => !email.keywords.$seen).length;
    return { ...mailbox, totalEmails: inBox.length, unreadEmails: unread, totalThreads: inBox.length, unreadThreads: unread };
  }

  #pick<T extends object>(object: T, properties: unknown): Partial<T> {
    if (!Array.isArray(properties)) return object;
    return Object.fromEntries(properties.filter((p): p is string => typeof p === "string" && p in object).map((p) => [p, (object as Json)[p]])) as Partial<T>;
  }

  async #call(name: string, args: Json, created: Map<string, string>, using: ReadonlySet<string>): Promise<[string, Json][]> {
    if (this.contacts.handles(name)) return this.contacts.call(name, args, created, using);
    if (this.calendar.handles(name)) return this.calendar.call(name, args, created, using);
    if (this.sieve.handles(name)) return this.sieve.call(name, args, created, using);
    if (this.crypto?.handles(name)) {
      if (!using.has(CRYPTO)) throw new Error("unknownMethod");
      return this.crypto.call(name, args);
    }
    if (args.accountId !== this.#accountId()) throw new Error("accountNotFound");
    const state = String(this.#state);
    switch (name) {
      case "Mailbox/get": {
        const list = this.#mailboxes.map((mailbox) => this.#pick(this.#counts(mailbox), args.properties));
        return [[name, { accountId: this.#accountId(), state: `m${state}`, list, notFound: [] }]];
      }
      case "Mailbox/set":
        return [[name, this.#mailboxSet(args, created)]];
      case "Email/query":
        return [[name, this.#emailQuery(args, state)]];
      case "Email/get": {
        const ids = args.ids === null || args.ids === undefined ? this.#emails.map((e) => e.id) : (args.ids as string[]);
        const list: Json[] = [];
        const notFound: string[] = [];
        for (const rawId of ids) {
          const id = rawId.startsWith("#") ? (created.get(rawId.slice(1)) ?? rawId) : rawId;
          const email = this.#emails.find((candidate) => candidate.id === id);
          if (!email) {
            notFound.push(rawId);
            continue;
          }
          const wantsBodies = args.fetchAllBodyValues || args.fetchHTMLBodyValues || args.fetchTextBodyValues;
          const copy: Email = { ...email, bodyValues: wantsBodies ? email.bodyValues : {}, security: email.security ?? null };
          // `security` exists only with the crypto capability in `using` (crypto.md 5.2).
          const properties = Array.isArray(args.properties) ? (args.properties as string[]) : Object.keys(copy).filter((key) => key !== "security");
          if (properties.includes("security") && !(this.crypto && using.has(CRYPTO))) throw new Error("invalidArguments");
          const unknownHeader = properties.find((property) => property.startsWith("header:") && property !== "header:List-Id:asText");
          if (unknownHeader) throw new Error("invalidArguments");
          const picked = this.#pick(copy, properties) as Json;
          if (properties.includes("header:List-Id:asText")) picked["header:List-Id:asText"] = listIdOf(email);
          list.push(picked);
        }
        return [[name, { accountId: this.#accountId(), state: `e${state}`, list, notFound }]];
      }
      case "Email/set":
        return [[name, this.#emailSet(args, created)]];
      case "Email/import":
        return [[name, await this.#emailImport(args, created)]];
      case "Thread/get": {
        const ids = (args.ids as string[] | null) ?? [];
        const list = ids
          .filter((id) => this.#emails.some((email) => email.threadId === id))
          .map((id) => ({
            id,
            emailIds: this.#emails
              .filter((email) => email.threadId === id)
              .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
              .map((email) => email.id),
          }));
        const notFound = ids.filter((id) => !list.some((thread) => thread.id === id));
        return [[name, { accountId: this.#accountId(), state: `t${state}`, list, notFound }]];
      }
      case "Identity/get": {
        const ids = args.ids as string[] | null | undefined;
        const list = this.#identities.filter((identity) => !ids || ids.includes(identity.id)).map((identity) => this.#pick(identity, args.properties));
        const notFound = (ids ?? []).filter((id) => !this.#identities.some((identity) => identity.id === id));
        return [[name, { accountId: this.#accountId(), state: `i${this.#identityState}`, list, notFound }]];
      }
      case "Identity/set":
        return [[name, this.#identitySet(args)]];
      case "EmailSubmission/get": {
        const ids = args.ids as string[] | null | undefined;
        const list = this.#submissions.filter((submission) => !ids || ids.includes(submission.id));
        return [[name, { accountId: this.#accountId(), state: `s${state}`, list, notFound: [] }]];
      }
      case "EmailSubmission/set":
        return this.#submissionSet(args, created);
      case "Mailbox/changes":
      case "Email/changes":
      case "Email/queryChanges":
        throw new Error("cannotCalculateChanges");
      default:
        throw new Error("unknownMethod");
    }
  }

  #emailQuery(args: Json, state: string): Json {
    const filter = (args.filter ?? {}) as Json;
    const unknown = Object.keys(filter).filter((key) => key !== "inMailbox" && key !== "text");
    if (unknown.length > 0 || typeof filter.inMailbox !== "string") throw new Error("unsupportedFilter");
    const sort = args.sort as { property: string; isAscending?: boolean }[] | undefined;
    if (sort && (sort.length !== 1 || sort[0]?.property !== "receivedAt" || sort[0]?.isAscending !== false)) {
      throw new Error("unsupportedSort");
    }
    const text = typeof filter.text === "string" ? filter.text.toLocaleLowerCase() : "";
    const matches = this.#emails
      .filter((email) => email.mailboxIds[filter.inMailbox as string])
      .filter((email) => {
        if (!text) return true;
        const haystack = [email.subject, ...[...(email.from ?? []), ...(email.to ?? []), ...(email.cc ?? [])].flatMap((a) => [a.name, a.email])]
          .filter(Boolean)
          .join(" ")
          .toLocaleLowerCase();
        return haystack.includes(text);
      })
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
    const position = Math.max(0, Number(args.position ?? 0));
    const limit = Math.min(256, Number(args.limit ?? 256));
    const ids = matches.slice(position, position + limit).map((email) => email.id);
    return {
      accountId: this.#accountId(),
      queryState: `q${state}`,
      canCalculateChanges: false,
      position,
      ids,
      ...(args.calculateTotal ? { total: matches.length } : {}),
    };
  }

  /** Runs one set operation per id and sorts the outcome into the RFC 8620 §5.3 shape. */
  #setResponse(prefix: string, args: Json, created: Map<string, string>, ops: {
    create?: (id: string, object: Json) => Json;
    update?: (id: string, patch: Json) => void;
    destroy?: (id: string) => void;
  }): Json {
    const oldState = `${prefix}${this.#state}`;
    const result: Record<string, Json | string[] | null> = {
      created: null, updated: null, destroyed: null, notCreated: null, notUpdated: null, notDestroyed: null,
    };
    const add = (key: string, id: string, value: unknown) => {
      result[key] ??= {};
      (result[key] as Json)[id] = value;
    };
    let changed = false;
    const resolve = (id: string) => (id.startsWith("#") ? (created.get(id.slice(1)) ?? id) : id);
    for (const [creationId, object] of Object.entries((args.create ?? {}) as Record<string, Json>)) {
      try {
        if (!ops.create) fail("forbidden");
        const answer = ops.create!(creationId, object);
        created.set(creationId, String(answer.id));
        add("created", creationId, answer);
        changed = true;
      } catch (error) {
        if (!(error instanceof SetFailure)) throw error;
        add("notCreated", creationId, error.error);
      }
    }
    for (const [rawId, patch] of Object.entries((args.update ?? {}) as Record<string, Json>)) {
      try {
        if (!ops.update) fail("forbidden");
        ops.update!(resolve(rawId), patch);
        add("updated", rawId, null);
        changed = true;
      } catch (error) {
        if (!(error instanceof SetFailure)) throw error;
        add("notUpdated", rawId, error.error);
      }
    }
    for (const rawId of (args.destroy ?? []) as string[]) {
      try {
        if (!ops.destroy) fail("forbidden");
        ops.destroy!(resolve(rawId));
        result.destroyed = [...((result.destroyed as string[] | null) ?? []), rawId];
        changed = true;
      } catch (error) {
        if (!(error instanceof SetFailure)) throw error;
        add("notDestroyed", rawId, error.error);
      }
    }
    if (changed) this.#state++;
    return { accountId: this.#accountId(), oldState, newState: `${prefix}${this.#state}`, ...result };
  }

  // Mailboxes -----------------------------------------------------------------

  #mailbox(id: string): Mailbox {
    return this.#mailboxes.find((mailbox) => mailbox.id === id) ?? fail("notFound");
  }

  #checkName(name: unknown, parentId: string | null, selfId: string | null): string {
    if (typeof name !== "string" || !name.trim()) fail("invalidProperties", ["name"], "A name is required");
    const trimmed = (name as string).trim();
    if (trimmed.includes("/") || /[\u0000-\u001f\u007f]/.test(trimmed) || trimmed.length > 255) {
      fail("invalidProperties", ["name"], "Names are 1 to 255 characters without / or control characters");
    }
    if (parentId === null && trimmed.toUpperCase() === "INBOX" && selfId !== this.#mailboxes.find((m) => m.role === "inbox")?.id) {
      fail("invalidProperties", ["name"], "INBOX is taken");
    }
    const clash = this.#mailboxes.some((mailbox) => mailbox.id !== selfId && mailbox.parentId === parentId && mailbox.name === trimmed);
    if (clash) fail("invalidProperties", ["name"], "A sibling already has this name");
    return trimmed;
  }

  #checkParent(parentId: unknown, selfId: string | null): string | null {
    if (parentId === null || parentId === undefined) return null;
    if (typeof parentId !== "string" || !this.#mailboxes.some((mailbox) => mailbox.id === parentId)) {
      fail("invalidProperties", ["parentId"], "No such parent");
    }
    // A mailbox cannot move inside itself or one of its descendants.
    for (let cursor: string | null = parentId as string; cursor; cursor = this.#mailbox(cursor).parentId) {
      if (cursor === selfId) fail("invalidProperties", ["parentId"], "That would make a loop");
    }
    return parentId as string;
  }

  #mailboxSet(args: Json, created: Map<string, string>): Json {
    const removeEmails = args.onDestroyRemoveEmails === true;
    return this.#setResponse("m", args, created, {
      create: (_creationId, object) => {
        const unknown = Object.keys(object).filter((key) => !["name", "parentId", "isSubscribed", "role"].includes(key));
        if (unknown.length > 0) fail("invalidProperties", unknown);
        if (object.role !== undefined && object.role !== null) fail("invalidProperties", ["role"], "role may only be null");
        const rawParent = typeof object.parentId === "string" && object.parentId.startsWith("#") ? created.get(object.parentId.slice(1)) : object.parentId;
        if (typeof object.parentId === "string" && object.parentId.startsWith("#") && !rawParent) fail("invalidProperties", ["parentId"]);
        const parentId = this.#checkParent(rawParent, null);
        const name = this.#checkName(object.name, parentId, null);
        const id = this.#nextId("M");
        const template = buildMailboxes().find((mailbox) => mailbox.role === null)!;
        this.#mailboxes.push({
          ...template,
          id,
          name,
          parentId,
          role: null,
          sortOrder: 20,
          isSubscribed: object.isSubscribed !== false,
        });
        return { id, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0, myRights: template.myRights, sortOrder: 20 };
      },
      update: (id, patch) => {
        const mailbox = this.#mailbox(id);
        const next = { ...mailbox };
        for (const [property, value] of Object.entries(patch)) {
          if (property === "name" || property === "parentId") {
            if (mailbox.role) fail("forbidden", undefined, "Special folders cannot be renamed or moved");
          } else if (property !== "isSubscribed") {
            fail("invalidProperties", [property]);
          }
          if (property === "parentId") next.parentId = this.#checkParent(value, id);
          if (property === "isSubscribed") next.isSubscribed = value === true;
        }
        if ("name" in patch || "parentId" in patch) next.name = this.#checkName("name" in patch ? patch.name : mailbox.name, next.parentId, id);
        this.#mailboxes = this.#mailboxes.map((candidate) => (candidate.id === id ? next : candidate));
      },
      destroy: (id) => {
        const mailbox = this.#mailbox(id);
        if (mailbox.role) fail("forbidden", undefined, "Special folders cannot be deleted");
        if (this.#mailboxes.some((candidate) => candidate.parentId === id)) fail("mailboxHasChild");
        const inside = this.#emails.filter((email) => email.mailboxIds[id]);
        if (inside.length > 0 && !removeEmails) fail("mailboxHasEmail");
        this.#emails = this.#emails.flatMap((email) => {
          if (!email.mailboxIds[id]) return [email];
          const mailboxIds = { ...email.mailboxIds };
          delete mailboxIds[id];
          // Emails left in no mailbox are destroyed.
          return Object.keys(mailboxIds).length > 0 ? [{ ...email, mailboxIds }] : [];
        });
        this.#mailboxes = this.#mailboxes.filter((candidate) => candidate.id !== id);
      },
    });
  }

  // Emails --------------------------------------------------------------------

  #email(id: string): Email {
    return this.#emails.find((email) => email.id === id) ?? fail("notFound");
  }

  #checkMailboxIds(mailboxIds: Record<string, unknown>): Record<string, true> {
    const ids = Object.entries(mailboxIds).filter(([, value]) => value === true).map(([id]) => id);
    if (ids.length === 0) fail("invalidProperties", ["mailboxIds"], "An email must stay in at least one mailbox");
    if (ids.some((id) => !this.#mailboxes.some((mailbox) => mailbox.id === id))) fail("invalidProperties", ["mailboxIds"], "No such mailbox");
    return Object.fromEntries(ids.map((id) => [id, true as const]));
  }

  #checkKeywords(keywords: Record<string, unknown>): Record<string, true> {
    const names = Object.entries(keywords).filter(([, value]) => value === true).map(([name]) => name);
    if (names.some((name) => !KEYWORD.test(name) || FORBIDDEN_KEYWORD_CHARS.test(name))) fail("invalidProperties", ["keywords"]);
    // The limit counts keywords other than the four system ones.
    const system = new Set(["$seen", "$answered", "$flagged", "$draft"]);
    if (names.filter((name) => !system.has(name.toLowerCase())).length > MAX_KEYWORDS) fail("tooManyKeywords");
    return Object.fromEntries(names.map((name) => [name.toLowerCase(), true as const]));
  }

  #ownAddress(email: string | undefined): Identity | undefined {
    return this.#identities.find((identity) => identity.email.toLowerCase() === (email ?? "").toLowerCase());
  }

  #createEmail(object: Json): Email {
    const mailboxIds = this.#checkMailboxIds((object.mailboxIds ?? {}) as Record<string, unknown>);
    const keywords = this.#checkKeywords((object.keywords ?? {}) as Record<string, unknown>);
    const from = (object.from ?? null) as EmailAddress[] | null;
    if (!from || from.length === 0 || from.some((address) => !this.#ownAddress(address.email))) {
      fail("forbidden", ["from"], "from must be one of your own addresses");
    }
    const addresses = (key: string) => {
      const value = object[key];
      if (value === undefined || value === null) return null;
      if (!Array.isArray(value) || value.some((a) => !a || typeof (a as EmailAddress).email !== "string")) fail("invalidProperties", [key]);
      return value as EmailAddress[];
    };
    const bodyValues = (object.bodyValues ?? {}) as Record<string, { value?: unknown }>;
    const id = this.#nextId("E");
    const stored: Email["bodyValues"] = {};
    let nextPart = 1;
    const bodyParts = (key: "textBody" | "htmlBody"): EmailBodyPart[] => {
      const parts = (object[key] ?? []) as { partId?: string; type?: string }[];
      return parts.map((part) => {
        const value = part.partId ? bodyValues[part.partId]?.value : undefined;
        if (typeof value !== "string") fail("invalidProperties", [key], "Body part without a body value");
        const partId = String(nextPart++);
        stored[partId] = { value: value as string, isEncodingProblem: false, isTruncated: false };
        const type = part.type ?? (key === "htmlBody" ? "text/html" : "text/plain");
        return { partId, blobId: `G${id}-${partId}`, size: (value as string).length, name: null, type, charset: "utf-8", disposition: null, cid: null };
      });
    };
    const textBody = bodyParts("textBody");
    let htmlBody = bodyParts("htmlBody");
    if (htmlBody.length === 0) htmlBody = textBody;
    const missing: string[] = [];
    const attachments = ((object.attachments ?? []) as Partial<EmailBodyPart>[]).map((part, index): EmailBodyPart => {
      const blobId = String(part.blobId ?? "");
      const blob = this.#blobs.get(blobId) ?? MOCK_BLOBS.find((sample) => sample.id === blobId);
      if (!blob) missing.push(blobId);
      return {
        partId: String(100 + index),
        blobId,
        size: blob?.size ?? 0,
        name: part.name ?? null,
        type: part.type ?? blob?.type ?? "application/octet-stream",
        charset: null,
        disposition: part.disposition ?? "attachment",
        cid: part.cid ?? null,
      };
    });
    if (missing.length > 0) throw new SetFailure({ type: "blobNotFound", notFound: missing });
    const now = new Date(this.#now()).toISOString();
    const text = textBody.map((part) => stored[part.partId!]!.value).join("\n") ||
      htmlBody.map((part) => htmlToText(stored[part.partId!]!.value)).join("\n");
    const subject = typeof object.subject === "string" ? object.subject : null;
    return {
      id,
      blobId: `M${id}`,
      threadId: `T${id}`,
      mailboxIds,
      keywords,
      size: text.length + attachments.reduce((sum, part) => sum + part.size, 0) + 600,
      receivedAt: now,
      messageId: [`${id}.${this.#counter}@rustpost.test`],
      inReplyTo: (object.inReplyTo as string[] | null | undefined) ?? null,
      references: (object.references as string[] | null | undefined) ?? null,
      sender: null,
      from,
      to: addresses("to"),
      cc: addresses("cc"),
      bcc: addresses("bcc"),
      replyTo: addresses("replyTo"),
      subject,
      sentAt: now,
      hasAttachment: attachments.some((part) => part.disposition !== "inline"),
      preview: textPreview(text),
      textBody,
      htmlBody,
      attachments,
      bodyValues: stored,
    };
  }

  #updateEmail(id: string, patch: Json): void {
    const email = this.#email(id);
    let mailboxIds: Record<string, unknown> = { ...email.mailboxIds };
    let keywords: Record<string, unknown> = { ...email.keywords };
    for (const property of ["keywords", "mailboxIds"]) {
      if (property in patch && Object.keys(patch).some((path) => path.startsWith(`${property}/`))) fail("invalidPatch", [property]);
    }
    for (const [path, value] of Object.entries(patch)) {
      if (path === "keywords") {
        if (!value || typeof value !== "object") fail("invalidProperties", ["keywords"]);
        keywords = { ...(value as Json) };
      } else if (path.startsWith("keywords/")) {
        const keyword = path.slice("keywords/".length).toLowerCase();
        if (value === true) keywords[keyword] = true;
        else if (value === null) delete keywords[keyword];
        else fail("invalidProperties", [path]);
      } else if (path === "mailboxIds") {
        if (!value || typeof value !== "object") fail("invalidProperties", ["mailboxIds"]);
        mailboxIds = { ...(value as Json) };
      } else if (path.startsWith("mailboxIds/")) {
        const mailboxId = path.slice("mailboxIds/".length);
        if (value === true) mailboxIds[mailboxId] = true;
        else if (value === null) delete mailboxIds[mailboxId];
        else fail("invalidProperties", [path]);
      } else {
        fail("invalidProperties", [path], "Only mailboxIds and keywords can change");
      }
    }
    const next = { ...email, mailboxIds: this.#checkMailboxIds(mailboxIds), keywords: this.#checkKeywords(keywords) };
    this.#emails = this.#emails.map((candidate) => (candidate.id === id ? next : candidate));
  }

  #emailSet(args: Json, created: Map<string, string>): Json {
    return this.#setResponse("e", args, created, {
      create: (_creationId, object) => {
        const email = this.#createEmail(object);
        this.#emails = [email, ...this.#emails];
        return { id: email.id, blobId: email.blobId, threadId: email.threadId, size: email.size };
      },
      update: (id, patch) => this.#updateEmail(id, patch),
      destroy: (id) => {
        this.#email(id);
        this.#emails = this.#emails.filter((email) => email.id !== id);
      },
    });
  }

  /** RFC 8621 §4.8: stores the uploaded bytes unchanged (docs/crypto.md 5.2). */
  async #emailImport(args: Json, created: Map<string, string>): Promise<Json> {
    if (this.crypto) await this.crypto.ready();
    const oldState = `e${this.#state}`;
    const result: Json = { accountId: this.#accountId(), oldState, created: null, notCreated: null };
    for (const [creationId, object] of Object.entries((args.emails ?? {}) as Record<string, Json>)) {
      const blob = this.#blobs.get(String(object.blobId ?? ""));
      try {
        if (!blob) throw new SetFailure({ type: "blobNotFound" });
        if (blob.size > MAX_UPLOAD_BYTES) throw new SetFailure({ type: "tooLarge" });
        const mailboxIds = this.#checkMailboxIds((object.mailboxIds ?? {}) as Record<string, unknown>);
        const keywords = this.#checkKeywords((object.keywords ?? {}) as Record<string, unknown>);
        const id = this.#nextId("E");
        const raw = new Uint8Array(blob.data);
        const email = await emailFromRaw(raw, id, { mailboxIds, keywords, receivedAt: typeof object.receivedAt === "string" ? object.receivedAt : new Date(this.#now()).toISOString() });
        this.#blobs.set(email.blobId, { id: email.blobId, type: "message/rfc822", size: raw.length, data: blob.data.slice(0) });
        this.#emails = [email, ...this.#emails];
        created.set(creationId, id);
        result.created = { ...((result.created as Json | null) ?? {}), [creationId]: { id, blobId: email.blobId, threadId: email.threadId, size: email.size } };
      } catch (error) {
        if (!(error instanceof SetFailure)) throw error;
        result.notCreated = { ...((result.notCreated as Json | null) ?? {}), [creationId]: error.error };
      }
    }
    if (result.created) this.#state++;
    return { ...result, newState: `e${this.#state}` };
  }

  // Identities and submission -------------------------------------------------

  #identitySet(args: Json): Json {
    const before = this.#identityState;
    const response = this.#setResponse("i", { ...args }, new Map(), {
      update: (id, patch) => {
        const identity = this.#identities.find((candidate) => candidate.id === id) ?? fail("notFound");
        const next = { ...identity };
        for (const [property, value] of Object.entries(patch)) {
          if (property !== "name" && property !== "textSignature" && property !== "htmlSignature") fail("invalidProperties", [property]);
          if (typeof value !== "string") fail("invalidProperties", [property]);
          next[property as "name" | "textSignature" | "htmlSignature"] = value as string;
        }
        this.#identities = this.#identities.map((candidate) => (candidate.id === id ? next : candidate));
        this.#identityState++;
      },
    });
    return { ...response, oldState: `i${before}`, newState: `i${this.#identityState}` };
  }

  #submissionSet(args: Json, created: Map<string, string>): [string, Json][] {
    const succeeded = new Map<string, EmailSubmission>();
    const response = this.#setResponse("s", { ...args, update: undefined, destroy: undefined }, created, {
      create: (creationId, object) => {
        const rawEmailId = String(object.emailId ?? "");
        const emailId = rawEmailId.startsWith("#") ? created.get(rawEmailId.slice(1)) : rawEmailId;
        if (!emailId) fail("invalidProperties", ["emailId"], "Unknown creation id");
        const email = this.#emails.find((candidate) => candidate.id === emailId) ?? fail("invalidProperties", ["emailId"]);
        const identity = this.#identities.find((candidate) => candidate.id === object.identityId) ?? fail("invalidProperties", ["identityId"]);
        if (this.#options.canSend === false) fail("forbiddenToSend", undefined, "This account may not send");
        if (email.from?.[0]?.email.toLowerCase() !== identity.email.toLowerCase()) fail("forbiddenFrom");
        const envelope = object.envelope as { rcptTo?: { email: string }[] } | null | undefined;
        const recipients = envelope?.rcptTo
          ? envelope.rcptTo.map((address) => address.email)
          : [...(email.to ?? []), ...(email.cc ?? []), ...(email.bcc ?? [])].map((address) => address.email);
        const unique = [...new Set(recipients.map((address) => address.toLowerCase()))];
        if (unique.length === 0) fail("noRecipients");
        if (unique.length > MAX_RECIPIENTS) fail("tooManyRecipients");
        const sendAt = new Date(this.#now()).toISOString();
        const submission: EmailSubmission = {
          id: this.#nextId("S"),
          identityId: identity.id,
          emailId: email.id,
          threadId: email.threadId,
          envelope: {
            mailFrom: { email: identity.email, parameters: null },
            rcptTo: unique.map((address) => ({ email: address, parameters: null })),
          },
          sendAt,
          undoStatus: "final",
          deliveryStatus: Object.fromEntries(unique.map((address) => [address, { smtpReply: "250 2.0.0 OK", delivered: "yes", displayed: "unknown" }])),
        };
        this.#submissions.push(submission);
        succeeded.set(creationId, submission);
        this.#recordRecipients(email, unique);
        // Mail to the demo user lands in their own inbox, without the Bcc header.
        if (unique.includes(ME.email.toLowerCase())) {
          const delay = this.#options.deliveryDelayMs ?? 0;
          const copy = this.#emails.find((candidate) => candidate.id === email.id)!;
          if (delay > 0) setTimeout(() => this.#deliver(copy), delay);
          else this.#deliver(copy);
        }
        return { id: submission.id, sendAt, undoStatus: "final", threadId: submission.threadId };
      },
    });
    const responses: [string, Json][] = [["EmailSubmission/set", response]];
    const onUpdate = (args.onSuccessUpdateEmail ?? {}) as Record<string, Json>;
    const onDestroy = (args.onSuccessDestroyEmail ?? []) as string[];
    const target = (key: string) => {
      const submission = key.startsWith("#") ? succeeded.get(key.slice(1)) : this.#submissions.find((candidate) => candidate.id === key);
      return submission?.emailId;
    };
    const update = Object.fromEntries(
      Object.entries(onUpdate).flatMap(([key, patch]) => {
        const emailId = target(key);
        return emailId ? [[emailId, patch]] : [];
      }),
    );
    const destroy = onDestroy.flatMap((key) => target(key) ?? []);
    if (Object.keys(update).length > 0 || destroy.length > 0) {
      responses.push(["Email/set", this.#emailSet({ accountId: this.#accountId(), update, destroy }, created)]);
    }
    return responses;
  }

  /** Feeds the recent recipients (contacts.md 2.10): names from To and Cc, none for Bcc. */
  #recordRecipients(email: Email, recipients: string[]) {
    const own = new Set(this.#identities.map((identity) => identity.email.toLowerCase()));
    const names = new Map<string, string>();
    for (const address of [...(email.to ?? []), ...(email.cc ?? [])]) if (address.name) names.set(address.email.toLowerCase(), address.name);
    this.contacts.recordSent(recipients.filter((address) => !own.has(address)).map((address) => ({ address, name: names.get(address) ?? null })));
  }

  #deliver(sent: Email) {
    const inbox = this.#mailboxes.find((mailbox) => mailbox.role === "inbox");
    if (!inbox) return;
    const id = this.#nextId("E");
    const raw = this.#blobs.get(sent.blobId);
    if (raw) {
      // Submission removes Bcc from the top-level header block, nothing else (crypto.md 4.1).
      const bytes = removeTopBcc(new Uint8Array(raw.data));
      this.#blobs.set(`M${id}`, { id: `M${id}`, type: raw.type, size: bytes.length, data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });
    }
    const copy: Email = {
      ...sent,
      id,
      blobId: `M${id}`,
      threadId: `T${id}`,
      mailboxIds: { [inbox.id]: true },
      keywords: {},
      bcc: null,
      receivedAt: new Date(this.#now() + 1).toISOString(),
    };
    this.#emails = [copy, ...this.#emails];
    this.#state++;
  }
}
