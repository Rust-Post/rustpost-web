import { i18n } from "@lingui/core";
import { ProblemError } from "@rustpost/jmap-client";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAccountChanged, isOAuthRefusal, isRefusedBeforeRecording, oauthErrorMessage } from "../auth/problems.ts";
import { OTHER_ACCOUNT } from "../mock/credentials.ts";
import { ACCOUNT_ID } from "../mock/data.ts";
import { MOCK_OAUTH_CLAUDE, MOCK_OAUTH_REGISTERED, MOCK_OAUTH_UNREACHABLE } from "../mock/oauth.ts";
import { MockServer } from "../mock/server.ts";
import { renderApp } from "../test/renderApp.tsx";
import { setNavigate, STILL_HERE_MS } from "./navigate.ts";
import { publisherHost } from "./client.ts";
import { authorizeRequest, isAuthorizePath, isSafeRedirect, redirectTarget } from "./route.ts";

const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const CLAUDE = {
  client_id: MOCK_OAUTH_CLAUDE,
  redirect_uri: "https://claude.ai/callback",
  response_type: "code",
  code_challenge: CHALLENGE,
  code_challenge_method: "S256",
  state: "xyz",
  scope: "mail:read mail:write mail:send",
};
const LOCAL = { ...CLAUDE, client_id: MOCK_OAUTH_REGISTERED, redirect_uri: "http://127.0.0.1:53211/callback" };

let navigated: string[];
let restoreNavigate: () => void;

beforeEach(() => {
  navigated = [];
  restoreNavigate = setNavigate((url) => void navigated.push(url));
});

afterEach(() => {
  restoreNavigate();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

function open(params: Record<string, string>, options: Parameters<typeof renderApp>[0] = { signedIn: true }) {
  window.history.replaceState(null, "", `/oauth/authorize?${new URLSearchParams(params)}`);
  return renderApp(options);
}

/** The JSON bodies posted to an endpoint, in order. */
function posted(fetchMock: ReturnType<typeof renderApp>["fetchMock"], path: string): Record<string, unknown>[] {
  return fetchMock.mock.calls.filter(([url]) => String(url).endsWith(path)).map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
}

const scope = (name: RegExp) => screen.getByRole("checkbox", { name });

/** A problem answer, or with no body a bare status page from something in between. */
const problemResponse = (status: number, body: Record<string, unknown> | null) =>
  body === null
    ? new Response("<html>Bad gateway</html>", { status, headers: { "Content-Type": "text/html" } })
    : new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/problem+json" } });

describe("consent page", () => {
  it("shows the app, where it returns to and the account, without warnings for a verified web client", async () => {
    const { fetchMock } = open(CLAUDE);
    const heading = await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(posted(fetchMock, "/api/oauth/authorize/check")).toEqual([{ request: CLAUDE }]);
    expect(screen.getByText("You will return to").nextElementSibling).toHaveTextContent("claude.ai");
    // The name is the app's claim; the host that serves its document is what the server verified.
    expect(screen.getByText("Calls itself").nextElementSibling).toHaveTextContent("Claude");
    expect(screen.getByText("Published by").nextElementSibling).toHaveTextContent("claude.ai (verified)");
    const site = screen.getByRole("link", { name: "https://claude.ai" });
    expect(site).toHaveAttribute("rel", "noopener noreferrer");
    expect(site).toHaveAttribute("target", "_blank");
    expect(screen.getByText("Signed in as").parentElement).toHaveTextContent("demo@rustpost.test");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText(/content of your messages is shared with the app.*Settings → Connected apps/)).toBeInTheDocument();
    // The mailbox is not there, and the flow never asks for a credential.
    expect(screen.queryByRole("tree", { name: "Folders" })).not.toBeInTheDocument();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
    expect(navigated).toEqual([]);
  });

  it("warns about a self-declared name and, more strongly, about a redirect to this computer", async () => {
    open(LOCAL);
    await screen.findByRole("heading", { level: 1, name: "Let Inbox Helper use your mail?" });
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toHaveTextContent("This request comes from a program on this computer");
    expect(alerts[1]).toHaveTextContent("The name of this app is not verified");
    expect(screen.queryByText("Published by")).not.toBeInTheDocument();
    expect(screen.getByText("You will return to").nextElementSibling).toHaveTextContent("127.0.0.1:53211");
    // A site that is not https stays text.
    expect(screen.getByText("http://inbox-helper.example")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /inbox-helper/ })).not.toBeInTheDocument();
  });

  it("warns only about the name for a registered client that returns to a website", async () => {
    open({ ...LOCAL, redirect_uri: "https://inbox-helper.example/callback" });
    await screen.findByRole("heading", { level: 1, name: /Inbox Helper/ });
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent("The name of this app is not verified");
  });

  it("ticks reading and organizing, and leaves sending unticked", async () => {
    open(CLAUDE);
    await screen.findByRole("heading", { level: 1 });
    expect(scope(/^Read your mail/)).toBeChecked();
    expect(scope(/^Organize your mail and save drafts/)).toBeChecked();
    expect(scope(/^Send mail as you/)).not.toBeChecked();
    expect(scope(/^Send mail as you/)).toHaveAccessibleDescription(/goes out under your name/);
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Allow" })).toBeEnabled();
  });

  it("allows with only the ticked scopes and returns to the app", async () => {
    const user = userEvent.setup();
    const { fetchMock, server } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1 });
    await user.click(scope(/^Organize your mail/));
    await user.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(navigated).toHaveLength(1));
    expect(posted(fetchMock, "/api/oauth/authorize/decide")).toEqual([{ request: CLAUDE, accountId: ACCOUNT_ID, approve: true, scopes: ["mail:read"] }]);
    const target = new URL(navigated[0]!);
    expect(target.origin + target.pathname).toBe("https://claude.ai/callback");
    expect(target.searchParams.get("code")).toMatch(/^mock-code-/);
    expect(target.searchParams.get("state")).toBe("xyz");
    expect(server.oauth?.grants[0]).toMatchObject({ accountId: ACCOUNT_ID, clientId: MOCK_OAUTH_CLAUDE, scopes: ["mail:read"] });
    expect(await screen.findByText(/Returning to the app/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Allow" })).not.toBeInTheDocument();
  });

  it("leads to Connected apps for the approving account if the page is still open a while after an approval", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      open(CLAUDE);
      await screen.findByRole("heading", { level: 1 });
      await user.click(screen.getByRole("button", { name: "Allow" }));
      await waitFor(() => expect(navigated).toHaveLength(1));
      // Going back is not proof the app received anything, but most of the time it did: no alarm at first.
      expect(screen.getByRole("status")).toHaveTextContent("Returning to the app…");
      expect(screen.queryByRole("link", { name: "Open Connected apps" })).not.toBeInTheDocument();
      expect(screen.queryByText(/You can close this page/)).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(STILL_HERE_MS));
      expect(screen.getByRole("status")).toHaveTextContent(
        "If the app did not open, it may not have received your answer, and your approval may still have been recorded for Demo User (demo@rustpost.test).",
      );
      expect(screen.getByRole("link", { name: "Open Connected apps" })).toHaveAttribute("href", `/#settings/connected-apps?account=${ACCOUNT_ID}&address=demo%40rustpost.test`);
      expect(screen.queryByRole("button", { name: "Allow" })).not.toBeInTheDocument();
      expect(navigated).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says nothing of Connected apps while leaving after a denial, which records nothing", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      open(CLAUDE);
      await screen.findByRole("heading", { level: 1 });
      await user.click(screen.getByRole("button", { name: "Deny" }));
      await waitFor(() => expect(navigated).toHaveLength(1));
      act(() => vi.advanceTimersByTime(STILL_HERE_MS * 2));
      expect(screen.getByRole("status")).toHaveTextContent("Returning to the app… You can close this page if nothing happens.");
      expect(screen.queryByRole("link", { name: "Open Connected apps" })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends mail:send only when the user ticks it", async () => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1 });
    await user.click(scope(/^Send mail as you/));
    await user.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(navigated).toHaveLength(1));
    expect(posted(fetchMock, "/api/oauth/authorize/decide")[0]).toMatchObject({ approve: true, scopes: ["mail:read", "mail:write", "mail:send"] });
  });

  it("disables Allow when nothing is ticked", async () => {
    const user = userEvent.setup();
    const { fetchMock } = open({ ...CLAUDE, scope: "mail:send" });
    await screen.findByRole("heading", { level: 1 });
    const allow = screen.getByRole("button", { name: "Allow" });
    expect(allow).toBeDisabled();
    expect(allow).toHaveAccessibleDescription("Tick at least one permission to allow.");
    expect(screen.getByRole("button", { name: "Deny" })).toBeEnabled();
    await user.click(scope(/^Send mail as you/));
    expect(allow).toBeEnabled();
    await user.click(scope(/^Send mail as you/));
    expect(allow).toBeDisabled();
    expect(posted(fetchMock, "/api/oauth/authorize/decide")).toEqual([]);
  });

  it("denies without scopes, creates nothing and returns to the app with the error", async () => {
    const user = userEvent.setup();
    const { fetchMock, server } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1 });
    const before = server.oauth?.grants.length;
    await user.click(screen.getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(navigated).toHaveLength(1));
    expect(posted(fetchMock, "/api/oauth/authorize/decide")).toEqual([{ request: CLAUDE, accountId: ACCOUNT_ID, approve: false }]);
    expect(new URL(navigated[0]!).searchParams.get("error")).toBe("access_denied");
    expect(server.oauth?.grants).toHaveLength(before ?? -1);
  });

  it("disables both buttons while the decision is in flight and sends it once", async () => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1 });
    const real = fetchMock.getMockImplementation()!;
    let release: () => void = () => {};
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/decide")) await new Promise<void>((resolve) => (release = resolve));
      return real(input, init);
    });
    const allow = screen.getByRole("button", { name: "Allow" });
    await user.click(allow);
    expect(allow).toBeDisabled();
    expect(screen.getByRole("button", { name: "Deny" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Use another account" })).toBeDisabled();
    expect(scope(/^Read your mail/)).toBeDisabled();
    release();
    await waitFor(() => expect(navigated).toHaveLength(1));
    expect(posted(fetchMock, "/api/oauth/authorize/decide")).toHaveLength(1);
  });

  it("never navigates by itself when the check answers with a redirect: it says so and waits for a click", async () => {
    const user = userEvent.setup();
    const { fetchMock } = open({ ...CLAUDE, response_type: "token" });
    const heading = await screen.findByRole("heading", { level: 1, name: "This app's request is not valid" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByRole("alert")).toHaveTextContent("Nothing was shared with the app.");
    expect(screen.getByText("You would return to").nextElementSibling).toHaveTextContent("claude.ai");
    expect(screen.queryByRole("button", { name: "Allow" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    // Long enough for any timer or effect to have fired.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(navigated).toEqual([]);
    expect(posted(fetchMock, "/api/oauth/authorize/decide")).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Return to claude.ai" }));
    expect(navigated).toHaveLength(1);
    const target = new URL(navigated[0]!);
    expect(target.origin + target.pathname).toBe("https://claude.ai/callback");
    expect(target.searchParams.get("error")).toBe("unsupported_response_type");
    expect(target.searchParams.get("state")).toBe("xyz");
  });

  it.each([
    ["https://evil.example:8443/landing?error=invalid_scope", "evil.example:8443"],
    ["http://127.0.0.1:5000/cb?error=invalid_scope", "127.0.0.1:5000"],
    ["com.example.app:/callback?error=invalid_scope", "com.example.app:"],
    ["https://user:pw@claude.ai.evil.example/x", "claude.ai.evil.example"],
  ])("names where the redirect %s leads and goes there only on a click", async (redirect, shown) => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE);
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/check") ? new Response(JSON.stringify({ redirect }), { status: 200, headers: { "Content-Type": "application/json" } }) : real(input, init),
    );
    await screen.findByRole("heading", { level: 1, name: "This app's request is not valid" });
    expect(screen.getByText("You would return to").nextElementSibling).toHaveTextContent(shown);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(navigated).toEqual([]);
    await user.click(screen.getByRole("button", { name: `Return to ${shown}` }));
    expect(navigated).toEqual([redirect]);
  });

  it.each(["javascript:alert(1)", "data:text/html,x", "/relative", ""])("offers no way to the redirect %j from check", async (redirect) => {
    const { fetchMock } = open(CLAUDE);
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/check") ? new Response(JSON.stringify({ redirect }), { status: 200, headers: { "Content-Type": "application/json" } }) : real(input, init),
    );
    expect(await screen.findByRole("heading", { level: 1, name: "This app can't be connected" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Return to/ })).not.toBeInTheDocument();
    expect(navigated).toEqual([]);
  });

  it.each<[string, unknown]>([
    ["null", null],
    ["a number", 7],
    ["a string", "https://claude.ai/callback"],
    ["an array", []],
    ["an empty object", {}],
    ["a redirect that is not a string", { redirect: 7 }],
    ["a consent with a null client", { client: null, scopes: ["mail:read"] }],
    ["a consent with null scopes", { client: { id: "c", name: "A", kind: "registered", redirectHost: "a.example", loopback: false }, scopes: null }],
    ["a consent whose site is not text", { client: { id: "c", name: "A", uri: 5, kind: "registered", redirectHost: "a.example", loopback: false }, scopes: ["mail:read"] }],
  ])("stops with an error, and no retry, when check answers %s", async (_case, answer) => {
    const { fetchMock } = open(CLAUDE);
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/check") ? new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } }) : real(input, init),
    );
    const heading = await screen.findByRole("heading", { level: 1, name: "This app can't be connected" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByRole("alert")).toHaveTextContent("The server answered in a way this page does not understand.");
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(screen.queryByText("Checking the request…")).not.toBeInTheDocument();
    expect(navigated).toEqual([]);
  });

  it.each([
    ["an http address", "http://claude.ai/oauth/client.json"],
    ["not an address", "claude"],
    ["an address with user info", "https://claude.ai@evil.example/client.json"],
  ])("treats a metadata client whose id is %s as unverified", async (_what, id) => {
    const { fetchMock } = open(CLAUDE);
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/check")
        ? new Response(JSON.stringify({ client: { id, name: "Claude", kind: "metadata", redirectHost: "claude.ai", loopback: false }, scopes: ["mail:read"], resource: "https://mail.example.test/mcp" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        : real(input, init),
    );
    await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" });
    expect(screen.queryByText("Published by")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("The name of this app is not verified");
  });

  it.each([
    ["oauth.invalid_client", { ...CLAUDE, client_id: "nobody" }, "This server does not know the app that sent you here."],
    ["oauth.invalid_redirect_uri", { ...CLAUDE, redirect_uri: "https://evil.example/callback" }, "an address that is not one of its own"],
    ["oauth.client_unreachable", { ...CLAUDE, client_id: MOCK_OAUTH_UNREACHABLE }, "could not get the app's details"],
  ])("shows an error for %s, with no way on and no navigation", async (_code, params, text) => {
    open(params);
    const heading = await screen.findByRole("heading", { level: 1, name: "This app can't be connected" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(screen.getByText(/Nothing was shared with the app/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Allow" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Deny" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    // Only the language menu and the footer's project link remain.
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(navigated).toEqual([]);
  });

  it.each(["oauth.invalid_client", "oauth.invalid_redirect_uri", "oauth.client_unreachable"])("stops with an error when the decision answers %s", async (code) => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1 });
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/decide")
        ? new Response(JSON.stringify({ status: 400, code }), { status: 400, headers: { "Content-Type": "application/problem+json" } })
        : real(input, init),
    );
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect(await screen.findByRole("heading", { level: 1, name: "This app can't be connected" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Allow" })).not.toBeInTheDocument();
    expect(navigated).toEqual([]);
  });

  it("refuses a redirect answer to a denial that would run in this page, and says nothing was shared", async () => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1 });
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/decide") ? new Response(JSON.stringify({ redirect: "javascript:alert(1)" }), { status: 200, headers: { "Content-Type": "application/json" } }) : real(input, init),
    );
    await user.click(screen.getByRole("button", { name: "Deny" }));
    expect(await screen.findByRole("heading", { level: 1, name: "This app can't be connected" })).toBeInTheDocument();
    expect(screen.getByText(/Nothing was shared with the app/)).toBeInTheDocument();
    expect(navigated).toEqual([]);
  });

  it("offers to try again when the server cannot be reached, then shows consent", async () => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE, { signedIn: true });
    const real = fetchMock.getMockImplementation()!;
    let offline = true;
    fetchMock.mockImplementation(async (input, init) => {
      if (offline && String(input).endsWith("/check")) throw new TypeError("offline");
      return real(input, init);
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Can't reach the server.");
    offline = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" })).toBeInTheDocument();
    expect(navigated).toEqual([]);
  });

  it("keeps the choices after a lost denial, says nothing was shared, and lets the user decide again", async () => {
    const user = userEvent.setup();
    const { fetchMock, server } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1 });
    const before = server.oauth!.grants.length;
    const real = fetchMock.getMockImplementation()!;
    let offline = true;
    fetchMock.mockImplementation(async (input, init) => {
      if (offline && String(input).endsWith("/decide")) throw new TypeError("offline");
      return real(input, init);
    });
    await user.click(scope(/^Organize your mail/));
    await user.click(screen.getByRole("button", { name: "Deny" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Can't reach the server.");
    expect(alert).toHaveTextContent("Denying never shares anything, so nothing was shared with the app.");
    expect(scope(/^Organize your mail/)).not.toBeChecked();
    expect(server.oauth!.grants).toHaveLength(before);
    offline = false;
    await user.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(navigated).toHaveLength(1));
    expect(posted(fetchMock, "/api/oauth/authorize/decide").at(-1)).toMatchObject({ approve: true, scopes: ["mail:read"] });
  });

  /** Answers the decision with `answer` after the mock server has handled it, as when the answer is lost on the way back. */
  function loseDecision(fetchMock: ReturnType<typeof renderApp>["fetchMock"], answer: () => Response | never) {
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const response = await real(input, init);
      return String(input).endsWith("/decide") ? answer() : response;
    });
  }

  it.each<[string, () => Response, string]>([
    [
      "the answer is lost",
      () => {
        throw new TypeError("Failed to fetch");
      },
      "The connection was lost before the server confirmed your answer.",
    ],
    ["the server fails", () => problemResponse(500, { status: 500, code: "server.error" }), "The server had a problem before it confirmed your answer."],
    ["a proxy answers 502", () => problemResponse(502, null), "The server had a problem before it confirmed your answer."],
    ["something in between answers a bare 400", () => problemResponse(400, null), "The server had a problem before it confirmed your answer."],
    // Not the server's auth.required: signing in again would lead back to Allow.
    ["something in between answers a bare 401", () => problemResponse(401, null), "The server had a problem before it confirmed your answer."],
    // A code counts only with the status the contract gives it: a failing server may have recorded the grant.
    ["the server fails with the account-change code", () => problemResponse(500, { status: 500, code: "oauth.account_changed" }), "The server had a problem before it confirmed your answer."],
    ["the account-change code comes with another status than 409", () => problemResponse(400, { status: 400, code: "oauth.account_changed" }), "The server had a problem before it confirmed your answer."],
    ["a refusal code comes with another status than its own", () => problemResponse(403, { status: 403, code: "request.invalid" }), "The server had a problem before it confirmed your answer."],
    [
      "the approval answers an address the page will not follow",
      () => new Response(JSON.stringify({ redirect: "javascript:alert(1)" }), { status: 200, headers: { "Content-Type": "application/json" } }),
      "The server answered in a way this page does not understand.",
    ],
  ])("does not offer Allow again, nor say nothing was shared, when %s after an approval", async (_case, answer, reason) => {
    const user = userEvent.setup();
    const { fetchMock, server } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1 });
    const before = server.oauth!.grants.length;
    loseDecision(fetchMock, answer);
    await user.click(screen.getByRole("button", { name: "Allow" }));
    const heading = await screen.findByRole("heading", { level: 1, name: "The app may have access to your mail" });
    await waitFor(() => expect(heading).toHaveFocus());
    // The server did record the grant: the page must not deny it.
    expect(server.oauth!.grants).toHaveLength(before + 1);
    expect(screen.getByRole("alert")).toHaveTextContent(reason);
    // True for every cause, including an answer the page heard but would not follow.
    // Connected apps lists the signed-in account's grants: the page names the account to check, and the link carries it.
    expect(screen.getByText(/^The server may have recorded your approval, so the app could already have access to the mail of/)).toHaveTextContent(
      "the mail of Demo User (demo@rustpost.test). Check Connected apps while signed in as that account",
    );
    expect(screen.queryByText(/did not hear back/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Nothing was shared/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Allow" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Connected apps" })).toHaveAttribute("href", `/#settings/connected-apps?account=${ACCOUNT_ID}&address=demo%40rustpost.test`);
    expect(posted(fetchMock, "/api/oauth/authorize/decide")).toHaveLength(1);
    expect(navigated).toEqual([]);
  });

  it("names the approving account through a message, so that a language can order the name and the address its own way", async () => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1 });
    loseDecision(fetchMock, () => problemResponse(502, null));
    await user.click(screen.getByRole("button", { name: "Allow" }));
    await screen.findByRole("heading", { level: 1, name: "The app may have access to your mail" });
    const sentence = screen.getByText(/^The server may have recorded your approval/);
    expect(sentence).toHaveTextContent("the mail of Demo User (demo@rustpost.test). Check");
    // The catalog's entry for the pair, as the compiler writes "<0>{name}</0> (<1>{address}</1>)".
    const pair = Object.entries(i18n.messages).find(([, message]) => JSON.stringify(message) === JSON.stringify(["<0>", ["name"], "</0> (<1>", ["address"], "</1>)"]));
    expect(pair).toBeDefined();
    const [id, original] = pair!;
    try {
      act(() => i18n.load(i18n.locale, { [id]: ["<1>", ["address"], "</1>, <0>", ["name"], "</0>"] }));
      expect(sentence).toHaveTextContent("the mail of demo@rustpost.test, Demo User. Check");
      // Still marked up as before: the address left to right, the name isolated.
      expect(within(sentence).getByText("demo@rustpost.test")).toHaveAttribute("dir", "ltr");
      expect(within(sentence).getByText("Demo User").tagName).toBe("BDI");
    } finally {
      act(() => i18n.load(i18n.locale, { [id]: original }));
    }
  });

  describe("for an account id no link to Connected apps can carry", () => {
    // Not a JMAP Id (RFC 8620 1.2), which the server's are: Connected apps would not read it back from a link.
    const ODD_ID = "acct 1";
    /** The session says the signed-in account has ODD_ID. */
    function withOddAccountId() {
      const handle = MockServer.prototype.handle;
      vi.spyOn(MockServer.prototype, "handle").mockImplementation(async function (this: MockServer, url, init) {
        const response = await handle.call(this, url, init);
        if (!response || !url.endsWith("/api/auth/me") || !response.ok) return response;
        const me = (await response.json()) as Record<string, unknown>;
        return new Response(JSON.stringify({ ...me, accountId: ODD_ID }), { headers: { "Content-Type": "application/json" } });
      });
    }
    afterEach(() => vi.restoreAllMocks());

    it("offers no link that would lose the account after a lost approval, and still names the account", async () => {
      withOddAccountId();
      const user = userEvent.setup();
      const { fetchMock } = open(CLAUDE);
      await screen.findByRole("heading", { level: 1 });
      loseDecision(fetchMock, () => problemResponse(502, null));
      await user.click(screen.getByRole("button", { name: "Allow" }));
      await screen.findByRole("heading", { level: 1, name: "The app may have access to your mail" });
      expect(posted(fetchMock, "/api/oauth/authorize/decide")).toEqual([expect.objectContaining({ accountId: ODD_ID })]);
      expect(screen.getByText(/^The server may have recorded your approval/)).toHaveTextContent("Demo User (demo@rustpost.test). Check Connected apps while signed in as that account");
      // A link without the account would show whoever is signed in their own list, with no warning.
      expect(screen.queryByRole("link", { name: "Open Connected apps" })).not.toBeInTheDocument();
    });

    it("offers no such link either when the page is still open after an approval", async () => {
      withOddAccountId();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { fetchMock } = open(CLAUDE);
        await screen.findByRole("heading", { level: 1 });
        loseDecision(fetchMock, () => new Response(JSON.stringify({ redirect: "https://claude.ai/callback?code=x&state=xyz" }), { headers: { "Content-Type": "application/json" } }));
        await user.click(screen.getByRole("button", { name: "Allow" }));
        await waitFor(() => expect(navigated).toHaveLength(1));
        act(() => vi.advanceTimersByTime(STILL_HERE_MS));
        expect(screen.getByRole("status")).toHaveTextContent("your approval may still have been recorded for Demo User (demo@rustpost.test)");
        expect(screen.queryByRole("link", { name: "Open Connected apps" })).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it.each([
    ["request.invalid", 400, "This connection request is not valid."],
    ["auth.rate_limited", 429, "Too many requests."],
    ["csrf.bad_origin", 403, "A security check blocked the request."],
  ])("keeps the choices when the server refuses an approval with %s, which records nothing", async (code, status, text) => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1 });
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => (String(input).endsWith("/decide") ? problemResponse(status, { status, code }) : real(input, init)));
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(screen.getByRole("alert")).not.toHaveTextContent("Denying");
    expect(screen.getByRole("button", { name: "Allow" })).toBeEnabled();
    expect(screen.queryByRole("heading", { name: "The app may have access to your mail" })).not.toBeInTheDocument();
  });

  it("keeps the choices, and says the server failed, when a denial answers 500 with the account-change code", async () => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1 });
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => (String(input).endsWith("/decide") ? problemResponse(500, { status: 500, code: "oauth.account_changed" }) : real(input, init)));
    await user.click(screen.getByRole("button", { name: "Deny" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The server had a problem. Try again later.");
    expect(alert).not.toHaveTextContent("changed in another tab");
    expect(posted(fetchMock, "/api/oauth/authorize/check")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Deny" })).toBeEnabled();
  });

  it.each<[string, number, string, string]>([
    ["a failing server says the session ended", 500, "auth.required", "The server had a problem. Try again later."],
    ["a 400 carries the account-change code", 400, "oauth.account_changed", "This connection request is not valid."],
    ["a 403 carries the session code", 403, "auth.required", "A security check blocked the request."],
  ])("keeps the choices and the session when %s after a denial", async (_case, status, code, text) => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" });
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => (String(input).endsWith("/decide") ? problemResponse(status, { status, code }) : real(input, init)));
    await user.click(screen.getByRole("button", { name: "Deny" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(text);
    expect(alert).not.toHaveTextContent("changed in another tab");
    expect(screen.queryByRole("heading", { level: 1, name: "Sign in" })).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/api/auth/logout"))).toBe(false);
    expect(posted(fetchMock, "/api/oauth/authorize/check")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Deny" })).toBeEnabled();
  });

  it.each([500, 503])("says the server failed, and keeps the session, when the check answers %i with the session code", async (status) => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE, { signedIn: true });
    const real = fetchMock.getMockImplementation()!;
    let failing = true;
    fetchMock.mockImplementation(async (input, init) =>
      failing && String(input).endsWith("/check") ? problemResponse(status, { status, code: "auth.required" }) : real(input, init),
    );
    expect(await screen.findByRole("heading", { level: 1, name: "This app can't be connected" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("The server had a problem. Try again later.");
    failing = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" })).toBeInTheDocument();
  });

  it("shows text from the client as text, never as markup", async () => {
    const { fetchMock } = open(CLAUDE);
    const real = fetchMock.getMockImplementation()!;
    const name = '<img src=x onerror="window.pwned=1"><b>Bank</b>';
    fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/check")
        ? new Response(
            JSON.stringify({
              client: { id: "c", name, uri: "javascript:alert(1)", kind: "registered", redirectHost: "<i>evil</i>.example", loopback: false },
              scopes: ["mail:read", "calendar:read"],
              resource: "https://mail.example.test/mcp",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          )
        : real(input, init),
    );
    const heading = await screen.findByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent(`Let ${name} use your mail?`);
    expect(document.querySelector('main img[src="x"], main [onerror]')).toBeNull();
    expect(document.querySelector("main b, main i")).toBeNull();
    expect(screen.getByText("javascript:alert(1)").closest("a")).toBeNull();
    expect(screen.getByText("<i>evil</i>.example")).toBeInTheDocument();
    // A scope this webmail cannot describe shows by its raw name and waits for the user.
    expect(scope(/^calendar:read/)).not.toBeChecked();
    expect(scope(/^Read your mail/)).toBeChecked();
  });
});

describe("consent and the session", () => {
  it("shows the login page first, then consent on the same URL", async () => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE, { signedIn: false });
    const url = window.location.href;
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
    expect(posted(fetchMock, "/api/oauth/authorize/check")).toEqual([]);
    await user.type(screen.getByLabelText("Username"), "demo@rustpost.test");
    await user.type(screen.getByLabelText("Password"), "demo");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" })).toBeInTheDocument();
    expect(window.location.href).toBe(url);
    expect(posted(fetchMock, "/api/oauth/authorize/check")).toEqual([{ request: CLAUDE }]);
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
    expect(navigated).toEqual([]);
  });

  it("signs out to use another account, and asks for consent again after signing in", async () => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE);
    const url = window.location.href;
    await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" });
    await user.click(scope(/^Send mail as you/));
    await user.click(screen.getByRole("button", { name: "Use another account" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/api/auth/logout"))).toBe(true);
    expect(window.location.href).toBe(url);
    await user.type(screen.getByLabelText("Username"), "demo@rustpost.test");
    await user.type(screen.getByLabelText("Password"), "demo");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" });
    // A fresh page: the earlier ticks are gone.
    expect(scope(/^Send mail as you/)).not.toBeChecked();
    expect(posted(fetchMock, "/api/oauth/authorize/check")).toHaveLength(2);
    expect(navigated).toEqual([]);
  });

  it("returns to the login page when the session ends before the decision", async () => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" });
    const real = fetchMock.getMockImplementation()!;
    // The session ended: the decision and the session read that it leads to both answer auth.required.
    fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/decide") || String(input).endsWith("/api/auth/me")
        ? new Response(JSON.stringify({ status: 401, code: "auth.required" }), { status: 401, headers: { "Content-Type": "application/problem+json" } })
        : real(input, init),
    );
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Your session has ended. Sign in again.");
    expect(navigated).toEqual([]);
  });

  it("stays on the consent page, and says the request failed, when the decision answers auth.required but the session goes on", async () => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" });
    const real = fetchMock.getMockImplementation()!;
    // Sent while another tab had signed out and before it signed in again: the session read says the user is signed in.
    fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/decide")
        ? new Response(JSON.stringify({ status: 401, code: "auth.required" }), { status: 401, headers: { "Content-Type": "application/problem+json" } })
        : real(input, init),
    );
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveTextContent("Sign in");
    expect(navigated).toEqual([]);
  });

  it.each([
    ["an approval", "Allow"],
    ["a denial", "Deny"],
  ])("shows consent again for the account now signed in when another tab changed it before %s", async (_case, button) => {
    const user = userEvent.setup();
    let elsewhere = false;
    const { fetchMock, server } = open(CLAUDE, { signedIn: true, server: { signedInElsewhere: () => elsewhere } });
    await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" });
    expect(screen.getByText("Signed in as").parentElement).toHaveTextContent("demo@rustpost.test");
    const before = server.oauth!.grants.length;
    await user.click(scope(/^Send mail as you/));
    elsewhere = true;
    await user.click(screen.getByRole("button", { name: button }));

    const heading = await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByRole("alert")).toHaveTextContent("The signed-in account changed in another tab");
    await waitFor(() => expect(screen.getByText("Signed in as").parentElement).toHaveTextContent(OTHER_ACCOUNT.username));
    expect(screen.getByText("Signed in as").parentElement).not.toHaveTextContent("demo@rustpost.test");
    // The earlier choices were made for the other account.
    expect(scope(/^Send mail as you/)).not.toBeChecked();
    expect(server.oauth!.grants).toHaveLength(before);
    expect(navigated).toEqual([]);
    expect(posted(fetchMock, "/api/oauth/authorize/decide")).toEqual([expect.objectContaining({ accountId: ACCOUNT_ID })]);
    expect(posted(fetchMock, "/api/oauth/authorize/check")).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(navigated).toHaveLength(1));
    expect(new URL(navigated[0]!).searchParams.get("code")).toMatch(/^mock-code-/);
    expect(posted(fetchMock, "/api/oauth/authorize/decide").at(-1)).toMatchObject({ accountId: OTHER_ACCOUNT.accountId, approve: true });
    expect(server.oauth!.grants).toHaveLength(before + 1);
  });

  it("asks who is signed in again on Try again when that failed after the account changed", async () => {
    const user = userEvent.setup();
    let elsewhere = false;
    const { fetchMock } = open(CLAUDE, { signedIn: true, server: { signedInElsewhere: () => elsewhere } });
    await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" });
    const real = fetchMock.getMockImplementation()!;
    let offline = true;
    fetchMock.mockImplementation(async (input, init) => {
      if (offline && String(input).endsWith("/api/auth/me")) throw new TypeError("offline");
      return real(input, init);
    });
    elsewhere = true;
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect(await screen.findByRole("heading", { level: 1, name: "This app can't be connected" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Can't reach the server.");
    expect(screen.queryByRole("button", { name: "Allow" })).not.toBeInTheDocument();
    offline = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" });
    await waitFor(() => expect(screen.getByText("Signed in as").parentElement).toHaveTextContent(OTHER_ACCOUNT.username));
  });

  it("returns to the login page when nobody is signed in any more after the account changed", async () => {
    const user = userEvent.setup();
    const { fetchMock } = open(CLAUDE);
    await screen.findByRole("heading", { level: 1, name: "Let Claude use your mail?" });
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/decide")) return problemResponse(409, { status: 409, code: "oauth.account_changed" });
      if (String(input).endsWith("/api/auth/me")) return problemResponse(401, { status: 401, code: "auth.required" });
      return real(input, init);
    });
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
    expect(navigated).toEqual([]);
  });

  it("opens the mailbox, not consent, on any other path", async () => {
    window.history.replaceState(null, "", "/oauth/authorized?client_id=x");
    const { fetchMock } = renderApp({ signedIn: true });
    expect(await screen.findByRole("tree", { name: "Folders" })).toBeInTheDocument();
    expect(posted(fetchMock, "/api/oauth/authorize/check")).toEqual([]);
  });
});

describe("authorization request helpers", () => {
  it("routes only on the authorization path", () => {
    expect(isAuthorizePath("/oauth/authorize")).toBe(true);
    expect(isAuthorizePath("/oauth/authorize/")).toBe(true);
    for (const path of ["/", "/oauth", "/oauth/authorize/x", "/x/oauth/authorize", "/oauth/authorized", "/OAuth/Authorize"]) {
      expect(isAuthorizePath(path)).toBe(false);
    }
  });

  it("takes the query parameters as strings and refuses a repeated one", () => {
    expect(authorizeRequest("?client_id=https%3A%2F%2Fa.example%2Fc.json&scope=mail%3Aread+mail%3Asend&state=")).toEqual({
      client_id: "https://a.example/c.json",
      scope: "mail:read mail:send",
      state: "",
    });
    expect(authorizeRequest("")).toEqual({});
    expect(authorizeRequest("?redirect_uri=https://a.example/cb&redirect_uri=https://b.example/cb")).toBeNull();
    const odd = authorizeRequest("?__proto__=x&constructor=y") ?? {};
    expect(Object.keys(odd)).toEqual(["__proto__", "constructor"]);
    expect(JSON.parse(JSON.stringify(odd))).toEqual(odd);
    expect(authorizeRequest("?toString=a&toString=b")).toBeNull();
  });

  it("stops without asking the server when a parameter is repeated", async () => {
    window.history.replaceState(null, "", "/oauth/authorize?client_id=a&client_id=b");
    const { fetchMock } = renderApp({ signedIn: true });
    expect(await screen.findByRole("heading", { level: 1, name: "This app can't be connected" })).toBeInTheDocument();
    expect(within(screen.getByRole("alert")).getByText(/This connection request is not valid/)).toBeInTheDocument();
    expect(posted(fetchMock, "/api/oauth/authorize/check")).toEqual([]);
    expect(navigated).toEqual([]);
  });

  it("accepts web, loopback and app-scheme redirects, and nothing that stays in this origin", () => {
    for (const url of ["https://claude.ai/callback?code=1", "http://127.0.0.1:5000/cb?code=1", "com.example.app:/callback?code=1"]) {
      expect(isSafeRedirect(url)).toBe(true);
    }
    for (const url of ["javascript:alert(1)", "JavaScript:alert(1)", " javascript:alert(1)", "data:text/html,x", "blob:https://x/1", "/relative", "", null, undefined, 7]) {
      expect(isSafeRedirect(url)).toBe(false);
    }
  });

  it("names the target of a redirect, or nothing when it must not be followed", () => {
    expect(redirectTarget("https://claude.ai/callback?error=x")).toBe("claude.ai");
    expect(redirectTarget("http://[::1]:8080/cb")).toBe("[::1]:8080");
    expect(redirectTarget("com.example.app:/callback")).toBe("com.example.app:");
    for (const url of ["javascript:alert(1)", "data:text/html,x", "/relative", "", null]) expect(redirectTarget(url)).toBeNull();
  });

  it("takes the publisher only from the https id of a metadata client", () => {
    expect(publisherHost({ kind: "metadata", id: "https://claude.ai/oauth/client.json" })).toBe("claude.ai");
    expect(publisherHost({ kind: "metadata", id: "https://apps.example:8443/c.json" })).toBe("apps.example:8443");
    expect(publisherHost({ kind: "registered", id: "https://claude.ai/oauth/client.json" })).toBeNull();
    for (const id of ["http://claude.ai/c.json", "claude.ai", "", "https://a@b.example/c", "javascript:alert(1)", undefined, 7]) {
      expect(publisherHost({ kind: "metadata", id })).toBeNull();
    }
  });

  it("believes a problem code only with the status the contract gives it", () => {
    expect(isAccountChanged(new ProblemError(409, { code: "oauth.account_changed" }))).toBe(true);
    for (const status of [400, 500, 502]) expect(isAccountChanged(new ProblemError(status, { code: "oauth.account_changed" }))).toBe(false);
    expect(isOAuthRefusal(new ProblemError(400, { code: "oauth.invalid_client" }))).toBe(true);
    expect(isOAuthRefusal(new ProblemError(500, { code: "oauth.invalid_client" }))).toBe(false);
    expect(isOAuthRefusal(new ProblemError(409, { code: "oauth.account_changed" }))).toBe(false);
    for (const [code, status] of [["request.invalid", 400], ["auth.required", 401], ["csrf.bad_origin", 403], ["auth.rate_limited", 429], ["oauth.invalid_client", 400], ["oauth.account_changed", 409]] as const) {
      expect(isRefusedBeforeRecording(new ProblemError(status, { code }))).toBe(true);
      expect(isRefusedBeforeRecording(new ProblemError(500, { code }))).toBe(false);
      expect(isRefusedBeforeRecording(new ProblemError(status === 400 ? 403 : 400, { code }))).toBe(false);
    }
    // A bare status names no code of the server's.
    expect(isRefusedBeforeRecording(new ProblemError(401, {}))).toBe(false);
    expect(i18n._(oauthErrorMessage(new ProblemError(500, { code: "oauth.account_changed" })))).toBe("The server had a problem. Try again later.");
  });

  it("gives each oauth code its own text, with the status the contract gives it", () => {
    const codes = [
      ["oauth.invalid_client", 400],
      ["oauth.invalid_redirect_uri", 400],
      ["oauth.client_unreachable", 400],
      ["oauth.account_changed", 409],
      ["server.error", 500],
    ] as const;
    const messages = codes.map(([code, status]) => i18n._(oauthErrorMessage(new ProblemError(status, { code }))));
    expect(new Set(messages).size).toBe(codes.length);
    // With another status, the status speaks: no text claims what the code alone says.
    expect(i18n._(oauthErrorMessage(new ProblemError(400, { code: "oauth.account_changed" })))).toBe("This connection request is not valid. Go back to the app and try again.");
    expect(i18n._(oauthErrorMessage(new ProblemError(409, { code: "oauth.invalid_client" })))).toBe("This connection request is not valid. Go back to the app and try again.");
    expect(isOAuthRefusal(new ProblemError(409, { code: "oauth.invalid_client" }))).toBe(false);
  });
});

describe("the mock's decision contract", () => {
  const request = { ...CLAUDE, scope: "mail:read" };

  it("requires the account the page showed and refuses another with 409, creating nothing", async () => {
    let elsewhere = false;
    const server = new MockServer({ signedInElsewhere: () => elsewhere, storage: null });
    const before = server.oauth!.grants.length;
    expect(server.oauth!.decide({ request, approve: true, scopes: ["mail:read"] })).toMatchObject({ problem: ["request.invalid", expect.any(String)] });
    elsewhere = true;
    expect(server.oauth!.decide({ request, accountId: ACCOUNT_ID, approve: true, scopes: ["mail:read"] })).toEqual({ problem: ["oauth.account_changed", expect.any(String)], status: 409 });
    expect(server.oauth!.decide({ request, accountId: ACCOUNT_ID, approve: false })).toMatchObject({ status: 409 });
    expect(server.oauth!.grants).toHaveLength(before);
    expect(server.oauth!.decide({ request, accountId: OTHER_ACCOUNT.accountId, approve: true, scopes: ["mail:read"] })).toMatchObject({ status: 200 });
    expect(server.oauth!.grants).toHaveLength(before + 1);
  });

  it("keeps the grants across page loads, newest first, and shows each account only its own", () => {
    const saved = new Map<string, string>();
    const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value), removeItem: (key: string) => void saved.delete(key) };
    let elsewhere = false;
    const first = new MockServer({ signedInElsewhere: () => elsewhere, storage });
    expect(first.oauth!.decide({ request, accountId: ACCOUNT_ID, approve: true, scopes: ["mail:read"] })).toMatchObject({ status: 200 });
    const fresh = first.oauth!.grants[0]!.id;

    // A link into the mailbox loads a new document, and with it a new mock.
    const second = new MockServer({ signedInElsewhere: () => elsewhere, storage });
    const ids = (server: MockServer) => server.oauth!.list().grants.map((grant) => grant.id);
    expect(ids(second)).toEqual([fresh, "G1", "G2"]);
    expect(second.oauth!.list().accountId).toBe(ACCOUNT_ID);
    elsewhere = true;
    // The list names the account it belongs to, which is the one signed in now (docs/mcp.md 6.3).
    expect(second.oauth!.list()).toEqual({ accountId: OTHER_ACCOUNT.accountId, grants: [] });
    // Someone else's grant is left alone.
    expect(second.oauth!.remove(fresh, OTHER_ACCOUNT.accountId)).toBeNull();
    elsewhere = false;
    expect(ids(new MockServer({ signedInElsewhere: () => elsewhere, storage }))).toEqual([fresh, "G1", "G2"]);
    expect(second.oauth!.remove(fresh, ACCOUNT_ID)).toBeNull();
    expect(ids(new MockServer({ signedInElsewhere: () => elsewhere, storage }))).toEqual(["G1", "G2"]);
  });

  it("removes a grant only for the account the page names, which must be the one signed in", async () => {
    const saved = new Map<string, string>([["rustpost.mock.signedIn", "1"]]);
    const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value), removeItem: (key: string) => void saved.delete(key) };
    let elsewhere = false;
    const server = new MockServer({ signedInElsewhere: () => elsewhere, storage });
    const remove = async (query: string) => {
      const answer = (await server.handle(`/api/oauth/grants/G1${query}`, { method: "DELETE", headers: { "X-RustPost-Request": "1" } }))!;
      return [answer.status, answer.status === 204 ? null : ((await answer.json()) as { code: string; title: string })] as const;
    };
    const held = () => server.oauth!.grants.map((grant) => grant.id);

    // Without the account, or with an empty one, the request is not valid.
    expect(await remove("")).toMatchObject([400, { code: "request.invalid" }]);
    expect(await remove("?accountId=")).toMatchObject([400, { code: "request.invalid" }]);
    // Another tab signed in as someone else: the page's account is not the cookie's, and nothing is removed.
    elsewhere = true;
    expect(await remove(`?accountId=${ACCOUNT_ID}`)).toEqual([409, expect.objectContaining({ code: "oauth.account_changed", title: "The signed-in account changed" })]);
    // Nor is another account's grant, for the account that is signed in: that is fine, and changes nothing.
    expect(await remove(`?accountId=${OTHER_ACCOUNT.accountId}`)).toEqual([204, null]);
    expect(held()).toEqual(["G1", "G2"]);
    elsewhere = false;
    expect(await remove(`?accountId=${OTHER_ACCOUNT.accountId}`)).toMatchObject([409, { code: "oauth.account_changed" }]);
    expect(held()).toEqual(["G1", "G2"]);
    expect(await remove(`?accountId=${ACCOUNT_ID}`)).toEqual([204, null]);
    expect(held()).toEqual(["G2"]);
    // Removing it again is fine too.
    expect(await remove(`?accountId=${ACCOUNT_ID}`)).toEqual([204, null]);
  });
});
