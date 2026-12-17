import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockAdminServer } from "../mock/server.ts";
import { DEFAULT_BLOCKED } from "../mock/attachments.ts";
import { navigate } from "../router.tsx";
import { problem, renderApp } from "../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

const ADMIN = "admin@rustpost.test";
const DOMAIN_ADMIN = "lucia@example.org";

/** The JSON bodies sent to `path` with `method`, in order. */
function sent(fetchMock: ReturnType<typeof renderApp>["fetchMock"], method: string, path: string): unknown[] {
  return fetchMock.mock.calls
    .filter(([input, init]) => (init?.method ?? "GET") === method && new URL(String(input), "http://x").pathname === path)
    .map(([, init]) => (init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined));
}

/** The "Blocked attachments" card, once its form is there. */
async function card(): Promise<ReturnType<typeof within>> {
  const section = (await screen.findByRole("heading", { name: "Blocked attachments", level: 2 })).closest<HTMLElement>("section")!;
  await within(section).findByRole("form", undefined, { timeout: 5000 });
  return within(section);
}

/** The extensions shown in a list of chips. */
function chips(list: HTMLElement): string[] {
  return within(list)
    .getAllByRole("listitem")
    .map((item) => item.textContent ?? "");
}

describe("blocked attachments", () => {
  it("shows the defaults, edits a custom list and saves it against the revision read", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/example.org" });
    const section = await card();
    expect(section.getByText(/both mail received by example.org and mail sent from it/)).toBeInTheDocument();
    expect(section.getByText(/Files inside ZIP archives are checked too/)).toBeInTheDocument();
    expect(section.getByRole("switch", { name: "Block dangerous attachment types" })).toBeChecked();
    expect(section.getByRole("radio", { name: "The default list" })).toBeChecked();
    expect(section.getByText(/The list follows RustPost updates/)).toBeInTheDocument();
    expect(chips(section.getByRole("list", { name: "The default list" }))).toHaveLength(DEFAULT_BLOCKED.length);
    expect(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" })).not.toBeChecked();
    expect(section.getByText(/Their contents can't be checked/)).toBeInTheDocument();
    const save = section.getByRole("button", { name: "Save blocked types" });
    expect(save).toBeDisabled();

    // A custom list starts as the defaults.
    await user.click(section.getByRole("radio", { name: "A custom list" }));
    const list = section.getByRole("list", { name: "Blocked types" });
    expect(chips(list)).toHaveLength(DEFAULT_BLOCKED.length);
    await user.click(section.getByRole("button", { name: "Remove .bat" }));
    expect(chips(list)).not.toContain(".bat");

    // What can't be a type is said under the field, and nothing is added.
    const field = section.getByLabelText("Add types");
    await user.type(field, "ok, bad!{Enter}");
    expect(section.getByText('"bad!" isn\'t a valid type. Use 1 to 32 letters, digits, - or _.')).toBeInTheDocument();
    expect(chips(list)).not.toContain(".ok");
    // Upper case, dots, commas and spaces are fine; duplicates are dropped.
    await user.clear(field);
    await user.type(field, ".EXE, .Torrent  pkg{Enter}");
    expect(field).toHaveValue("");
    expect(chips(list)).toEqual(expect.arrayContaining([".exe", ".torrent", ".pkg"]));
    expect(chips(list).filter((chip) => chip === ".exe")).toHaveLength(1);

    await user.click(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" }));
    await user.click(save);
    expect(await screen.findByText("Blocked attachment types of example.org saved.")).toBeInTheDocument();
    const expected = [...DEFAULT_BLOCKED.filter((extension) => extension !== "bat"), "pkg", "torrent"].sort();
    expect(sent(fetchMock, "PUT", "/api/admin/domains/example.org/attachments")).toEqual([
      { enabled: true, useDefaults: false, extensions: expected, blockEncrypted: true, expectedRevision: 0 },
    ]);
    await waitFor(() => expect(section.getByRole("button", { name: "Save blocked types" })).toBeDisabled());
    expect(section.getByText(/Last changed/)).toBeInTheDocument();
  });

  it("adds what is typed in the field when the form is saved", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    expect(section.getByRole("radio", { name: "A custom list" })).toBeChecked();
    await user.type(section.getByLabelText("Add types"), "iso");
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    expect(await screen.findByText("Blocked attachment types of acme.example saved.")).toBeInTheDocument();
    const [body] = sent(fetchMock, "PUT", "/api/admin/domains/acme.example/attachments") as { extensions: string[] }[];
    expect(body!.extensions).toContain("iso");
  });

  it("copies the defaults into the custom list, and goes back to the defaults", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    const list = section.getByRole("list", { name: "Blocked types" });
    expect(chips(list)).toHaveLength(9);
    await user.click(section.getByRole("button", { name: "Reset to defaults" }));
    expect(chips(list)).toHaveLength(DEFAULT_BLOCKED.length);
    expect(section.getByRole("radio", { name: "A custom list" })).toBeChecked();

    await user.click(section.getByRole("radio", { name: "The default list" }));
    await user.click(section.getByRole("switch", { name: "Block dangerous attachment types" }));
    expect(section.getByText(/With blocking off/)).toBeInTheDocument();
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    await screen.findByText("Blocked attachment types of acme.example saved.");
    expect(sent(fetchMock, "PUT", "/api/admin/domains/acme.example/attachments")).toEqual([
      { enabled: false, useDefaults: true, extensions: [], blockEncrypted: true, expectedRevision: 2 },
    ]);
  });

  it("on a conflict shows what is saved now and lets the admin reapply their changes", async () => {
    const { user, server, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    await user.click(section.getByRole("button", { name: "Remove .vbs" }));
    await user.type(section.getByLabelText("Add types"), "iso{Enter}");
    // Meanwhile another administrator adds .hta and allows password-protected archives.
    server.attachments.changeAs("acme.example", { extensions: [...server.attachments.policy("acme.example").extensions, "hta"], blockEncrypted: false });
    await user.click(section.getByRole("button", { name: "Save blocked types" }));

    const alert = await section.findByText("Another administrator changed these settings");
    const box = within(alert.closest(".MuiAlert-root") as HTMLElement);
    // The form goes away while the saved policy is read: focus lands on the alert, not the page.
    expect(alert.closest(".MuiAlert-root")).toHaveFocus();
    expect(box.getByText("Add .iso")).toBeInTheDocument();
    expect(box.getByText("Remove .vbs")).toBeInTheDocument();
    // The form shows what is saved now: their .hta and .vbs, not the edits.
    await waitFor(() => expect(chips(section.getByRole("list", { name: "Blocked types" }))).toContain(".hta"));
    const list = section.getByRole("list", { name: "Blocked types" });
    expect(chips(list)).toContain(".vbs");
    expect(chips(list)).not.toContain(".iso");
    expect(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" })).not.toBeChecked();
    expect(section.getByRole("button", { name: "Save blocked types" })).toBeDisabled();

    await user.click(box.getByRole("button", { name: "Reapply my changes" }));
    expect(section.queryByText("Another administrator changed these settings")).not.toBeInTheDocument();
    expect(chips(section.getByRole("list", { name: "Blocked types" }))).toEqual(expect.arrayContaining([".hta", ".iso"]));
    expect(chips(section.getByRole("list", { name: "Blocked types" }))).not.toContain(".vbs");
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    await screen.findByText("Blocked attachment types of acme.example saved.");
    const bodies = sent(fetchMock, "PUT", "/api/admin/domains/acme.example/attachments") as { expectedRevision: number; extensions: string[]; blockEncrypted: boolean }[];
    expect(bodies.map((body) => body.expectedRevision)).toEqual([2, 3]);
    expect(bodies[1]!.extensions).toEqual(expect.arrayContaining(["hta", "iso"]));
    expect(bodies[1]!.blockEncrypted).toBe(false);
  });

  it("drops the edits of a conflict only when asked", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/domains/example.org" });
    const section = await card();
    await user.click(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" }));
    server.attachments.changeAs("example.org", { enabled: false });
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    const alert = await section.findByText("Another administrator changed these settings");
    const box = within(alert.closest(".MuiAlert-root") as HTMLElement);
    expect(box.getByText("Block password-protected archives")).toBeInTheDocument();
    await waitFor(() => expect(section.getByRole("switch", { name: "Block dangerous attachment types" })).not.toBeChecked());
    // New edits wait too, until the earlier ones are reapplied or discarded.
    await user.click(section.getByRole("switch", { name: "Block dangerous attachment types" }));
    expect(section.getByRole("button", { name: "Save blocked types" })).toBeDisabled();
    await user.click(box.getByRole("button", { name: "Discard them" }));
    expect(section.queryByText("Another administrator changed these settings")).not.toBeInTheDocument();
    expect(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" })).not.toBeChecked();
    expect(section.getByRole("button", { name: "Save blocked types" })).toBeEnabled();
  });

  it("puts the server's refusal of an extension under the field, and other errors above the button", async () => {
    let answer = problem(422, "request.invalid", { errors: [{ field: "extensions[0]", code: "extension.invalid" }] });
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/acme.example",
      intercept: (url, init) => (init.method === "PUT" && url.endsWith("/attachments") ? answer : null),
    });
    const section = await card();
    await user.click(section.getByRole("button", { name: "Remove .vbs" }));
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    expect(await section.findByText('"bat" isn\'t a valid type. Use 1 to 32 letters, digits, - or _.')).toBeInTheDocument();
    // Announced under the field, not above the button.
    expect(section.getAllByRole("alert")).toHaveLength(1);
    expect(section.getByRole("alert")).toHaveTextContent('"bat" isn\'t a valid type.');

    answer = problem(422, "request.invalid", { errors: [{ field: "extensions", code: "value.range" }] });
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    expect(await section.findByText("A list can have at most 500 types.")).toBeInTheDocument();

    answer = problem(403, "admin.forbidden");
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    expect(await section.findByRole("alert")).toHaveTextContent("Your admin role doesn't allow this.");
    // Nothing the admin did is lost, and nothing claims it was saved.
    expect(chips(section.getByRole("list", { name: "Blocked types" }))).not.toContain(".vbs");
    expect(screen.queryByText("Blocked attachment types of acme.example saved.")).not.toBeInTheDocument();
  });

  it("keeps focus in the list when a type is removed, and saves nothing for a type already listed", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    await user.click(section.getByRole("button", { name: "Remove .cmd" }));
    expect(section.getByRole("button", { name: "Remove .exe" })).toHaveFocus();
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    await screen.findByText("Blocked attachment types of acme.example saved.");

    await user.type(section.getByLabelText("Add types"), ".EXE");
    expect(section.getByRole("button", { name: "Save blocked types" })).toBeDisabled();
    // What can't be a type, typed and saved: said under the field, nothing sent.
    await user.clear(section.getByLabelText("Add types"));
    await user.type(section.getByLabelText("Add types"), "a/b");
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    expect(section.getByRole("alert")).toHaveTextContent('"a/b" isn\'t a valid type.');
    expect(section.getByLabelText("Add types")).toHaveFocus();
    expect(sent(fetchMock, "PUT", "/api/admin/domains/acme.example/attachments")).toHaveLength(1);
  });

  it("drops the failure of a lost save that went through once the policy is read again (review U1)", async () => {
    let server: MockAdminServer | null = null;
    const rendered = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => {
        if (init.method !== "PUT" || !url.endsWith("/attachments")) return null;
        // Stored, but the answer is lost in a server error.
        server!.attachments.handle("PUT", "example.org", JSON.parse(String(init.body)) as Record<string, unknown>);
        return problem(500, "server.error");
      },
    });
    server = rendered.server;
    const section = await card();
    await rendered.user.click(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" }));
    await rendered.user.click(section.getByRole("button", { name: "Save blocked types" }));
    await waitFor(() => expect(section.getByRole("button", { name: "Save blocked types" })).toBeDisabled());
    await waitFor(() => expect(section.queryByRole("alert")).not.toBeInTheDocument());
    expect(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" })).toBeChecked();
  });

  it("signs out when the read after a failed save finds the session gone (review U6)", async () => {
    let saved = false;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => {
        if (!url.endsWith("/attachments")) return saved ? problem(401, "auth.required") : null;
        if (init.method === "PUT") {
          saved = true;
          return problem(500, "server.error");
        }
        return saved ? problem(401, "auth.required") : null;
      },
    });
    const section = await card();
    await user.click(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" }));
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
  });

  it("signs out when a save finds the session gone", async () => {
    let gone = false;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      // The session ends: the save and every request after it get 401.
      intercept: (url, init) => {
        if (init.method === "PUT" && url.endsWith("/attachments")) gone = true;
        return gone ? problem(401, "auth.required") : null;
      },
    });
    const section = await card();
    await user.click(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" }));
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
  });

  it("keeps the form when the read after a failed save fails too", async () => {
    let failed = false;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => {
        if (!url.endsWith("/attachments")) return null;
        if (init.method === "PUT") {
          failed = true;
          return problem(500, "server.error");
        }
        return failed ? problem(503, "server.error") : null;
      },
    });
    const section = await card();
    await user.click(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" }));
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    expect(await section.findByText("The server had a problem. Try again later.")).toBeInTheDocument();
    await waitFor(() => expect(section.getByRole("button", { name: "Save blocked types" })).toBeEnabled());
    expect(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" })).toBeChecked();
    expect(section.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("forgets a save on its way when the admin leaves the page", async () => {
    let answer: (response: Response) => void = () => {};
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) =>
        init.method === "PUT" && url.endsWith("/attachments")
          ? (new Promise<Response>((resolve) => {
              answer = resolve;
            }) as unknown as Response)
          : null,
    });
    const section = await card();
    await user.click(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" }));
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    // The card unmounts: its save is cancelled, and a late answer is no "saved".
    act(() => navigate({ page: "domains" }));
    await screen.findByRole("heading", { name: "Domains", level: 1 });
    answer(new Response(JSON.stringify({ domain: "example.org" }), { status: 200, headers: { "Content-Type": "application/json" } }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText("Blocked attachment types of example.org saved.")).not.toBeInTheDocument();
  });

  it("does not carry typed text to another domain", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    await user.type(section.getByLabelText("Add types"), "iso");
    act(() => navigate({ page: "domain", name: "example.org" }));
    await screen.findByRole("heading", { name: "example.org", level: 1 });
    const next = await card();
    await waitFor(() => expect(next.getByRole("radio", { name: "The default list" })).toBeChecked());
    await user.click(next.getByRole("radio", { name: "A custom list" }));
    expect(next.getByLabelText("Add types")).toHaveValue("");
  });

  it("lets a domain admin change their own domain", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: DOMAIN_ADMIN, path: "/domains/example.org" });
    const section = await card();
    await user.click(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" }));
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    expect(await screen.findByText("Blocked attachment types of example.org saved.")).toBeInTheDocument();
    expect(sent(fetchMock, "PUT", "/api/admin/domains/example.org/attachments")).toHaveLength(1);
  });

  it("shows a load failure with a retry", async () => {
    let fail = true;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => ((init.method ?? "GET") === "GET" && url.endsWith("/attachments") && fail ? problem(500, "server.error") : null),
    });
    const section = (await screen.findByRole("heading", { name: "Blocked attachments", level: 2 })).closest<HTMLElement>("section")!;
    const retry = await within(section).findByRole("button", { name: "Try again" });
    fail = false;
    await user.click(retry);
    expect(await within(section).findByRole("switch", { name: "Block dangerous attachment types" })).toBeChecked();
  });
});

describe("blocked attachments: the mock contract", () => {
  async function call(server: MockAdminServer, method: string, path: string, body?: unknown) {
    const answer = (await server.handle(path, {
      method,
      headers: { "X-RustPost-Request": "1", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }))!;
    return { status: answer.status, body: (await answer.json().catch(() => null)) as Record<string, unknown> | null };
  }

  it("normalises, validates, compares revisions and scopes roles", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    const path = "/api/admin/domains/example.org/attachments";
    const first = await call(server, "GET", path);
    expect(first.body).toMatchObject({ domain: "example.org", enabled: true, useDefaults: true, blockEncrypted: false, revision: 0, updatedAt: null });
    const bad = await call(server, "PUT", path, { enabled: true, useDefaults: false, extensions: ["exe", "a.b"], blockEncrypted: false, expectedRevision: 0 });
    expect(bad).toMatchObject({ status: 422, body: { code: "request.invalid", errors: [{ field: "extensions[1]", code: "extension.invalid" }] } });
    const many = Array.from({ length: 501 }, (_, index) => `x${index}`);
    expect((await call(server, "PUT", path, { enabled: true, useDefaults: false, extensions: many, blockEncrypted: false, expectedRevision: 0 })).body?.errors).toEqual([
      { field: "extensions", code: "value.range" },
    ]);
    const saved = await call(server, "PUT", path, { enabled: true, useDefaults: false, extensions: [" .EXE", "js", "exe"], blockEncrypted: true, expectedRevision: 0 });
    expect(saved.body).toMatchObject({ useDefaults: false, extensions: ["exe", "js"], blockEncrypted: true, revision: 1 });
    const stale = await call(server, "PUT", path, { enabled: false, useDefaults: true, extensions: [], blockEncrypted: false, expectedRevision: 0 });
    expect(stale).toMatchObject({ status: 409, body: { code: "attachments.changed" } });

    server.signInAs(DOMAIN_ADMIN);
    expect((await call(server, "GET", path)).status).toBe(200);
    expect((await call(server, "PUT", "/api/admin/domains/acme.example/attachments", { enabled: true, useDefaults: true, extensions: [], blockEncrypted: false, expectedRevision: 2 })).status).toBe(403);
    expect((await call(server, "GET", "/api/admin/domains/nowhere.example/attachments")).status).toBe(404);
  });
});
