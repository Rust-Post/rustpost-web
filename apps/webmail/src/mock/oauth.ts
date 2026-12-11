/**
 * The consent and connected-apps endpoints of the mock (mcp.md 4.3, 4.4, 6).
 * It knows three clients; anything else is `oauth.invalid_client`.
 */
import { ACCOUNT_ID } from "./data.ts";

type Json = Record<string, unknown>;

interface MockClient {
  id: string;
  name: string;
  uri: string | null;
  kind: "metadata" | "registered";
  redirectUris: string[];
}

interface MockGrant {
  id: string;
  /** The account that approved it: each account sees and removes only its own (mcp.md 6.3). */
  accountId: string;
  clientId: string;
  client: { name: string; uri: string | null; kind: "metadata" | "registered" };
  scopes: string[];
  createdAt: number;
  lastUsedAt: number | null;
}

export const MOCK_OAUTH_CLAUDE = "https://claude.ai/oauth/client.json";
/** A dynamically registered client: its name is its own claim, and one redirect is a loopback. */
export const MOCK_OAUTH_REGISTERED = "mock-registered-client";
/** A metadata document that cannot be fetched. */
export const MOCK_OAUTH_UNREACHABLE = "https://unreachable.example/client.json";

const CLIENTS: MockClient[] = [
  { id: MOCK_OAUTH_CLAUDE, name: "Claude", uri: "https://claude.ai", kind: "metadata", redirectUris: ["https://claude.ai/callback"] },
  {
    id: MOCK_OAUTH_REGISTERED,
    name: "Inbox Helper",
    uri: "http://inbox-helper.example",
    kind: "registered",
    redirectUris: ["http://127.0.0.1/callback", "https://inbox-helper.example/callback"],
  },
];

const SCOPES = ["mail:read", "mail:write", "mail:send", "folders:write"];
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DAY = 86_400;

export interface MockOAuthOptions {
  now: () => number;
  /** The issuer and the origin of the MCP resource. */
  origin: () => string;
  /** Start without connected apps (the empty state). */
  noGrants?: boolean;
  /** The account the session cookie signs in now, which a decision must name. */
  accountId: () => string;
  /**
   * Where the grants outlive a page load (the tab's sessionStorage in the
   * browser), as the real server's do: the consent page's links into the
   * mailbox load a new document, which builds a new mock.
   */
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  /**
   * The notes each client wrote for the signed-in account
   * (docs/virtual-folders.md 7): how many are still in the notes folder, and
   * their removal with the app.
   */
  notes?: {
    /** The clients with notes in the notes folder, with how many. */
    authors: () => { clientId: string; clientName: string; notes: number }[];
    /** Takes a client's notes out of the notes folder. */
    remove: (clientId: string) => void;
  };
}

const GRANTS_KEY = "rustpost.mock.oauthGrants";

function isStoredGrant(value: unknown): value is MockGrant {
  const grant = value as Partial<MockGrant> | null;
  return (
    typeof grant === "object" &&
    grant !== null &&
    typeof grant.id === "string" &&
    typeof grant.accountId === "string" &&
    typeof grant.clientId === "string" &&
    typeof grant.client === "object" &&
    grant.client !== null &&
    Array.isArray(grant.scopes) &&
    typeof grant.createdAt === "number"
  );
}

/** The grants and the id counter saved by an earlier page load, or null. */
function loadGrants(storage: MockOAuthOptions["storage"]): { counter: number; grants: MockGrant[] } | null {
  try {
    const saved = JSON.parse(storage?.getItem(GRANTS_KEY) ?? "null") as { counter?: unknown; grants?: unknown } | null;
    if (!saved || typeof saved.counter !== "number" || !Array.isArray(saved.grants) || !saved.grants.every(isStoredGrant)) return null;
    return { counter: saved.counter, grants: saved.grants };
  } catch {
    return null;
  }
}

/** A problem answer; 400 unless `status` says otherwise. */
type Problem = { problem: [code: string, title: string]; status?: number };

/** The page named an account that is not the session's any more (mcp.md 6.2, 6.3), as the server words it. */
const ACCOUNT_CHANGED: Problem = { problem: ["oauth.account_changed", "The signed-in account changed"], status: 409 };

type Checked =
  | Problem
  | { redirect: string }
  | { client: MockClient; redirectUri: string; scopes: string[]; state: string | null };

function parse(uri: string): URL | null {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

function isLoopback(uri: string): boolean {
  const url = parse(uri);
  return url !== null && url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/** Exact comparison, except that the port of an `http` loopback URI is ignored (RFC 8252). */
function matches(registered: string, given: string): boolean {
  if (registered === given) return true;
  if (!isLoopback(registered) || !isLoopback(given)) return false;
  const a = new URL(registered);
  const b = new URL(given);
  a.port = "";
  b.port = "";
  return a.href === b.href;
}

export class MockOAuth {
  #options: MockOAuthOptions;
  #grants: MockGrant[];
  #counter = 0;

  constructor(options: MockOAuthOptions) {
    this.#options = options;
    const saved = loadGrants(options.storage);
    if (saved) {
      this.#counter = saved.counter;
      this.#grants = saved.grants;
      return;
    }
    const now = Math.floor(options.now() / 1000);
    // The demo user's; another account starts with none.
    this.#grants = options.noGrants
      ? []
      : [
          { id: "G1", accountId: ACCOUNT_ID, clientId: MOCK_OAUTH_CLAUDE, client: { name: "Claude", uri: "https://claude.ai", kind: "metadata" }, scopes: ["mail:read", "mail:write", "folders:write"], createdAt: now - 12 * DAY, lastUsedAt: now - 3600 },
          { id: "G2", accountId: ACCOUNT_ID, clientId: MOCK_OAUTH_REGISTERED, client: { name: "Inbox Helper", uri: "http://inbox-helper.example", kind: "registered" }, scopes: ["mail:read", "mail:write", "mail:send", "folders:write"], createdAt: now - 40 * DAY, lastUsedAt: null },
        ];
  }

  #save() {
    try {
      this.#options.storage?.setItem(GRANTS_KEY, JSON.stringify({ counter: this.#counter, grants: this.#grants }));
    } catch {
      // A full or unavailable storage only costs the next page load its changes.
    }
  }

  /** The grants of every account as stored, newest first, for tests. */
  get grants(): readonly Readonly<MockGrant>[] {
    return this.#grants;
  }

  #resource(): string {
    return `${this.#options.origin()}/mcp`;
  }

  #redirect(redirectUri: string, state: string | null, params: Record<string, string>): string {
    const url = new URL(redirectUri);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    if (state !== null) url.searchParams.set("state", state);
    url.searchParams.set("iss", this.#options.origin());
    return url.href;
  }

  #validate(raw: unknown): Checked {
    const request: Json = raw && typeof raw === "object" ? (raw as Json) : {};
    const text = (name: string) => (typeof request[name] === "string" ? (request[name] as string) : null);
    // Step 1: the client and its redirect URI. A failure here is never redirected.
    const clientId = text("client_id");
    if (clientId === MOCK_OAUTH_UNREACHABLE) return { problem: ["oauth.client_unreachable", "The client's metadata could not be fetched or kept changing"] };
    const client = CLIENTS.find((candidate) => candidate.id === clientId);
    if (!client) return { problem: ["oauth.invalid_client", "Unknown client"] };
    const redirectUri = text("redirect_uri");
    if (redirectUri === null || !client.redirectUris.some((registered) => matches(registered, redirectUri))) {
      return { problem: ["oauth.invalid_redirect_uri", "The redirect URI is not one of the client's"] };
    }
    // Step 2: everything else is reported to the client.
    const state = text("state");
    const refuse = (error: string, description: string): Checked => ({ redirect: this.#redirect(redirectUri, state, { error, error_description: description }) });
    if (text("response_type") !== "code") return refuse("unsupported_response_type", "response_type must be code");
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(text("code_challenge") ?? "") || text("code_challenge_method") !== "S256") {
      return refuse("invalid_request", "PKCE with S256 is required");
    }
    const resource = text("resource");
    if (resource !== null && resource !== this.#resource()) return refuse("invalid_target", "Unknown resource");
    const scopes = [...new Set((text("scope") ?? "mail:read").split(" ").filter(Boolean))];
    if (scopes.length === 0 || scopes.some((scope) => !SCOPES.includes(scope))) return refuse("invalid_scope", "Unknown scope");
    return { client, redirectUri, scopes, state };
  }

  /** `POST /api/oauth/authorize/check`. */
  check(body: Json): { status: number; body: Json } | Problem {
    const checked = this.#validate(body.request);
    if ("problem" in checked) return checked;
    if ("redirect" in checked) return { status: 200, body: checked };
    const { client, redirectUri, scopes } = checked;
    return {
      status: 200,
      body: {
        client: {
          id: client.id,
          name: client.name,
          ...(client.uri ? { uri: client.uri } : {}),
          kind: client.kind,
          redirectHost: new URL(redirectUri).host,
          loopback: isLoopback(redirectUri),
        },
        scopes,
        resource: this.#resource(),
      },
    };
  }

  /** `POST /api/oauth/authorize/decide`. */
  decide(body: Json): { status: number; body: Json } | Problem {
    // The page names the account it showed; the cookie may have changed hands since.
    if (typeof body.accountId !== "string") return { problem: ["request.invalid", "accountId is required"] };
    if (body.accountId !== this.#options.accountId()) {
      return ACCOUNT_CHANGED;
    }
    const checked = this.#validate(body.request);
    if ("problem" in checked) return checked;
    if ("redirect" in checked) return { status: 200, body: checked };
    const { client, redirectUri, state } = checked;
    if (body.approve === false) {
      return { status: 200, body: { redirect: this.#redirect(redirectUri, state, { error: "access_denied" }) } };
    }
    const granted = Array.isArray(body.scopes) ? body.scopes.filter((scope): scope is string => typeof scope === "string") : [];
    if (body.approve !== true || granted.length === 0 || granted.some((scope) => !checked.scopes.includes(scope))) {
      return { problem: ["request.invalid", "An approval grants a non-empty subset of the requested scopes"] };
    }
    this.#counter++;
    const now = Math.floor(this.#options.now() / 1000);
    // Newest first, as the list answers (mcp.md 6.3).
    this.#grants.unshift({
      id: `G${this.#counter + 100}`,
      accountId: this.#options.accountId(),
      clientId: client.id,
      client: { name: client.name, uri: client.uri, kind: client.kind },
      scopes: checked.scopes.filter((scope) => granted.includes(scope)),
      createdAt: now,
      lastUsedAt: null,
    });
    this.#save();
    return { status: 200, body: { redirect: this.#redirect(redirectUri, state, { code: `mock-code-${this.#counter}` }) } };
  }

  /** `GET /api/oauth/grants`: the signed-in account's own, with that account (mcp.md 6.3). */
  list(): { accountId: string; grants: Json[]; noteAuthors?: Json[] } {
    const accountId = this.#options.accountId();
    const own = this.#grants.filter((grant) => grant.accountId === accountId);
    const authors = this.#options.notes?.authors();
    const grants = own.map(({ id, clientId, client, scopes, createdAt, lastUsedAt }) => ({
      id,
      client: { id: clientId, name: client.name, ...(client.uri ? { uri: client.uri } : {}), kind: client.kind },
      scopes,
      createdAt,
      lastUsedAt,
      ...(authors ? { notes: authors.find((author) => author.clientId === clientId)?.notes ?? 0 } : {}),
    }));
    if (!authors) return { accountId, grants };
    // Clients with notes and no grant left on this account (virtual-folders.md 7).
    const noteAuthors = authors.filter((author) => !own.some((grant) => grant.clientId === author.clientId));
    return { accountId, grants, noteAuthors };
  }

  /** `DELETE /api/oauth/notes?accountId=&clientId=`: a client's notes, with the account check of `remove`. */
  removeNotes(clientId: string | null, shown: string | null): Problem | null {
    if (shown === null || shown === "" || clientId === null || clientId === "") return { problem: ["request.invalid", "Expected accountId and clientId, query parameters"] };
    if (shown !== this.#options.accountId()) return ACCOUNT_CHANGED;
    this.#options.notes?.remove(clientId);
    return null;
  }

  /**
   * `DELETE /api/oauth/grants/{id}?accountId=`: `shown` is the account whose
   * list the page showed, which must be the one signed in now, or nothing is
   * removed. Then also fine when the grant was already gone or is someone
   * else's, which is left alone. `removeNotes=true` also takes the notes of
   * `clientId` out of the notes folder, whether the grant was there or not
   * (virtual-folders.md 2, rules 5 and 6).
   */
  remove(id: string, shown: string | null, removeNotes: string | null = null, clientId: string | null = null): Problem | null {
    if (shown === null || shown === "") return { problem: ["request.invalid", "Expected accountId, a query parameter"] };
    const accountId = this.#options.accountId();
    if (shown !== accountId) return ACCOUNT_CHANGED;
    if (removeNotes !== null && removeNotes !== "true" && removeNotes !== "false") return { problem: ["request.invalid", "removeNotes is true or false"] };
    if (removeNotes === "true") {
      if (clientId === null || clientId === "") return { problem: ["request.invalid", "Expected clientId, a query parameter"] };
      this.#options.notes?.remove(clientId);
    }
    this.#grants = this.#grants.filter((grant) => grant.id !== id || grant.accountId !== accountId);
    this.#save();
    return null;
  }
}
