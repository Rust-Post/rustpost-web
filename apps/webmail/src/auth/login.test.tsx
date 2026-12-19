import { i18n } from "@lingui/core";
import { NetworkError, ProblemError } from "@rustpost/jmap-client";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jmap } from "../api.ts";
import { OTHER_ACCOUNT } from "../mock/credentials.ts";
import { ACCOUNT_ID } from "../mock/data.ts";
import { loadJmapSession } from "../settings/session.ts";
import { renderApp } from "../test/renderApp.tsx";
import { loginErrorMessage, requestErrorMessage } from "./problems.ts";
import { apps, header } from "../test/shell.ts";

afterEach(() => vi.unstubAllGlobals());

async function signIn(user: ReturnType<typeof userEvent.setup>, username: string, password: string) {
  await user.clear(await screen.findByLabelText("Username"));
  await user.type(screen.getByLabelText("Username"), username);
  await user.type(screen.getByLabelText("Password"), password);
  await user.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("sign-out", () => {
  it("keeps nothing of the account for the next one, even what was asked for while the sign-out was on its way", async () => {
    const user = userEvent.setup();
    let elsewhere = false;
    const { fetchMock } = renderApp({ signedIn: true, server: { signedInElsewhere: () => elsewhere } });
    await screen.findByRole("tree", { name: "Folders" });
    const real = fetchMock.getMockImplementation()!;
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/api/auth/logout")) await held;
      return real(input, init);
    });

    await user.click(header().getByRole("button", { name: "Account: Demo User" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    // The cookie still works and the mailbox is still there: anything it asks for now is this account's.
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/api/auth/logout"))).toBe(true));
    await loadJmapSession();
    await expect(jmap.accountId()).resolves.toBe(ACCOUNT_ID);
    finish();

    // The next sign-in in this tab is another account's.
    await screen.findByLabelText("Username");
    elsewhere = true;
    await signIn(user, "demo@rustpost.test", "demo");
    await waitFor(() => header().getByRole("button", { name: `Account: ${OTHER_ACCOUNT.displayName}` }));
    // The session the client works with (upload and download addresses, capabilities) is the new account's.
    await expect(jmap.accountId()).resolves.toBe(OTHER_ACCOUNT.accountId);
  });
});

describe("login", () => {
  it("shows the translated message for a wrong password and keeps the username", async () => {
    const user = userEvent.setup();
    renderApp();
    await signIn(user, "demo@rustpost.test", "nope");
    expect(await screen.findByRole("alert")).toHaveTextContent("The username or password is incorrect.");
    expect(screen.getByLabelText("Username")).toHaveValue("demo@rustpost.test");
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("maps the rate limit code", async () => {
    const user = userEvent.setup();
    renderApp();
    for (let attempt = 0; attempt < 6; attempt++) await signIn(user, "demo@rustpost.test", `bad${attempt}`);
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many sign-in attempts");
  });

  it("asks for both fields before calling the server", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderApp();
    await user.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter your username and password.");
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/login"))).toHaveLength(0);
  });

  it("signs in and opens the inbox, sending the CSRF header", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderApp();
    await signIn(user, "demo@rustpost.test", "demo");
    expect(await screen.findByRole("tree", { name: "Folders" })).toBeInTheDocument();
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts.length).toBeGreaterThan(0);
    for (const [, init] of posts) {
      expect(new Headers(init?.headers).get("X-RustPost-Request")).toBe("1");
      expect(init?.credentials).toBe("same-origin");
    }
  });

  it("links to the admin console when the account has an admin role", async () => {
    const user = userEvent.setup();
    renderApp();
    await signIn(user, "demo@rustpost.test", "demo");
    await screen.findByRole("tree", { name: "Folders" });
    expect(apps().getByRole("link", { name: "Admin" })).toHaveAttribute("href", "/admin/");
    await user.click(header().getByRole("button", { name: /^Account:/ }));
    expect(await screen.findByRole("menuitem", { name: "Admin console" })).toHaveAttribute("href", "/admin/");
  });

  it("maps every contract code to its own text", () => {
    const text = (error: unknown) => i18n._(loginErrorMessage(error));
    const codes = [
      ["auth.invalid_credentials", 401],
      ["auth.rate_limited", 429],
      ["csrf.missing_header", 403],
      ["request.invalid", 400],
      ["server.error", 500],
    ] as const;
    const messages = codes.map(([code, status]) => text(new ProblemError(status, { code })));
    expect(new Set(messages).size).toBe(codes.length);
    expect(text(new ProblemError(403, { code: "csrf.bad_origin" }))).toBe(text(new ProblemError(403, { code: "csrf.missing_header" })));
    // A code is believed only with its own status: a failing server is not a wrong password.
    expect(text(new ProblemError(500, { code: "auth.invalid_credentials" }))).toBe("The server had a problem. Try again later.");
    expect(text(new ProblemError(503, { code: "auth.rate_limited" }))).toBe("The server had a problem. Try again later.");
    expect(text(new ProblemError(400, { code: "auth.invalid_credentials" }))).toBe("Enter your username and password.");
    expect(text(new NetworkError(new TypeError("offline")))).toMatch(/reach the server/);
  });

  it("says a request was rate limited only for the contract's 429", () => {
    const text = (error: unknown) => i18n._(requestErrorMessage(error));
    expect(text(new ProblemError(429, { code: "auth.rate_limited" }))).toBe("Too many requests. Wait a moment and try again.");
    expect(text(new ProblemError(429, {}))).toBe("Too many requests. Wait a moment and try again.");
    expect(text(new ProblemError(500, { code: "auth.rate_limited" }))).toBe("Something went wrong. Try again.");
  });
});

describe("session", () => {
  it("goes straight to the mailbox when the cookie session is valid", async () => {
    renderApp({ signedIn: true });
    await waitFor(() => expect(screen.getByRole("tree", { name: "Folders" })).toBeInTheDocument());
  });
});
