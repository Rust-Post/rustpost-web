import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockAdminServer } from "../mock/server.ts";
import { DEFAULT_BLOCKED } from "../mock/attachments.ts";
import { navigate } from "../router.tsx";
import { problem, renderApp } from "../test/renderApp.tsx";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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

/** Save is never `disabled` (focus would fall to the page while it saves): it says so with aria-disabled. */
const saveOf = (section: ReturnType<typeof within>) => section.getByRole("button", { name: "Save blocked types" });
const usable = (enabled: boolean) => ["aria-disabled", String(!enabled)] as const;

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
    expect(section.getByText(/attachments that can't be checked, such as damaged or unusual archives, are refused too/)).toBeInTheDocument();
    const save = saveOf(section);
    expect(save).toHaveAttribute(...usable(false));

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
    await waitFor(() => expect(saveOf(section)).toHaveAttribute(...usable(false)));
    // Focus stayed on Save through the save, instead of falling to the page.
    expect(saveOf(section)).toHaveFocus();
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
    await user.click(section.getByRole("button", { name: "Copy the default list" }));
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
    // Shown once the read decided it, focused, and read out as a region rather than also as an alert.
    expect(alert.closest(".MuiAlert-root")).toHaveFocus();
    expect(alert.closest(".MuiAlert-root")).toHaveAttribute("role", "region");
    expect(box.getByText("Add .iso")).toBeInTheDocument();
    expect(box.getByText("Remove .vbs")).toBeInTheDocument();
    // The form shows what is saved now: their .hta and .vbs, not the edits.
    await waitFor(() => expect(chips(section.getByRole("list", { name: "Blocked types" }))).toContain(".hta"));
    const list = section.getByRole("list", { name: "Blocked types" });
    expect(chips(list)).toContain(".vbs");
    expect(chips(list)).not.toContain(".iso");
    expect(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" })).not.toBeChecked();
    expect(saveOf(section)).toHaveAttribute(...usable(false));

    await user.click(box.getByRole("button", { name: "Reapply my changes" }));
    expect(section.queryByText("Another administrator changed these settings")).not.toBeInTheDocument();
    // The keyboard goes on from Save, not from the page.
    expect(saveOf(section)).toHaveFocus();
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
    expect(saveOf(section)).toHaveAttribute(...usable(false));
    await user.click(box.getByRole("button", { name: "Discard them" }));
    expect(section.queryByText("Another administrator changed these settings")).not.toBeInTheDocument();
    expect(saveOf(section)).toHaveFocus();
    expect(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" })).not.toBeChecked();
    expect(saveOf(section)).toHaveAttribute(...usable(true));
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
    // Said under the field, in a polite live region that was there before; nothing above the button.
    expect(section.getByText(/"bat" isn't a valid type/)).toHaveAttribute("aria-live", "polite");
    expect(section.getAllByRole("alert").map((region: HTMLElement) => region.textContent)).toEqual(["", ""]);

    answer = problem(422, "request.invalid", { errors: [{ field: "extensions", code: "value.range" }] });
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    expect(await section.findByText("A list can have at most 500 types.")).toBeInTheDocument();

    answer = problem(403, "admin.forbidden");
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    // Inside a live region that was mounted empty.
    expect((await section.findByText("Your admin role doesn't allow this.")).closest("[role=alert]")).not.toBeNull();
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
    expect(saveOf(section)).toHaveAttribute(...usable(false));
    // What can't be a type, typed and saved: said under the field, nothing sent.
    await user.clear(section.getByLabelText("Add types"));
    await user.type(section.getByLabelText("Add types"), "a/b");
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    expect(section.getByText(/"a\/b" isn't a valid type/)).toHaveAttribute("aria-live", "polite");
    expect(section.getByLabelText("Add types")).toHaveFocus();
    expect(sent(fetchMock, "PUT", "/api/admin/domains/acme.example/attachments")).toHaveLength(1);
  });

  it("says saved, and drops the failure, when a lost save turns out to have gone through (review U1)", async () => {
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
    expect(await screen.findByText("Blocked attachment types of example.org saved.")).toBeInTheDocument();
    expect(saveOf(section)).toHaveAttribute(...usable(false));
    expect(section.queryByText(/may have been saved/)).not.toBeInTheDocument();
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

  it("says a failed save may have been saved, and shows a failed read after it with a retry", async () => {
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
    expect(
      await section.findByText("The server had a problem, so your changes may have been saved. The form will show what is stored as soon as the server answers."),
    ).toBeInTheDocument();
    // The read after it failed: said, with a retry, and the form stays.
    expect(await section.findByText("Couldn't check what is saved. The server had a problem. Try again later.")).toBeInTheDocument();
    expect(section.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    await waitFor(() => expect(saveOf(section)).toHaveAttribute(...usable(true)));
    expect(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" })).toBeChecked();
  });

  it("checks a 409 before calling it a conflict: a lost save that went through is just saved (review: the false alert)", async () => {
    let server: MockAdminServer | null = null;
    let step = 0;
    const rendered = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => {
        if (!url.endsWith("/attachments")) return null;
        const method = init.method ?? "GET";
        if (method === "PUT" && step === 0) {
          // Stored, but answered 500.
          step = 1;
          server!.attachments.handle("PUT", "example.org", JSON.parse(String(init.body)) as Record<string, unknown>);
          return problem(500, "server.error");
        }
        if (method === "GET" && step === 1) {
          step = 2;
          return problem(503, "server.error");
        }
        if (method === "GET" && step === 3) {
          // The read that decides the 409, late.
          return new Promise<Response>((resolve) => setTimeout(() => void server!.handle(url, init).then((answer) => resolve(answer!)), 300)) as unknown as Response;
        }
        if (method === "PUT") step = 3;
        return null;
      },
    });
    server = rendered.server;
    const { user } = rendered;
    const section = await card();
    const alerted: string[] = [];
    const observer = new MutationObserver(() => {
      if (document.body.textContent?.includes("Another administrator changed these settings")) alerted.push("conflict");
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    try {
      await user.click(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" }));
      await user.click(saveOf(section));
      await section.findByText("Couldn't check what is saved. The server had a problem. Try again later.");
      // Save again: the revision moved with the first save, so this gets a 409.
      await user.click(saveOf(section));
      expect(await section.findByText("Checking what is saved…")).toBeInTheDocument();
      // Meanwhile the edits stay in the form, which waits, and focus stays on Save.
      expect(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" })).toBeChecked();
      expect(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" })).toBeDisabled();
      expect(saveOf(section)).toHaveFocus();
      expect(await screen.findByText("Blocked attachment types of example.org saved.")).toBeInTheDocument();
      expect(section.queryByText("Checking what is saved…")).not.toBeInTheDocument();
      expect(saveOf(section)).toHaveFocus();
      expect(alerted).toEqual([]);
    } finally {
      observer.disconnect();
    }
  });

  it("has its own words for a read that hits its time limit", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => ((init.method ?? "GET") === "GET" && url.endsWith("/attachments") ? (new Promise<Response>(() => {}) as unknown as Response) : null),
    });
    const section = within((await screen.findByRole("heading", { name: "Blocked attachments", level: 2 })).closest<HTMLElement>("section")!);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(await section.findByText("The server didn't answer in time.")).toBeInTheDocument();
  });

  it("forgets a save on its way when the admin leaves the page", async () => {
    let answer: (response: Response) => void = () => {};
    let signal: AbortSignal | null = null;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => {
        if (init.method !== "PUT" || !url.endsWith("/attachments")) return null;
        signal = init.signal ?? null;
        return new Promise<Response>((resolve) => {
          answer = resolve;
        }) as unknown as Response;
      },
    });
    const section = await card();
    await user.click(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" }));
    await user.click(section.getByRole("button", { name: "Save blocked types" }));
    // The card unmounts: its save is cancelled, and a late answer is no "saved".
    act(() => navigate({ page: "domains" }));
    await screen.findByRole("heading", { name: "Domains", level: 1 });
    // The request is cancelled, not left to run.
    expect(signal!.aborted).toBe(true);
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

  it("says saved once, not again when the language changes", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/example.org" });
    const section = await card();
    await user.click(section.getByRole("checkbox", { name: "Block password-protected archives (ZIP, RAR, 7z)" }));
    await user.click(saveOf(section));
    expect(await screen.findByText("Blocked attachment types of example.org saved.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Language/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Español" }));
    await screen.findByRole("heading", { name: "Adjuntos bloqueados", level: 2 });
    expect(screen.queryByText("Se guardaron los tipos de adjuntos bloqueados de example.org.")).not.toBeInTheDocument();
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
