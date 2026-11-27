import type { Email, Mailbox, ResultReference, Session } from "@rustmail/jmap-client";
import { MOCK_SESSION_COOKIE } from "./blobs.ts";
import { DEMO_PASSWORD, DEMO_USERNAME } from "./credentials.ts";
import { ACCOUNT_ID, ME, arrivingEmail, buildEmails, mailboxes as buildMailboxes } from "./data.ts";

/**
 * An in-memory implementation of the v1 web API contract (docs/web-api.md),
 * good enough to develop and demo the webmail without the server.
 */
export interface MockServerOptions {
  /** Artificial latency in ms (a range), so loading states are visible. */
  latency?: [number, number];
  /** Persist the signed-in flag across reloads. */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  /** Deliver one new message after this many ms (0 = never). */
  arrivalAfterMs?: number;
  now?: () => number;
}

const USERNAME = DEMO_USERNAME;
const PASSWORD = DEMO_PASSWORD;
const SIGNED_IN_KEY = "rustmail.mock.signedIn";

type Json = Record<string, unknown>;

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

export class MockServer {
  #emails: Email[];
  #mailboxes: Mailbox[];
  #state = 1;
  #failures = 0;
  #signedIn: boolean;
  #options: MockServerOptions;
  #arrived = false;
  #startedAt: number;

  constructor(options: MockServerOptions = {}) {
    this.#options = options;
    const now = options.now?.() ?? Date.now();
    this.#startedAt = now;
    this.#emails = buildEmails(now);
    this.#mailboxes = buildMailboxes();
    this.#signedIn = options.storage?.getItem(SIGNED_IN_KEY) === "1";
  }

  get emails(): readonly Email[] {
    return this.#emails;
  }

  async handle(url: string, init: RequestInit = {}): Promise<Response | null> {
    const { pathname } = new URL(url, "http://mock.invalid");
    if (!/^\/(api|jmap)\//.test(pathname) && pathname !== "/.well-known/jmap") return null;
    if (pathname.startsWith("/jmap/download/")) return null; // served by the dev server
    const [min, max] = this.#options.latency ?? [0, 0];
    if (max > 0) await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
    this.#maybeDeliver();

    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    if (method === "POST") {
      if (headers.get("X-RustMail-Request") !== "1") {
        return problem(403, "csrf.missing_header", "Missing X-RustMail-Request header");
      }
      if (!headers.get("Content-Type")?.startsWith("application/json")) {
        return problem(400, "request.invalid", "Expected a JSON body");
      }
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
        return json(this.#api(body));
    }
    return problem(404, "not_found", "Not found");
  }

  #me() {
    return { accountId: ACCOUNT_ID, username: USERNAME, displayName: ME.name };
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
    return {
      capabilities: {
        "urn:ietf:params:jmap:core": { maxSizeUpload: 50_000_000, maxCallsInRequest: 16, maxObjectsInGet: 256 },
        "urn:ietf:params:jmap:mail": {},
      },
      accounts: {
        [ACCOUNT_ID]: { name: USERNAME, isPersonal: true, isReadOnly: false, accountCapabilities: {} },
      },
      primaryAccounts: { "urn:ietf:params:jmap:core": ACCOUNT_ID, "urn:ietf:params:jmap:mail": ACCOUNT_ID },
      username: USERNAME,
      apiUrl: "/jmap/api",
      downloadUrl: "/jmap/download/{accountId}/{blobId}/{name}?type={type}",
      uploadUrl: "/jmap/upload/{accountId}/",
      eventSourceUrl: "/jmap/eventsource?types={types}&closeafter={closeafter}&ping={ping}",
      state: "session-1",
    };
  }

  #maybeDeliver() {
    const after = this.#options.arrivalAfterMs ?? 0;
    const now = this.#options.now?.() ?? Date.now();
    if (!this.#arrived && after > 0 && now - this.#startedAt >= after) {
      this.#arrived = true;
      this.#emails = [arrivingEmail(now), ...this.#emails];
      this.#state++;
    }
  }

  #api(request: Json) {
    const calls = (request.methodCalls ?? []) as [string, Json, string][];
    const responses: [string, Json, string][] = [];
    for (const [name, rawArgs, callId] of calls) {
      try {
        const args = this.#resolveReferences(rawArgs, responses);
        responses.push([name, this.#call(name, args), callId]);
      } catch (error) {
        const type = error instanceof Error ? error.message : "serverFail";
        responses.push(["error", { type }, callId]);
      }
    }
    return { methodResponses: responses, sessionState: "session-1" };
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

  #call(name: string, args: Json): Json {
    if (args.accountId !== ACCOUNT_ID) throw new Error("accountNotFound");
    const state = String(this.#state);
    switch (name) {
      case "Mailbox/get": {
        const list = this.#mailboxes.map((mailbox) => this.#pick(this.#counts(mailbox), args.properties));
        return { accountId: ACCOUNT_ID, state: `m${state}`, list, notFound: [] };
      }
      case "Email/query": {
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
          accountId: ACCOUNT_ID,
          queryState: `q${state}`,
          canCalculateChanges: false,
          position,
          ids,
          ...(args.calculateTotal ? { total: matches.length } : {}),
        };
      }
      case "Email/get": {
        const ids = args.ids === null || args.ids === undefined ? this.#emails.map((e) => e.id) : (args.ids as string[]);
        const list: Json[] = [];
        const notFound: string[] = [];
        for (const id of ids) {
          const email = this.#emails.find((candidate) => candidate.id === id);
          if (!email) {
            notFound.push(id);
            continue;
          }
          const wantsBodies = args.fetchAllBodyValues || args.fetchHTMLBodyValues || args.fetchTextBodyValues;
          const copy: Email = { ...email, bodyValues: wantsBodies ? email.bodyValues : {} };
          list.push(this.#pick(copy, args.properties) as Json);
        }
        return { accountId: ACCOUNT_ID, state: `e${state}`, list, notFound };
      }
      case "Email/set": {
        const notCreated = args.create
          ? Object.fromEntries(Object.keys(args.create as Json).map((id) => [id, { type: "forbidden" }]))
          : null;
        const notDestroyed = Array.isArray(args.destroy)
          ? Object.fromEntries((args.destroy as string[]).map((id) => [id, { type: "forbidden" }]))
          : null;
        const updated: Json = {};
        const notUpdated: Json = {};
        const oldState = `e${state}`;
        for (const [id, patch] of Object.entries((args.update ?? {}) as Record<string, Json>)) {
          const index = this.#emails.findIndex((email) => email.id === id);
          if (index === -1) {
            notUpdated[id] = { type: "notFound" };
            continue;
          }
          const email = this.#emails[index]!;
          const keywords = { ...email.keywords };
          let ok = true;
          for (const [path, value] of Object.entries(patch)) {
            if (path === "keywords" && value && typeof value === "object") {
              Object.keys(keywords).forEach((key) => delete keywords[key]);
              Object.assign(keywords, value);
            } else if (path.startsWith("keywords/")) {
              const keyword = path.slice("keywords/".length);
              if (value === true) keywords[keyword] = true;
              else if (value === null) delete keywords[keyword];
              else ok = false;
            } else {
              ok = false;
            }
          }
          if (!ok) {
            notUpdated[id] = { type: "forbidden", description: "Only keywords can change in v1" };
            continue;
          }
          this.#emails[index] = { ...email, keywords };
          updated[id] = null;
        }
        if (Object.keys(updated).length > 0) this.#state++;
        return {
          accountId: ACCOUNT_ID,
          oldState,
          newState: `e${this.#state}`,
          created: null,
          updated: Object.keys(updated).length ? updated : null,
          destroyed: null,
          notCreated,
          notUpdated: Object.keys(notUpdated).length ? notUpdated : null,
          notDestroyed,
        };
      }
      case "Thread/get": {
        const ids = (args.ids as string[] | null) ?? [];
        const list = ids
          .map((id) => this.#emails.find((email) => email.threadId === id))
          .filter((email): email is Email => Boolean(email))
          .map((email) => ({ id: email.threadId, emailIds: [email.id] }));
        return { accountId: ACCOUNT_ID, state: `t${state}`, list, notFound: [] };
      }
      case "Identity/get":
        return {
          accountId: ACCOUNT_ID,
          state: "i1",
          list: [{ id: "I1", name: ME.name, email: ME.email, replyTo: null, bcc: null, textSignature: "", htmlSignature: "", mayDelete: false }],
          notFound: [],
        };
      case "Mailbox/changes":
      case "Email/changes":
      case "Email/queryChanges":
        throw new Error("cannotCalculateChanges");
      default:
        throw new Error("unknownMethod");
    }
  }
}
