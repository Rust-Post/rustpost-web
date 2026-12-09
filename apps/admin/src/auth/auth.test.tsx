import { i18n } from "@lingui/core";
import { NetworkError, ProblemError } from "@rustpost/jmap-client";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIELD_MESSAGES, PROBLEM_MESSAGES, formErrors, problemMessage } from "../api/problems.ts";
import { problem, renderApp, signIn } from "../test/renderApp.tsx";
import { sessionTiming } from "./limited.ts";

afterEach(() => vi.unstubAllGlobals());

describe("sign-in and authorization", () => {
  it("shows the translated message for a wrong password", async () => {
    const { user } = renderApp();
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    await signIn(user, "admin@rustpost.test", "wrong");
    expect(await screen.findByRole("alert")).toHaveTextContent("The username or password is incorrect.");
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("asks for both fields before calling the server", async () => {
    const { user, requests } = renderApp();
    await user.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter your username and password.");
    expect(requests().filter((request) => request.includes("/login"))).toHaveLength(0);
  });

  it("signs an admin in to the overview, with the CSRF header on POST", async () => {
    const { user, fetchMock } = renderApp();
    await signIn(user, "admin@rustpost.test", "admin");
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(await screen.findByText("192,707")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Admin sections" })).toBeInTheDocument();
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts.length).toBeGreaterThan(0);
    for (const [, init] of posts) {
      expect(new Headers(init?.headers).get("X-RustPost-Request")).toBe("1");
      expect(init?.credentials).toBe("same-origin");
    }
  });

  it("tells a user without an admin role that they have no access, with a link to the webmail", async () => {
    const { user } = renderApp();
    await signIn(user, "ana@example.org", "demo");
    expect(await screen.findByRole("heading", { name: "You don't have access to the admin console" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the webmail" })).toHaveAttribute("href", "/");
    expect(screen.queryByRole("navigation", { name: "Admin sections" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sign in with another account" }));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
  });

  it("shows the failure and lets the user retry when the role can't be read after signing in", async () => {
    let offline = true;
    const { user } = renderApp({
      intercept: (url) =>
        offline && url.endsWith("/api/admin/me") ? (Promise.reject(new TypeError("offline")) as unknown as Response) : null,
    });
    await signIn(user, "admin@rustpost.test", "admin");
    expect(await screen.findByRole("alert")).toHaveTextContent("Can't reach the server. Check your connection and try again.");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
    offline = false;
    // The username is still there; only the password was cleared.
    expect(screen.getByLabelText("Username")).toHaveValue("admin@rustpost.test");
    await user.type(screen.getByLabelText("Password"), "admin");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
  });

  it("refuses a disabled account like a wrong password", async () => {
    const { user } = renderApp();
    await signIn(user, "tomas.weber@example.org", "demo");
    expect(await screen.findByRole("alert")).toHaveTextContent("The username or password is incorrect.");
  });

  it("opens the console directly with a valid session, and signs out from the account menu", async () => {
    const { user } = renderApp({ signedInAs: "admin@rustpost.test" });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Account: Alex Moreno" }));
    expect(screen.getByRole("menuitem", { name: "Open webmail" })).toHaveAttribute("href", "/");
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
  });

  it("returns to the login page when the session expires", async () => {
    let expired = false;
    const { user } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url) =>
        expired && url.includes("/api/admin/")
          ? new Response(JSON.stringify({ code: "auth.required", status: 401 }), {
              status: 401,
              headers: { "Content-Type": "application/problem+json" },
            })
          : null,
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expired = true;
    await user.click(within(screen.getByRole("navigation", { name: "Admin sections" })).getByRole("link", { name: "Users" }));
    expect(await screen.findByText("Your session has ended. Sign in again.")).toBeInTheDocument();
  });
});

describe("problem codes", () => {
  const codes = [
    "auth.invalid_credentials",
    "auth.rate_limited",
    "auth.required",
    "csrf.missing_header",
    "csrf.bad_origin",
    "request.invalid",
    "not_found",
    "server.error",
    "admin.forbidden",
    "admin.last_server_admin",
    "domain.taken",
    "domain.invalid",
    "domain.not_empty",
    "domain.unknown",
    "address.taken",
    "address.invalid",
    "password.weak",
    "alias.primary",
    "value.required",
    "value.invalid",
    "grant.invalid",
    "user.unknown",
  ];

  it("has a translated message for every code in the contracts", () => {
    for (const code of codes) expect(PROBLEM_MESSAGES[code], code).toBeDefined();
    const texts = codes.filter((code) => code !== "csrf.bad_origin").map((code) => i18n._(problemMessage(new ProblemError(400, { code }))));
    expect(new Set(texts).size).toBe(texts.length);
    expect(i18n._(problemMessage(new NetworkError(new TypeError("offline"))))).toMatch(/reach the server/);
    expect(i18n._(problemMessage(new ProblemError(503, {})))).toBe("The server had a problem. Try again later.");
  });

  it("maps 422 field errors to the form's fields, and the rest to the form", () => {
    for (const code of ["address.taken", "address.invalid", "domain.unknown", "password.weak", "domain.taken", "domain.invalid"]) {
      expect(FIELD_MESSAGES[code], code).toBeDefined();
    }
    const error = new ProblemError(422, {
      code: "request.invalid",
      errors: [
        { field: "address", code: "address.taken" },
        { field: "password", code: "password.weak" },
      ],
    } as never);
    const mapped = formErrors(error, ["address", "password"]);
    expect(i18n._(mapped.fields.address!)).toBe("Already used by a user or an alias.");
    expect(i18n._(mapped.fields.password!)).toBe("Too short: use at least 10 characters.");
    expect(mapped.form).toBeNull();
    const elsewhere = formErrors(error, ["address"]);
    expect(elsewhere.form).not.toBeNull();
    for (const code of ["value.required", "value.invalid", "grant.invalid", "user.unknown"]) {
      expect(FIELD_MESSAGES[code], code).toBeDefined();
      expect(PROBLEM_MESSAGES[code], code).toBeDefined();
    }
    const nested = new ProblemError(422, {
      code: "request.invalid",
      errors: [{ field: "grants[0].scope", code: "grant.invalid" }],
    } as never);
    const grants = formErrors(nested, ["grants"]);
    expect(i18n._(grants.fields.grants!)).toBe("This admin role isn't valid for that scope.");
    expect(grants.form).toBeNull();
  });
});

describe("session", () => {
  it("does not offer the console to a 403 on the admin me endpoint", async () => {
    renderApp({ signedInAs: "ana@example.org" });
    await waitFor(() => expect(screen.getByRole("heading", { name: "You don't have access to the admin console" })).toBeInTheDocument());
  });

  // jsdom's document never has focus; a tab opened in front has it.
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  // The session cookie is shared by every tab of the browser. Leaving the
  // tab and coming back fires both events; jsdom's tab is always visible.
  const backToThisTab = () => {
    window.dispatchEvent(new Event("blur"));
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  };
  const sections = () => within(screen.getByRole("navigation", { name: "Admin sections" }));

  it("leaves the console when another tab signs in with an account that has no admin role", async () => {
    const { server } = renderApp({ signedInAs: "admin@rustpost.test" });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    server.signInAs("ana@example.org");
    backToThisTab();
    expect(await screen.findByRole("heading", { name: "You don't have access to the admin console" })).toBeInTheDocument();
    expect(screen.getByText("ana@example.org")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Admin sections" })).not.toBeInTheDocument();
  });

  it("leaves the console on the first 403 after another tab changed the account, even without a tab switch", async () => {
    const { server, user } = renderApp({ signedInAs: "admin@rustpost.test" });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    server.signInAs("ana@example.org");
    await user.click(sections().getByRole("link", { name: "Users" }));
    expect(await screen.findByRole("heading", { name: "You don't have access to the admin console" })).toBeInTheDocument();
  });

  it("goes to the login page when another tab signs out", async () => {
    const { server } = renderApp({ signedInAs: "admin@rustpost.test" });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    server.signInAs(null);
    backToThisTab();
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    expect(screen.getByText("Your session has ended. Sign in again.")).toBeInTheDocument();
  });

  it("follows another tab that signs in with another admin account, starting on the overview", async () => {
    const { server } = renderApp({ signedInAs: "admin@rustpost.test", path: "/logs" });
    expect(await screen.findByRole("heading", { name: "Logs" })).toBeInTheDocument();
    server.signInAs("lucia@example.org");
    backToThisTab();
    expect(await screen.findByRole("button", { name: "Account: Lucía Fernández" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Account: Alex Moreno" })).not.toBeInTheDocument();
  });

  it("keeps an admin in the console when a 403 comes from elsewhere while the server says they are an admin", async () => {
    let blocked = false;
    const { requests } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url) => (blocked && url.endsWith("/api/admin/me") ? new Response("blocked", { status: 403 }) : null),
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    blocked = true;
    backToThisTab();
    await waitFor(() => expect(requests().filter((request) => request === "GET /api/admin/me")).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole("navigation", { name: "Admin sections" })).toBeInTheDocument();
  });

  it("ignores the answer of a check that began before signing in", async () => {
    let release: () => void = () => {};
    let hold = false;
    const { server, user } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url, init) => {
        if (!hold || !url.endsWith("/api/admin/me")) return null;
        hold = false;
        // Answered now (nobody is signed in), delivered later.
        const answer = server.handle(url, init);
        return new Promise<void>((resolve) => (release = resolve)).then(() => answer) as unknown as Response;
      },
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    server.signInAs(null);
    backToThisTab();
    expect(await screen.findByText("Your session has ended. Sign in again.")).toBeInTheDocument();
    hold = true;
    backToThisTab();
    await waitFor(() => expect(hold).toBe(false));
    await signIn(user, "admin@rustpost.test", "admin");
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(screen.queryByText("Your session has ended. Sign in again.")).not.toBeInTheDocument();
  });

  it("names the account that is signed in when the cookie changes during a check", async () => {
    let refuse = false;
    const { server } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url) => {
        if (!refuse || !url.endsWith("/api/admin/me")) return null;
        refuse = false;
        // Something in front of the server refuses the admin, then another tab signs in as ana.
        server.signInAs("ana@example.org");
        return new Response("blocked", { status: 403 });
      },
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    refuse = true;
    backToThisTab();
    expect(await screen.findByRole("heading", { name: "You don't have access to the admin console" })).toBeInTheDocument();
    expect(screen.getByText("ana@example.org")).toBeInTheDocument();
  });

  it("starts another admin on the overview even after a login page in between", async () => {
    const { server } = renderApp({ signedInAs: "admin@rustpost.test", path: "/logs" });
    expect(await screen.findByRole("heading", { name: "Logs" })).toBeInTheDocument();
    server.signInAs(null);
    backToThisTab();
    expect(await screen.findByText("Your session has ended. Sign in again.")).toBeInTheDocument();
    server.signInAs("lucia@example.org");
    backToThisTab();
    expect(await screen.findByRole("button", { name: "Account: Lucía Fernández" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
  });

  it("checks once per return to the tab, and not on focus without leaving it", async () => {
    const { requests } = renderApp({ signedInAs: "admin@rustpost.test" });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    const checksSoFar = () => requests().filter((request) => request === "GET /api/admin/me").length;
    const before = checksSoFar();
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(checksSoFar()).toBe(before);
    backToThisTab();
    await waitFor(() => expect(checksSoFar()).toBe(before + 1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(checksSoFar()).toBe(before + 1);
  });

  it("drops a check queued by a 403 when the user signs out here meanwhile", async () => {
    let release: () => void = () => {};
    let hold = false;
    const { server, user } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url, init) => {
        if (url.endsWith("/api/auth/logout")) return Promise.reject(new TypeError("offline")) as unknown as Response;
        if (url.includes("/api/admin/users")) return problem(403, "admin.forbidden");
        if (hold && url.endsWith("/api/admin/me")) {
          hold = false;
          return new Promise<void>((resolve) => (release = resolve)).then(() => server.handle(url, init)) as unknown as Response;
        }
        return null;
      },
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    hold = true;
    backToThisTab();
    await user.click(sections().getByRole("link", { name: "Users" }));
    expect(await screen.findByText("Your admin role doesn't allow this.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Account: Alex Moreno" }));
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Admin sections" })).not.toBeInTheDocument();
  });

  it("checks on the first return of a tab that was opened in the background", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { server } = renderApp({ signedInAs: "admin@rustpost.test" });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    server.signInAs("ana@example.org");
    window.dispatchEvent(new Event("focus"));
    expect(await screen.findByRole("heading", { name: "You don't have access to the admin console" })).toBeInTheDocument();
  });

  it("does not let a 403 that arrives after signing out here reopen the console", async () => {
    let release: () => void = () => {};
    const first = renderApp({ signedInAs: "admin@rustpost.test" });
    const id = first.server.users.find((candidate) => candidate.address === "lucia@example.org")!.id;
    first.unmount();
    const { user } = renderApp({
      signedInAs: "admin@rustpost.test",
      path: `/users/${id}`,
      intercept: (url, init) => {
        if (url.endsWith("/api/auth/logout")) return Promise.reject(new TypeError("offline")) as unknown as Response;
        if (init.method === "PATCH") {
          return new Promise<void>((resolve) => (release = resolve)).then(() =>
            problem(403, "admin.forbidden"),
          ) as unknown as Response;
        }
        return null;
      },
    });
    const section = await screen.findByRole("region", { name: "Name and directory" });
    await user.clear(within(section).getByLabelText("Job title"));
    await user.type(within(section).getByLabelText("Job title"), "Head of sales");
    await user.click(within(section).getByRole("button", { name: "Save" }));
    await user.click(screen.getByRole("button", { name: "Account: Alex Moreno" }));
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Admin sections" })).not.toBeInTheDocument();
  });

  it("keeps the login page after signing out here even if a late 401 arrives", async () => {
    let release: () => void = () => {};
    const first = renderApp({ signedInAs: "admin@rustpost.test" });
    const id = first.server.users.find((candidate) => candidate.address === "lucia@example.org")!.id;
    first.unmount();
    const { user } = renderApp({
      signedInAs: "admin@rustpost.test",
      path: `/users/${id}`,
      intercept: (url, init) => {
        if (url.endsWith("/api/auth/logout")) return Promise.reject(new TypeError("offline")) as unknown as Response;
        if (init.method === "PATCH") {
          return new Promise<void>((resolve) => (release = resolve)).then(() =>
            problem(401, "auth.required"),
          ) as unknown as Response;
        }
        return null;
      },
    });
    const section = await screen.findByRole("region", { name: "Name and directory" });
    await user.clear(within(section).getByLabelText("Job title"));
    await user.type(within(section).getByLabelText("Job title"), "Head of sales");
    await user.click(within(section).getByRole("button", { name: "Save" }));
    await user.click(screen.getByRole("button", { name: "Account: Alex Moreno" }));
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    backToThisTab();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Admin sections" })).not.toBeInTheDocument();
  });

  it("opens the console from the first login page when another tab signs in", async () => {
    const { server } = renderApp();
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    server.signInAs("admin@rustpost.test");
    backToThisTab();
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
  });

  it("does not check the session while a sign-in is on its way", async () => {
    let release: () => void = () => {};
    let hold = false;
    const { server, user, requests } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url, init) => {
        if (!hold || !url.endsWith("/api/admin/me")) return null;
        hold = false;
        return new Promise<void>((resolve) => (release = resolve)).then(() => server.handle(url, init)) as unknown as Response;
      },
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    server.signInAs(null);
    backToThisTab();
    expect(await screen.findByText("Your session has ended. Sign in again.")).toBeInTheDocument();
    hold = true;
    await signIn(user, "admin@rustpost.test", "admin");
    await waitFor(() => expect(hold).toBe(false));
    const asked = () => requests().filter((request) => request === "GET /api/admin/me").length;
    const before = asked();
    backToThisTab();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked()).toBe(before);
    expect(screen.getByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    release();
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
  });

  it("ignores a 401 for a request that the previous console sent", async () => {
    let release: () => void = () => {};
    const first = renderApp({ signedInAs: "admin@rustpost.test" });
    const id = first.server.users.find((candidate) => candidate.address === "lucia@example.org")!.id;
    first.unmount();
    const { server, user, requests } = renderApp({
      signedInAs: "admin@rustpost.test",
      path: `/users/${id}`,
      intercept: (_url, init) =>
        init.method === "PATCH"
          ? (new Promise<void>((resolve) => (release = resolve)).then(() => problem(401, "auth.required")) as unknown as Response)
          : null,
    });
    const section = await screen.findByRole("region", { name: "Name and directory" });
    await user.clear(within(section).getByLabelText("Job title"));
    await user.type(within(section).getByLabelText("Job title"), "Head of sales");
    await user.click(within(section).getByRole("button", { name: "Save" }));
    server.signInAs(null);
    backToThisTab();
    expect(await screen.findByText("Your session has ended. Sign in again.")).toBeInTheDocument();
    await signIn(user, "admin@rustpost.test", "admin");
    expect(await screen.findByRole("navigation", { name: "Admin sections" })).toBeInTheDocument();
    const asked = () => requests().filter((request) => request === "GET /api/admin/me").length;
    const before = asked();
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("navigation", { name: "Admin sections" })).toBeInTheDocument();
    expect(screen.queryByText("Your session has ended. Sign in again.")).not.toBeInTheDocument();
    // Not even a question: the answer was for a console that is gone.
    expect(asked()).toBe(before);
  });

  it("leaves the console at once when a request answers 401 while the logout request hangs", async () => {
    const { server, user } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url) => (url.endsWith("/api/auth/logout") ? (new Promise<Response>(() => {}) as unknown as Response) : null),
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Account: Alex Moreno" }));
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(screen.getByRole("navigation", { name: "Admin sections" })).toBeInTheDocument();
    server.signInAs(null);
    await user.click(sections().getByRole("link", { name: "Users" }));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    // The user chose to leave: the login page doesn't call it an ended session.
    expect(screen.queryByText("Your session has ended. Sign in again.")).not.toBeInTheDocument();
  });

  it("asks the server before believing a 401, and stays when the session is fine", async () => {
    let once = true;
    const { user, requests } = renderApp({
      signedInAs: "admin@rustpost.test",
      // A 401 that is older than the session on screen.
      intercept: (url) => (once && url.includes("/api/admin/users") ? ((once = false), problem(401, "auth.required")) : null),
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    const asked = () => requests().filter((request) => request === "GET /api/admin/me").length;
    const before = asked();
    await user.click(sections().getByRole("link", { name: "Users" }));
    await waitFor(() => expect(asked()).toBe(before + 1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("navigation", { name: "Admin sections" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Sign in to the admin console" })).not.toBeInTheDocument();
  });

  it("waits for the logout request of an earlier sign-out before it signs in again", async () => {
    let release: () => void = () => {};
    const { server, user, requests } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url) => {
        if (!url.endsWith("/api/auth/logout")) return null;
        // The server ends the session; its answer, which clears the cookie, is slow.
        server.signInAs(null);
        return new Promise<Response>((resolve) => (release = () => resolve(new Response(null, { status: 204 })))) as unknown as Response;
      },
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Account: Alex Moreno" }));
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    await user.click(sections().getByRole("link", { name: "Users" }));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    await signIn(user, "admin@rustpost.test", "admin");
    await new Promise((resolve) => setTimeout(resolve, 50));
    // A sign-in sent now could lose its cookie to the logout answer.
    expect(requests()).not.toContain("POST /api/auth/login");
    release();
    expect(await screen.findByRole("navigation", { name: "Admin sections" })).toBeInTheDocument();
    expect(requests()).toContain("POST /api/auth/login");
  });

  describe("time limit of the session requests", () => {
    const usual = sessionTiming.requestMs;
    afterEach(() => {
      sessionTiming.requestMs = usual;
    });

    /** A request that gets no answer: it ends when the app gives up on it. */
    const hangs = (init: RequestInit, aborted: () => void) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () => {
          aborted();
          reject(init.signal?.reason as Error);
        });
      }) as unknown as Response;

    it("gives up on the admin question of the first load and shows the login page", async () => {
      sessionTiming.requestMs = 60;
      let aborted = false;
      renderApp({
        signedInAs: "admin@rustpost.test",
        intercept: (url, init) => (url.endsWith("/api/admin/me") ? hangs(init, () => (aborted = true)) : null),
      });
      expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
      expect(aborted).toBe(true);
    });

    it("gives up on asking who was refused and shows the login page", async () => {
      sessionTiming.requestMs = 60;
      let aborted = false;
      renderApp({
        signedInAs: "ana@example.org",
        intercept: (url, init) => (url.endsWith("/api/auth/me") ? hangs(init, () => (aborted = true)) : null),
      });
      expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
      expect(aborted).toBe(true);
    });

    it("gives up on a sign-in, says so, and lets the user try again", async () => {
      let aborted = false;
      const { user } = renderApp({
        intercept: (url, init) => (url.endsWith("/api/auth/login") ? hangs(init, () => (aborted = true)) : null),
      });
      expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
      sessionTiming.requestMs = 60;
      await signIn(user, "admin@rustpost.test", "admin");
      expect(await screen.findByRole("alert")).toHaveTextContent("Can't reach the server. Check your connection and try again.");
      expect(aborted).toBe(true);
      expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
    });

    it("gives up on a logout request and shows the login page", async () => {
      let aborted = false;
      const { user } = renderApp({
        signedInAs: "admin@rustpost.test",
        intercept: (url, init) => (url.endsWith("/api/auth/logout") ? hangs(init, () => (aborted = true)) : null),
      });
      expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
      sessionTiming.requestMs = 60;
      await user.click(screen.getByRole("button", { name: "Account: Alex Moreno" }));
      await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
      expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
      expect(aborted).toBe(true);
    });
  });

  it("shows that a request failed with 401 when the server can't say who is signed in", async () => {
    let down = false;
    const first = renderApp({ signedInAs: "admin@rustpost.test" });
    const id = first.server.users.find((candidate) => candidate.address === "lucia@example.org")!.id;
    first.unmount();
    const { user } = renderApp({
      signedInAs: "admin@rustpost.test",
      path: `/users/${id}`,
      intercept: (url, init) => {
        if (init.method === "PATCH") return problem(401, "auth.required");
        return down && url.endsWith("/api/admin/me") ? problem(502, "server.error") : null;
      },
    });
    const section = await screen.findByRole("region", { name: "Name and directory" });
    down = true;
    await user.clear(within(section).getByLabelText("Job title"));
    await user.type(within(section).getByLabelText("Job title"), "Head of sales");
    await user.click(within(section).getByRole("button", { name: "Save" }));
    // The console stays, and the page says that the save did not happen.
    expect(await screen.findByText("Your session has ended. Sign in again.")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Admin sections" })).toBeInTheDocument();
    expect(screen.queryByText("Name and directory details saved.")).not.toBeInTheDocument();
  });

  it("sends the logout request on a browser without AbortSignal.any", async () => {
    const any = Object.getOwnPropertyDescriptor(AbortSignal, "any");
    Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true });
    try {
      const { user, requests } = renderApp({ signedInAs: "admin@rustpost.test" });
      expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Account: Alex Moreno" }));
      await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
      expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
      expect(requests()).toContain("POST /api/auth/logout");
    } finally {
      if (any) Object.defineProperty(AbortSignal, "any", any);
    }
  });

  it("checks when the window gets the focus back, without any change of visibility", async () => {
    const { server } = renderApp({ signedInAs: "admin@rustpost.test" });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    server.signInAs("ana@example.org");
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    expect(await screen.findByRole("heading", { name: "You don't have access to the admin console" })).toBeInTheDocument();
  });

  it("checks when the tab becomes visible again in a window that kept the focus", async () => {
    let visibility: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    const { server } = renderApp({ signedInAs: "admin@rustpost.test" });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    server.signInAs("ana@example.org");
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(await screen.findByRole("heading", { name: "You don't have access to the admin console" })).toBeInTheDocument();
  });

  it("checks when the window gets the focus after the tab became visible without it", async () => {
    let visibility: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    const { server } = renderApp({ signedInAs: "admin@rustpost.test" });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    // Another window covers this one and takes the focus.
    window.dispatchEvent(new Event("blur"));
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    // It is uncovered, still without the focus; then the account changes elsewhere.
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    server.signInAs("ana@example.org");
    // The user clicks this window.
    window.dispatchEvent(new Event("focus"));
    expect(await screen.findByRole("heading", { name: "You don't have access to the admin console" })).toBeInTheDocument();
  });

  it.each([403, 502])("offers a retry after an account switch when the second admin check returns %i", async (status) => {
    let failing = false;
    let refused = false;
    const { server, user } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url) => {
        if (!failing || !url.endsWith("/api/admin/me")) return null;
        // Refused by something in front of the server, then refused again or unavailable.
        if (!refused) return ((refused = true), new Response("blocked", { status: 403 }));
        return status === 403 ? new Response("blocked", { status }) : problem(status, "server.error");
      },
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    server.signInAs("lucia@example.org");
    failing = true;
    backToThisTab();
    expect(await screen.findByRole("heading", { name: "The console can't tell what this account may do" })).toBeInTheDocument();
    expect(screen.getByText("lucia@example.org")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Admin sections" })).not.toBeInTheDocument();
    // Trying again says so when the server still doesn't answer.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Still no answer about this account. Try again later.");
    failing = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Account: Lucía Fernández" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
  });

  it("keeps Try again busy until the server has answered, and only then says it still can't tell", async () => {
    let blocked = true;
    let release: (() => void) | null = null;
    const { user } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url) => {
        if (!url.endsWith("/api/admin/me")) return null;
        if (release === null && blocked) return new Response("blocked", { status: 403 });
        // While trying again, the answer waits until the test releases it, and is refused again.
        return new Promise<Response>((resolve) => {
          release = () => resolve(new Response("blocked", { status: 403 }));
        }) as unknown as Response;
      },
    });
    expect(await screen.findByRole("heading", { name: "The console can't tell what this account may do" })).toBeInTheDocument();
    release = () => {};
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(release).not.toBeNull());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in with another account" })).toBeDisabled();
    blocked = true;
    // Answer each admin question of the retry as it comes.
    for (let i = 0; i < 2; i += 1) {
      await waitFor(() => expect(release).toBeInstanceOf(Function));
      const answer = release!;
      release = () => {};
      answer();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(await screen.findByRole("alert")).toHaveTextContent("Still no answer about this account. Try again later.");
    expect(screen.getByRole("button", { name: "Sign in with another account" })).toBeEnabled();
  });

  it("loads the console in StrictMode, as the real build renders it", async () => {
    const { requests } = renderApp({ signedInAs: "admin@rustpost.test", strict: true });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    // StrictMode mounts the gate twice; the first load is stopped before it is asked again.
    expect(requests().filter((request) => request === "GET /api/admin/me").length).toBeLessThanOrEqual(2);
    expect(screen.getByRole("navigation", { name: "Admin sections" })).toBeInTheDocument();
  });

  it("starts the can't-tell page over when it is about another account", async () => {
    const { server, user } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url) => (url.endsWith("/api/admin/me") ? new Response("blocked", { status: 403 }) : null),
    });
    expect(await screen.findByRole("heading", { name: "The console can't tell what this account may do" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    server.signInAs("priya@rustpost.test");
    backToThisTab();
    expect(await screen.findByText("priya@rustpost.test")).toBeInTheDocument();
    // Nobody tried again for this account yet.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("doesn't offer to try again while signing in with another account from the can't-tell page", async () => {
    let release: (() => void) | null = null;
    const { user } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url) => {
        if (url.endsWith("/api/admin/me")) return new Response("blocked", { status: 403 });
        if (url.endsWith("/api/auth/logout")) {
          return new Promise<Response>((resolve) => {
            release = () => resolve(new Response(null, { status: 204 }));
          }) as unknown as Response;
        }
        return null;
      },
    });
    expect(await screen.findByRole("heading", { name: "The console can't tell what this account may do" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sign in with another account" }));
    expect(screen.getByRole("button", { name: "Try again" })).toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await waitFor(() => expect(release).not.toBeNull());
    release!();
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
  });

  it("lets the user sign in with another account from the unreachable page", async () => {
    let refused = false;
    let failing = false;
    const { server, user, requests } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url) => {
        if (!failing || !url.endsWith("/api/admin/me")) return null;
        if (!refused) return ((refused = true), new Response("blocked", { status: 403 }));
        return problem(502, "server.error");
      },
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    server.signInAs("lucia@example.org");
    failing = true;
    backToThisTab();
    expect(await screen.findByRole("heading", { name: "The console can't tell what this account may do" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sign in with another account" }));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    expect(requests()).toContain("POST /api/auth/logout");
  });

  it("doesn't say that an admin has no role when a proxy refuses the admin API after the account changed", async () => {
    let blocked = false;
    const { server, user } = renderApp({
      signedInAs: "admin@rustpost.test",
      // Something in front of the server refuses, every time; the server itself calls the account an admin.
      intercept: (url) => (blocked && url.endsWith("/api/admin/me") ? new Response("blocked", { status: 403 }) : null),
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    server.signInAs("priya@rustpost.test");
    blocked = true;
    backToThisTab();
    expect(await screen.findByRole("heading", { name: "The console can't tell what this account may do" })).toBeInTheDocument();
    expect(screen.getByText("priya@rustpost.test")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "You don't have access to the admin console" })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Admin sections" })).not.toBeInTheDocument();
    blocked = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Account: Priya Natarajan" })).toBeInTheDocument();
  });

  it("doesn't say that an admin has no role when a proxy refuses the admin API as the page loads", async () => {
    let blocked = true;
    const { user } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url) => (blocked && url.endsWith("/api/admin/me") ? new Response("blocked", { status: 403 }) : null),
    });
    expect(await screen.findByRole("heading", { name: "The console can't tell what this account may do" })).toBeInTheDocument();
    expect(screen.getByText("admin@rustpost.test")).toBeInTheDocument();
    blocked = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
  });

  it("takes a 401 with any problem code as a reason to ask who is signed in", async () => {
    let once = true;
    const { server, user } = renderApp({
      signedInAs: "admin@rustpost.test",
      // A proxy's 401, with a code of its own instead of the server's `auth.required`.
      intercept: (url) =>
        once && url.includes("/api/admin/users") ? ((once = false), problem(401, "proxy.unauthorized")) : null,
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    server.signInAs(null);
    await user.click(sections().getByRole("link", { name: "Users" }));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    expect(screen.getByText("Your session has ended. Sign in again.")).toBeInTheDocument();
  });

  it("does not reopen the console after signing out here, even if the logout request failed", async () => {
    const { user, requests } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url) =>
        url.endsWith("/api/auth/logout") ? (Promise.reject(new TypeError("offline")) as unknown as Response) : null,
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Account: Alex Moreno" }));
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    const before = requests().length;
    backToThisTab();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requests()).toHaveLength(before);
    expect(screen.getByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
  });

  it("stays in the console when the role refuses one request but the session is unchanged", async () => {
    const { user, requests } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url) => (url.includes("/api/admin/users") ? problem(403, "admin.forbidden") : null),
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    const before = requests().filter((request) => request === "GET /api/admin/me").length;
    await user.click(sections().getByRole("link", { name: "Users" }));
    expect(await screen.findByText("Your admin role doesn't allow this.")).toBeInTheDocument();
    await waitFor(() => expect(requests().filter((request) => request === "GET /api/admin/me").length).toBeGreaterThan(before));
    expect(screen.getByRole("navigation", { name: "Admin sections" })).toBeInTheDocument();
    expect(screen.getByText("Your admin role doesn't allow this.")).toBeInTheDocument();
  });
});
