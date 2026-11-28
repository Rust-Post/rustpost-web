import { i18n } from "@lingui/core";
import { NetworkError, ProblemError } from "@rustpost/jmap-client";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../test/renderApp.tsx";
import { loginErrorMessage } from "./problems.ts";

afterEach(() => vi.unstubAllGlobals());

async function signIn(user: ReturnType<typeof userEvent.setup>, username: string, password: string) {
  await user.clear(await screen.findByLabelText("Username"));
  await user.type(screen.getByLabelText("Username"), username);
  await user.type(screen.getByLabelText("Password"), password);
  await user.click(screen.getByRole("button", { name: "Sign in" }));
}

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
    expect(screen.getByRole("link", { name: "Admin" })).toHaveAttribute("href", "/admin/");
    await user.click(screen.getByRole("button", { name: /^Account:/ }));
    expect(await screen.findByRole("menuitem", { name: "Admin console" })).toHaveAttribute("href", "/admin/");
  });

  it("maps every contract code to its own text", () => {
    const text = (error: unknown) => i18n._(loginErrorMessage(error));
    const codes = ["auth.invalid_credentials", "auth.rate_limited", "csrf.missing_header", "request.invalid", "server.error"];
    const messages = codes.map((code) => text(new ProblemError(400, { code })));
    expect(new Set(messages).size).toBe(codes.length);
    expect(text(new ProblemError(403, { code: "csrf.bad_origin" }))).toBe(text(new ProblemError(403, { code: "csrf.missing_header" })));
    expect(text(new NetworkError(new TypeError("offline")))).toMatch(/reach the server/);
  });
});

describe("session", () => {
  it("goes straight to the mailbox when the cookie session is valid", async () => {
    renderApp({ signedIn: true });
    await waitFor(() => expect(screen.getByRole("tree", { name: "Folders" })).toBeInTheDocument());
  });
});
