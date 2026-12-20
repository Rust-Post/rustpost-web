import { describe, expect, it, vi } from "vitest";
import {
  AuthApi,
  CALENDARS_CAPABILITY,
  CONTACTS_CAPABILITY,
  CRYPTO_CAPABILITY,
  JmapClient,
  MethodError,
  NetworkError,
  NOTES_CAPABILITY,
  OAuthApi,
  SpamPreferencesApi,
  isOAuthRedirect,
  PRINCIPALS_CAPABILITY,
  ProblemError,
  type ProblemDocument,
  RUSTPOST_CALENDARS_CAPABILITY,
  RUSTPOST_CONTACTS_CAPABILITY,
  calendarAccounts,
  capabilitiesFor,
  contactsAccounts,
  contractCode,
  expandUriTemplate,
  isAuthRequired,
  startPolling,
  type Session,
  RUSTPOST_SIEVE_CAPABILITY,
  SIEVE_CAPABILITY,
  VACATION_CAPABILITY,
  accountCapability,
  hasAccountCapability,
} from "./index.ts";

const session: Session = {
  capabilities: { "urn:ietf:params:jmap:core": {}, "urn:ietf:params:jmap:mail": {} },
  accounts: { A1: { name: "ana@example.org", isPersonal: true, isReadOnly: false, accountCapabilities: {} } },
  primaryAccounts: { "urn:ietf:params:jmap:mail": "A1" },
  username: "ana@example.org",
  apiUrl: "/jmap/api",
  downloadUrl: "/jmap/download/{accountId}/{blobId}/{name}?type={type}",
  uploadUrl: "/jmap/upload/{accountId}/",
  eventSourceUrl: "/jmap/eventsource?types={types}&closeafter={closeafter}&ping={ping}",
  state: "s1",
};

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function fakeServer(api: (body: { methodCalls: [string, Record<string, unknown>, string][] }) => unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url === "/jmap/session") return json(session);
    if (url === "/jmap/api") return json(api(JSON.parse(String(init.body))));
    return json({ code: "not_found", status: 404 }, 404);
  });
  return { fetch, calls };
}

describe("JmapClient", () => {
  it("sends batched calls with result references and reads typed results", async () => {
    const server = fakeServer(({ methodCalls }) => {
      expect(methodCalls).toEqual([
        ["Email/query", { accountId: "A1", filter: { inMailbox: "M1" }, limit: 2 }, "c0"],
        [
          "Email/get",
          {
            accountId: "A1",
            "#ids": { resultOf: "c0", name: "Email/query", path: "/ids" },
            properties: ["id", "subject"],
          },
          "c1",
        ],
      ]);
      return {
        sessionState: "s1",
        methodResponses: [
          ["Email/query", { accountId: "A1", ids: ["e1", "e2"], position: 0, queryState: "q1", canCalculateChanges: false }, "c0"],
          ["Email/get", { accountId: "A1", state: "e9", list: [{ id: "e1", subject: "Hola" }, { id: "e2", subject: "Hi" }], notFound: [] }, "c1"],
        ],
      };
    });
    const client = new JmapClient({ fetch: server.fetch });
    const batch = client.batch();
    const query = batch.call("Email/query", { accountId: "A1", filter: { inMailbox: "M1" }, limit: 2 });
    const get = batch.call("Email/get", { accountId: "A1", "#ids": query.ref("/ids"), properties: ["id", "subject"] });
    const result = await batch.send();

    expect(result.get(query).queryState).toBe("q1");
    expect(result.get(get).list.map((email) => email.subject)).toEqual(["Hola", "Hi"]);
  });

  it("sends the CSRF header, JSON content type and same-origin credentials on POST", async () => {
    const server = fakeServer(() => ({ sessionState: "s1", methodResponses: [["Identity/get", { accountId: "A1", state: "i", list: [], notFound: [] }, "c0"]] }));
    const client = new JmapClient({ fetch: server.fetch });
    await client.call("Identity/get", { accountId: "A1", ids: null });

    const post = server.calls.find((call) => call.init.method === "POST");
    expect(post?.init.credentials).toBe("same-origin");
    const headers = post?.init.headers as Record<string, string>;
    expect(headers["X-RustPost-Request"]).toBe("1");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(post?.init.body)).using).toEqual([
      "urn:ietf:params:jmap:core",
      "urn:ietf:params:jmap:mail",
      "urn:ietf:params:jmap:submission",
    ]);
    expect(server.calls[0]?.init.credentials).toBe("same-origin");
  });

  it("throws a MethodError for an error invocation, without hiding the others", async () => {
    const server = fakeServer(() => ({
      sessionState: "s1",
      methodResponses: [
        ["error", { type: "unsupportedFilter", description: "hasKeyword" }, "c0"],
        ["Mailbox/get", { accountId: "A1", state: "m1", list: [], notFound: [] }, "c1"],
      ],
    }));
    const client = new JmapClient({ fetch: server.fetch });
    const batch = client.batch();
    const query = batch.call("Email/query", { accountId: "A1", filter: { inMailbox: "M1" } });
    const mailboxes = batch.call("Mailbox/get", { accountId: "A1", ids: null });
    const result = await batch.send();

    expect(() => result.get(query)).toThrow(MethodError);
    try {
      result.get(query);
    } catch (error) {
      expect((error as MethodError).type).toBe("unsupportedFilter");
      expect((error as MethodError).method).toBe("Email/query");
    }
    expect(result.get(mailboxes).state).toBe("m1");
  });

  it("turns problem documents into ProblemError with the stable code", async () => {
    const fetch = vi.fn(async () =>
      json({ type: "about:blank", title: "Authentication required", status: 401, code: "auth.required" }, 401, {
        "Content-Type": "application/problem+json",
      }),
    );
    const client = new JmapClient({ fetch });
    await expect(client.session()).rejects.toMatchObject({ status: 401, code: "auth.required" });
    await expect(client.session()).rejects.toBeInstanceOf(ProblemError);
  });

  it("derives a code from the status when the body is not a problem document", async () => {
    const fetch = vi.fn(async () => new Response("oops", { status: 502 }));
    const client = new JmapClient({ fetch });
    await expect(client.session()).rejects.toMatchObject({ status: 502, code: "server.error" });
  });

  it("believes a problem code only with the status the contract gives it", () => {
    const cases: [number, string | undefined, string][] = [
      [401, "auth.required", "auth.required"],
      [401, undefined, "auth.required"],
      [401, "auth.invalid_credentials", "auth.invalid_credentials"],
      [500, "auth.required", "server.error"],
      [503, "auth.rate_limited", "server.error"],
      [400, "auth.required", "request.invalid"],
      [409, "oauth.account_changed", "oauth.account_changed"],
      [400, "oauth.account_changed", "request.invalid"],
      [500, "oauth.account_changed", "server.error"],
      [400, "oauth.invalid_client", "oauth.invalid_client"],
      [403, "oauth.invalid_client", "csrf.missing_header"],
      [413, "request.invalid", "request.invalid"],
      [500, "request.invalid", "server.error"],
      [404, "not_found", "not_found"],
      // Another app's own code, from a 4xx and from a failing server.
      [409, "domain.not_empty", "domain.not_empty"],
      [500, "domain.not_empty", "server.error"],
      // A name Object.prototype has is just an unknown code.
      [400, "constructor", "constructor"],
    ];
    for (const [status, code, believed] of cases) {
      const error = new ProblemError(status, code === undefined ? {} : { code });
      expect([status, code, contractCode(error)]).toEqual([status, code, believed]);
      expect([status, code, isAuthRequired(error)]).toEqual([status, code, believed === "auth.required"]);
    }
    // A code that is not text, from a body that is not a problem document.
    expect(contractCode(new ProblemError(429, { code: 7 } as unknown as ProblemDocument))).toBe("auth.rate_limited");
    expect(isAuthRequired(new Error("auth.required"))).toBe(false);
  });

  it("wraps transport failures in NetworkError", async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const client = new JmapClient({ fetch });
    await expect(client.session()).rejects.toBeInstanceOf(NetworkError);
  });

  it("caches the session and finds the primary mail account", async () => {
    const server = fakeServer(() => ({ sessionState: "s1", methodResponses: [] }));
    const client = new JmapClient({ fetch: server.fetch });
    expect(await client.accountId()).toBe("A1");
    await client.session();
    await client.batch().send();
    expect(server.calls.filter(({ url }) => url === "/jmap/session")).toHaveLength(1);
  });

  it("fetches the session again once it was told to forget it", async () => {
    const server = fakeServer(() => ({}));
    const client = new JmapClient({ fetch: server.fetch });
    await client.session();
    client.forgetSession();
    expect(server.fetch).toHaveBeenCalledTimes(1);
    expect(await client.accountId()).toBe("A1");
    expect(server.fetch).toHaveBeenCalledTimes(2);
  });

  it("does not cache a session that was on its way when it was told to forget", async () => {
    const answers: ((response: Response) => void)[] = [];
    const fetch = vi.fn(() => new Promise<Response>((resolve) => answers.push(resolve)));
    const client = new JmapClient({ fetch });
    const before = client.session();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    client.forgetSession();
    answers[0]!(json(session));
    // The caller that asked gets its answer; nobody after it does.
    expect((await before).primaryAccounts["urn:ietf:params:jmap:mail"]).toBe("A1");
    const after = client.accountId();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!(json({ ...session, primaryAccounts: { ["urn:ietf:params:jmap:mail"]: "A2" } }));
    expect(await after).toBe("A2");
    expect(await client.accountId()).toBe("A2");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps the answer to a call when what it brought about fails", async () => {
    const server = fakeServer(() => ({
      sessionState: "s1",
      methodResponses: [
        ["EmailSubmission/set", { accountId: "A1", created: { s1: { id: "S1" } } }, "c0"],
        ["error", { type: "serverFail" }, "c0"],
      ],
    }));
    const batch = new JmapClient({ fetch: server.fetch }).batch();
    const submit = batch.call("EmailSubmission/set", { accountId: "A1", create: {} });
    const result = await batch.send();
    expect(result.get(submit).created).toEqual({ s1: { id: "S1" } });
    expect(result.implicit(submit, "Email/set")).toBeUndefined();
  });

  it.each([
    ["a call", (client: JmapClient, signal: AbortSignal) => client.call("Identity/get", { accountId: "A1", ids: null }, signal)],
    ["an upload", (client: JmapClient, signal: AbortSignal) => client.upload(new Blob(["x"]), "text/plain", { signal })],
  ])("gives up the session that it fetches again when %s is given up", async (_name, ask) => {
    let hang = false;
    const server = fakeServer(() => ({ sessionState: "s2", methodResponses: [["Identity/get", { accountId: "A1", state: "i", list: [], notFound: [] }, "c0"]] }));
    const signals: (AbortSignal | null | undefined)[] = [];
    const client = new JmapClient({
      fetch: (url, init) => {
        if (!hang || url !== "/jmap/session") return server.fetch(url, init);
        signals.push(init?.signal);
        return new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
      },
    });
    // The answer says that the session changed, so the next request fetches it.
    await client.call("Identity/get", { accountId: "A1", ids: null });
    hang = true;
    const controller = new AbortController();
    const asked = ask(client, controller.signal);
    controller.abort();
    await expect(asked).rejects.toMatchObject({ name: "AbortError" });
    expect(signals).toEqual([controller.signal]);
    // Nothing is left of it: the next one fetches it.
    hang = false;
    expect(await client.accountId()).toBe("A1");
  });

  it("expands the download URL template with percent-encoding", () => {
    const client = new JmapClient({ fetch: vi.fn() });
    expect(client.downloadUrl(session, "A1", "b/1", "Q3 report.pdf", "application/pdf")).toBe(
      "/jmap/download/A1/b%2F1/Q3%20report.pdf?type=application%2Fpdf",
    );
    expect(expandUriTemplate("/x/{a}/{missing}", { a: "é" })).toBe("/x/%C3%A9/{missing}");
  });
});

describe("AuthApi", () => {
  it("logs in with the CSRF header and returns Me", async () => {
    const fetch = vi.fn(async (_url: string, init: RequestInit = {}) => {
      expect((init.headers as Record<string, string>)["X-RustPost-Request"]).toBe("1");
      expect(JSON.parse(String(init.body))).toEqual({ username: "ana", password: "pw" });
      return json({ accountId: "A1", username: "ana", displayName: "Ana" });
    });
    const me = await new AuthApi({ fetch }).login("ana", "pw");
    expect(me.displayName).toBe("Ana");
  });

  it("reports invalid credentials and rate limits with Retry-After", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ status: 401, code: "auth.invalid_credentials" }, 401))
      .mockResolvedValueOnce(json({ status: 429, code: "auth.rate_limited" }, 429, { "Retry-After": "60" }));
    const auth = new AuthApi({ fetch });
    await expect(auth.login("ana", "bad")).rejects.toMatchObject({ code: "auth.invalid_credentials" });
    await expect(auth.login("ana", "bad")).rejects.toMatchObject({ code: "auth.rate_limited", retryAfter: 60 });
  });

  it("accepts 204 on logout", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    await expect(new AuthApi({ fetch }).logout()).resolves.toBeUndefined();
  });
});

describe("OAuthApi", () => {
  const request = { client_id: "https://app.example/client.json", redirect_uri: "https://app.example/cb", state: "s" };

  it("posts the page's parameters to check and tells a redirect from a consent", async () => {
    const consent = { client: { id: request.client_id, name: "App", kind: "metadata", redirectHost: "app.example", loopback: false }, scopes: ["mail:read"], resource: "https://mail.example/mcp" };
    const fetch = vi
      .fn(async (_url: string, _init: RequestInit = {}) => json(consent))
      .mockImplementationOnce(async () => json({ redirect: "https://app.example/cb?error=invalid_scope" }));
    const api = new OAuthApi({ fetch });
    const first = await api.authorizeCheck(request);
    expect(isOAuthRedirect(first)).toBe(true);
    const second = await api.authorizeCheck(request);
    expect(isOAuthRedirect(second)).toBe(false);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/oauth/authorize/check");
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>)["X-RustPost-Request"]).toBe("1");
    expect(JSON.parse(String(init?.body))).toEqual({ request });
  });

  it("tells a redirect from any other answer without throwing", () => {
    expect(isOAuthRedirect({ redirect: "https://app.example/cb?error=x" })).toBe(true);
    for (const answer of [null, undefined, 7, "https://app.example/cb", [], { redirect: 7 }, { redirect: null }, { client: {} }]) {
      expect(isOAuthRedirect(answer)).toBe(false);
    }
  });

  it("sends the ticked scopes only with an approval, and the account shown with either decision", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit = {}) => json({ redirect: "https://app.example/cb?code=c" }));
    const api = new OAuthApi({ fetch });
    await api.authorizeDecide(request, "A1", { approve: true, scopes: ["mail:read"] });
    await api.authorizeDecide(request, "A1", { approve: false });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/oauth/authorize/decide", "/api/oauth/authorize/decide"]);
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toEqual({ request, accountId: "A1", approve: true, scopes: ["mail:read"] });
    expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body))).toEqual({ request, accountId: "A1", approve: false });
  });

  it("reports a decision for an account that is no longer signed in", async () => {
    const fetch = vi.fn(async () => json({ status: 409, code: "oauth.account_changed" }, 409));
    await expect(new OAuthApi({ fetch }).authorizeDecide(request, "A1", { approve: false })).rejects.toMatchObject({ status: 409, code: "oauth.account_changed" });
  });

  it("reports the oauth problem codes", async () => {
    const fetch = vi.fn(async () => json({ status: 400, code: "oauth.invalid_redirect_uri" }, 400));
    await expect(new OAuthApi({ fetch }).authorizeCheck(request)).rejects.toMatchObject({ status: 400, code: "oauth.invalid_redirect_uri" });
  });

  it("lists grants with their account and deletes one for that account with the CSRF header, accepting 204", async () => {
    const list = { accountId: "A 1&x", grants: [{ id: "g/1", client: { id: "r4nd0m", name: "App", kind: "registered" }, scopes: ["mail:read"], createdAt: 1796000000, lastUsedAt: null }] };
    const fetch = vi.fn(async (_url: string, init: RequestInit = {}) => (init.method === "DELETE" ? new Response(null, { status: 204 }) : json(list)));
    const api = new OAuthApi({ fetch });
    await expect(api.listGrants()).resolves.toEqual(list);
    await expect(api.deleteGrant("g/1", list.accountId)).resolves.toBeUndefined();
    const [url, init] = fetch.mock.calls[1]!;
    // The account the list was shown for travels with the removal (mcp.md 6.3).
    expect(url).toBe("/api/oauth/grants/g%2F1?accountId=A%201%26x");
    expect(new URL(url, "https://mail.example.test").searchParams.get("accountId")).toBe(list.accountId);
    expect(init?.method).toBe("DELETE");
    expect((init?.headers as Record<string, string>)["X-RustPost-Request"]).toBe("1");
    expect(init?.credentials).toBe("same-origin");
  });

  it("asks to remove the app's notes too only when told to", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }));
    const api = new OAuthApi({ fetch });
    await api.deleteGrant("g1", "A1");
    await api.deleteGrant("g1", "A1", undefined, {});
    await api.deleteGrant("g1", "A1", undefined, { removeNotesOf: "https://app.example/c.json?a=1&b" });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/oauth/grants/g1?accountId=A1",
      "/api/oauth/grants/g1?accountId=A1",
      "/api/oauth/grants/g1?accountId=A1&removeNotes=true&clientId=https%3A%2F%2Fapp.example%2Fc.json%3Fa%3D1%26b",
    ]);
  });

  it("deletes the notes of a client without a grant, for the account the list was shown for", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }));
    await new OAuthApi({ fetch }).deleteNotes("https://app.example/c.json", "A 1");
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/oauth/notes?accountId=A%201&clientId=https%3A%2F%2Fapp.example%2Fc.json");
    expect(init?.method).toBe("DELETE");
  });

  it("reports a removal for an account that is no longer signed in", async () => {
    const fetch = vi.fn(async () => json({ status: 409, code: "oauth.account_changed" }, 409));
    await expect(new OAuthApi({ fetch }).deleteGrant("g1", "A1")).rejects.toMatchObject({ status: 409, code: "oauth.account_changed" });
  });
});

describe("SpamPreferencesApi", () => {
  it("reads the preferences, with the defaults for fields the answer leaves out", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit = {}) => json({ sensitivity: "high" }));
    await expect(new SpamPreferencesApi({ fetch }).get()).resolves.toEqual({ sensitivity: "high", quarantine: true });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/spam/preferences");
    expect(init?.method).toBe("GET");
  });

  it("reads whose preferences the answer holds, and sends it back for the server to check", async () => {
    const fetch = vi.fn(async (_url: string, init: RequestInit = {}) => json({ ...(init.body ? JSON.parse(String(init.body)) : { sensitivity: "low", quarantine: true }), accountId: "acc1" }));
    const api = new SpamPreferencesApi({ fetch });
    const read = await api.get();
    expect(read).toEqual({ sensitivity: "low", quarantine: true, accountId: "acc1" });
    await api.put(read);
    expect(JSON.parse(String(fetch.mock.calls[1]![1]!.body))).toEqual({ sensitivity: "low", quarantine: true, accountId: "acc1" });
  });

  it("saves with PUT, the CSRF header and a JSON body of both fields only", async () => {
    const fetch = vi.fn(async (_url: string, init: RequestInit = {}) => json(JSON.parse(String(init.body))));
    const signal = new AbortController().signal;
    const saved = await new SpamPreferencesApi({ fetch }).put({ sensitivity: "low", quarantine: false, extra: 1 } as never, signal);
    expect(saved).toEqual({ sensitivity: "low", quarantine: false });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/spam/preferences");
    expect(init?.method).toBe("PUT");
    expect(init?.signal).toBe(signal);
    expect(init?.credentials).toBe("same-origin");
    const headers = init?.headers as Record<string, string>;
    expect(headers["X-RustPost-Request"]).toBe("1");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({ sensitivity: "low", quarantine: false });
  });

  it("does not take an answer of the wrong shape for preferences", async () => {
    for (const answer of [null, [], { sensitivity: "paranoid" }, { quarantine: "yes" }]) {
      const fetch = vi.fn(async () => json(answer));
      await expect(new SpamPreferencesApi({ fetch }).get()).rejects.toThrow(TypeError);
    }
  });

  it("reports the server's refusal", async () => {
    const fetch = vi.fn(async () => json({ status: 400, code: "request.invalid" }, 400));
    await expect(new SpamPreferencesApi({ fetch }).put({ sensitivity: "normal", quarantine: true })).rejects.toMatchObject({ status: 400, code: "request.invalid" });
  });
});

describe("startPolling", () => {
  it("refreshes on the interval and on focus, never twice at once", async () => {
    vi.useFakeTimers();
    const listeners = new Map<string, () => void>();
    const target = {
      addEventListener: (name: string, fn: () => void) => void listeners.set(name, fn),
      removeEventListener: (name: string) => void listeners.delete(name),
    };
    const doc = { ...target, visibilityState: "visible" };
    let resolve: () => void = () => {};
    const refresh = vi.fn(() => new Promise<void>((r) => (resolve = r)));
    const stop = startPolling({ refresh, intervalMs: 30_000, target, doc });

    vi.advanceTimersByTime(30_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    listeners.get("focus")?.();
    listeners.get("focus")?.();
    expect(refresh).toHaveBeenCalledTimes(1);
    resolve();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));

    stop();
    expect(listeners.size).toBe(0);
    vi.useRealTimers();
  });
});

describe("webmail v2 requests", () => {
  it("adds the submission capability only when Identity or EmailSubmission is called", async () => {
    const usings: string[][] = [];
    const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url === "/jmap/session") return json(session);
      const body = JSON.parse(String(init.body)) as { using: string[]; methodCalls: [string, unknown, string][] };
      usings.push(body.using);
      return json({ sessionState: "s1", methodResponses: body.methodCalls.map(([name, , id]) => [name, { list: [] }, id]) });
    });
    const client = new JmapClient({ fetch });
    await client.call("Mailbox/get", { accountId: "A1", ids: null });
    await client.call("Identity/get", { accountId: "A1", ids: null });
    const batch = client.batch();
    batch.call("Email/set", { accountId: "A1", create: {} });
    batch.call("EmailSubmission/set", { accountId: "A1", create: {} });
    await batch.send();
    expect(usings).toEqual([
      ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"],
      ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:submission"],
      ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:submission"],
    ]);
  });

  it("reads the implicit Email/set answer of onSuccessUpdateEmail", async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url === "/jmap/session") return json(session);
      return json({
        sessionState: "s1",
        methodResponses: [
          ["EmailSubmission/set", { created: { s1: { id: "S1" } } }, "c0"],
          ["Email/set", { updated: { E9: null } }, "c0"],
        ],
      });
    });
    const client = new JmapClient({ fetch });
    const batch = client.batch();
    const submit = batch.call("EmailSubmission/set", { accountId: "A1", create: { s1: { identityId: "I1", emailId: "E9" } } });
    const result = await batch.send();
    expect(result.get(submit).created).toEqual({ s1: { id: "S1" } });
    expect(result.implicit(submit, "Email/set")?.updated).toEqual({ E9: null });
  });

  it("uploads raw bytes with their type and the CSRF header", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url === "/jmap/session") return json(session);
      seen.push({ url, init });
      return json({ accountId: "A1", blobId: "B7-2", type: "image/png", size: 3 }, 201);
    });
    const progress: number[] = [];
    const client = new JmapClient({ fetch });
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const answer = await client.upload(blob, "image/png", { onProgress: (loaded) => progress.push(loaded) });
    expect(answer.blobId).toBe("B7-2");
    expect(seen[0]!.url).toBe("/jmap/upload/A1/");
    const headers = seen[0]!.init.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("image/png");
    expect(headers["X-RustPost-Request"]).toBe("1");
    expect(seen[0]!.init.body).toBe(blob);
    expect(progress).toEqual([0, 3]);
  });

  it("turns a 413 upload answer into a problem", async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url === "/jmap/session") return json(session);
      return new Response(JSON.stringify({ code: "request.invalid", status: 413 }), {
        status: 413,
        headers: { "Content-Type": "application/problem+json" },
      });
    });
    const client = new JmapClient({ fetch });
    await expect(client.upload(new Blob(["x"]), "text/plain")).rejects.toMatchObject({ status: 413, code: "request.invalid" });
  });
});

describe("calendar requests", () => {
  it("adds the calendar capabilities each method family needs", () => {
    const call = (name: string): [string, Record<string, unknown>, string] => [name, {}, "c0"];
    const base = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"];
    expect(capabilitiesFor([call("Calendar/get"), call("CalendarEvent/query")])).toEqual([...base, CALENDARS_CAPABILITY]);
    expect(capabilitiesFor([call("ParticipantIdentity/get")])).toEqual([...base, CALENDARS_CAPABILITY]);
    expect(capabilitiesFor([call("Principal/query")])).toEqual([...base, PRINCIPALS_CAPABILITY]);
    expect(capabilitiesFor([call("FreeBusy/get")])).toEqual([...base, RUSTPOST_CALENDARS_CAPABILITY]);
    expect(capabilitiesFor([call("CalendarInvite/get"), call("Email/get")])).toEqual([...base, RUSTPOST_CALENDARS_CAPABILITY]);
    expect(capabilitiesFor([call("Email/get")])).toEqual(base);
  });

  it("lists the own calendar account first, then the sharers by name", () => {
    const capability = { mayCreateCalendar: false };
    const shared: Session = {
      ...session,
      accounts: {
        S2: { name: "marco@example.org", isPersonal: false, isReadOnly: true, accountCapabilities: { [CALENDARS_CAPABILITY]: capability } },
        A1: { name: "ana@example.org", isPersonal: true, isReadOnly: false, accountCapabilities: { [CALENDARS_CAPABILITY]: { mayCreateCalendar: true } } },
        S1: { name: "bo@example.org", isPersonal: false, isReadOnly: false, accountCapabilities: { [CALENDARS_CAPABILITY]: capability } },
        M9: { name: "mail-only", isPersonal: false, isReadOnly: false, accountCapabilities: {} },
      },
      primaryAccounts: { [CALENDARS_CAPABILITY]: "A1" },
    };
    expect(calendarAccounts(shared).map((account) => [account.id, account.isReadOnly])).toEqual([
      ["A1", false],
      ["S1", false],
      ["S2", true],
    ]);
  });
});

describe("contacts requests", () => {
  const call = (name: string): [string, Record<string, unknown>, string] => [name, {}, "c0"];
  const base = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"];

  it("adds the contacts capability to the RFC 9610 methods and the RustPost one to the others", () => {
    expect(capabilitiesFor([call("AddressBook/get"), call("ContactCard/query")])).toEqual([...base, CONTACTS_CAPABILITY]);
    expect(capabilitiesFor([call("Recipient/suggest")])).toEqual([...base, RUSTPOST_CONTACTS_CAPABILITY]);
    expect(capabilitiesFor([call("ContactGroup/expand"), call("ContactIndex/get"), call("ContactKey/get")])).toEqual([...base, RUSTPOST_CONTACTS_CAPABILITY]);
    // Import is a RustPost method on a ContactCard name: both.
    expect(capabilitiesFor([call("ContactCard/import")])).toEqual([...base, CONTACTS_CAPABILITY, RUSTPOST_CONTACTS_CAPABILITY]);
    expect(capabilitiesFor([call("ContactCard/get"), call("Principal/query")])).toEqual([...base, PRINCIPALS_CAPABILITY, CONTACTS_CAPABILITY]);
  });

  it("lists the own account, then sharers by name, then the directory, and skips calendar-only accounts", () => {
    const capability = { maxAddressBooksPerCard: 1, mayCreateAddressBook: false };
    const shared: Session = {
      ...session,
      accounts: {
        "dir-o1": { name: "Directory", isPersonal: false, isReadOnly: true, accountCapabilities: { [CONTACTS_CAPABILITY]: capability } },
        S2: { name: "marco@example.org", isPersonal: false, isReadOnly: true, accountCapabilities: { [CONTACTS_CAPABILITY]: capability } },
        A1: {
          name: "ana@example.org",
          isPersonal: true,
          isReadOnly: false,
          accountCapabilities: { [CONTACTS_CAPABILITY]: { ...capability, mayCreateAddressBook: true }, [RUSTPOST_CONTACTS_CAPABILITY]: { directoryAccountId: "dir-o1" } },
        },
        S1: { name: "bo@example.org", isPersonal: false, isReadOnly: false, accountCapabilities: { [CONTACTS_CAPABILITY]: capability } },
        C1: { name: "cal-only@example.org", isPersonal: false, isReadOnly: false, accountCapabilities: { [CALENDARS_CAPABILITY]: {} } },
      },
      primaryAccounts: { [CONTACTS_CAPABILITY]: "A1" },
    };
    expect(contactsAccounts(shared).map((account) => [account.id, account.kind, account.isReadOnly])).toEqual([
      ["A1", "own", false],
      ["S1", "shared", false],
      ["S2", "shared", true],
      ["dir-o1", "directory", true],
    ]);
  });

  it("uploads into another account when asked", async () => {
    const urls: string[] = [];
    const fetch = vi.fn(async (url: string) => {
      urls.push(url);
      if (url === "/jmap/session") return json(session);
      return json({ accountId: "S1", blobId: "U1", type: "text/vcard", size: 1 }, 201);
    });
    const client = new JmapClient({ fetch });
    await client.upload(new Blob(["x"]), "text/vcard", { accountId: "S1" });
    expect(urls.at(-1)).toBe("/jmap/upload/S1/");
  });
});

describe("filter capabilities", () => {
  const base = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"];
  const call = (name: string, args: Record<string, unknown> = {}): [string, Record<string, unknown>, string] => [name, args, "c0"];

  it("adds the sieve, vacation and RustPost capabilities for their methods", () => {
    expect(capabilitiesFor([call("SieveScript/get", { properties: ["id", "name", "blobId", "isActive"] })])).toEqual([...base, SIEVE_CAPABILITY]);
    expect(capabilitiesFor([call("SieveScript/get", { properties: ["id", "errorCount"] })])).toEqual([...base, SIEVE_CAPABILITY, RUSTPOST_SIEVE_CAPABILITY]);
    expect(capabilitiesFor([call("SieveScript/get")])).toEqual([...base, SIEVE_CAPABILITY, RUSTPOST_SIEVE_CAPABILITY]);
    expect(capabilitiesFor([call("SieveScript/set")])).toEqual([...base, SIEVE_CAPABILITY]);
    expect(capabilitiesFor([call("SieveScript/validate")])).toEqual([...base, SIEVE_CAPABILITY, RUSTPOST_SIEVE_CAPABILITY]);
    expect(capabilitiesFor([call("VacationResponse/get")])).toEqual([...base, VACATION_CAPABILITY, RUSTPOST_SIEVE_CAPABILITY]);
    expect(capabilitiesFor([call("SieveRun/get")])).toEqual([...base, RUSTPOST_SIEVE_CAPABILITY]);
  });

  it("reads the account capabilities of the own account", () => {
    const withSieve: Session = {
      ...session,
      accounts: { A1: { ...session.accounts.A1!, accountCapabilities: { [SIEVE_CAPABILITY]: { maxSizeScript: 65536 } } } },
    };
    expect(hasAccountCapability(session, SIEVE_CAPABILITY)).toBe(false);
    expect(hasAccountCapability(withSieve, SIEVE_CAPABILITY)).toBe(true);
    expect(accountCapability<{ maxSizeScript: number }>(withSieve, SIEVE_CAPABILITY)?.maxSizeScript).toBe(65536);
  });
});

describe("crypto requests", () => {
  it("adds the crypto capability for its methods and for Email/get with security", () => {
    const base = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"];
    const call = (name: string, args: Record<string, unknown> = {}): [string, Record<string, unknown>, string] => [name, args, "c0"];
    for (const name of ["CryptoKey/get", "PeerKey/set", "KeyLookup/get", "CryptoSettings/get", "CryptoPki/fetch", "CryptoTrust/get"]) {
      expect(capabilitiesFor([call(name)])).toEqual([...base, CRYPTO_CAPABILITY]);
    }
    expect(capabilitiesFor([call("Email/get", { properties: ["id", "security"] })])).toEqual([...base, CRYPTO_CAPABILITY]);
    expect(capabilitiesFor([call("Email/get", { properties: ["id", "subject"] })])).toEqual(base);
    // Email/import needs only mail; with a submission in the same request, submission too.
    expect(capabilitiesFor([call("Email/import"), call("EmailSubmission/set")])).toEqual([...base, "urn:ietf:params:jmap:submission"]);
  });
});

describe("note requests", () => {
  it("adds the notes capability for Note/get and Note/query only", () => {
    const base = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"];
    const call = (name: string): [string, Record<string, unknown>, string] => [name, {}, "c0"];
    expect(capabilitiesFor([call("Note/query"), call("Email/get")])).toEqual([...base, NOTES_CAPABILITY]);
    expect(capabilitiesFor([call("Note/get")])).toEqual([...base, NOTES_CAPABILITY]);
    expect(capabilitiesFor([call("Mailbox/get"), call("Email/query")])).toEqual(base);
  });
});
