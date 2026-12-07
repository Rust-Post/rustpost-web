import { i18n } from "@lingui/core";
import { NetworkError, ProblemError } from "@rustpost/jmap-client";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIELD_MESSAGES, PROBLEM_MESSAGES, formErrors, problemMessage } from "../api/problems.ts";
import { problem, renderApp, signIn } from "../test/renderApp.tsx";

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
    let release: (response: Response) => void = () => {};
    let delay = false;
    const { server, user } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url) =>
        delay && url.endsWith("/api/auth/me")
          ? (new Promise<Response>((resolve) => (release = resolve)) as unknown as Response)
          : null,
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    server.signInAs(null);
    backToThisTab();
    expect(await screen.findByText("Your session has ended. Sign in again.")).toBeInTheDocument();
    delay = true;
    backToThisTab();
    delay = false;
    await signIn(user, "admin@rustpost.test", "admin");
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    release(problem(401, "auth.required"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(screen.queryByText("Your session has ended. Sign in again.")).not.toBeInTheDocument();
  });

  it("leaves the console when the account changes between the two questions of a check", async () => {
    let switchAfterMe = false;
    const { server } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url, init) => {
        if (!switchAfterMe || !url.endsWith("/api/auth/me")) return null;
        switchAfterMe = false;
        // Answers for the admin, then another tab signs in as ana.
        return server.handle(url, init).then((response) => {
          server.signInAs("ana@example.org");
          return response;
        }) as unknown as Response;
      },
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    switchAfterMe = true;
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
    const checksSoFar = () => requests().filter((request) => request === "GET /api/auth/me").length;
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
        if (hold && url.endsWith("/api/auth/me")) {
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

  it("ignores the answer of a sign-in whose admin check outlived a sign-out", async () => {
    let release: () => void = () => {};
    let hold = false;
    const { server, user } = renderApp({
      signedInAs: "admin@rustpost.test",
      intercept: (url, init) => {
        // Signing out fails, so the cookie stays valid.
        if (url.endsWith("/api/auth/logout")) return Promise.reject(new TypeError("offline")) as unknown as Response;
        if (!hold || !url.endsWith("/api/admin/me")) return null;
        hold = false;
        // Answered for the session of now, delivered later.
        const answer = server.handle(url, init);
        return new Promise<void>((resolve) => (release = resolve)).then(() => answer) as unknown as Response;
      },
    });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    server.signInAs(null);
    backToThisTab();
    expect(await screen.findByText("Your session has ended. Sign in again.")).toBeInTheDocument();
    hold = true;
    await signIn(user, "admin@rustpost.test", "admin");
    // The sign-in's admin check is held; a return to the tab opens the console meanwhile.
    await waitFor(() => expect(hold).toBe(false));
    backToThisTab();
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Account: Alex Moreno" }));
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Admin sections" })).not.toBeInTheDocument();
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
