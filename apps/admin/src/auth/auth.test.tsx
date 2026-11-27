import { i18n } from "@lingui/core";
import { NetworkError, ProblemError } from "@rustmail/jmap-client";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIELD_MESSAGES, PROBLEM_MESSAGES, formErrors, problemMessage } from "../api/problems.ts";
import { renderApp, signIn } from "../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

describe("sign-in and authorization", () => {
  it("shows the translated message for a wrong password", async () => {
    const { user } = renderApp();
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    await signIn(user, "admin@rustmail.test", "wrong");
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
    await signIn(user, "admin@rustmail.test", "admin");
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(await screen.findByText("192,707")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Admin sections" })).toBeInTheDocument();
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts.length).toBeGreaterThan(0);
    for (const [, init] of posts) {
      expect(new Headers(init?.headers).get("X-RustMail-Request")).toBe("1");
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
    const { user } = renderApp({ signedInAs: "admin@rustmail.test" });
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Account: Alex Moreno" }));
    expect(screen.getByRole("menuitem", { name: "Open webmail" })).toHaveAttribute("href", "/");
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
  });

  it("returns to the login page when the session expires", async () => {
    let expired = false;
    const { user } = renderApp({
      signedInAs: "admin@rustmail.test",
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
});
