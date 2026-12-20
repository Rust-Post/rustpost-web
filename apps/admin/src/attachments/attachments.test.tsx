import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockAdminServer } from "../mock/server.ts";
import { DEFAULT_BLOCKED } from "../mock/attachments.ts";
import { navigate } from "../router.tsx";
import { problem, renderApp, type RenderOptions } from "../test/renderApp.tsx";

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

/** The page's main region: queries look inside it, not over the whole screen (CI runners are slow). */
async function main(): Promise<ReturnType<typeof within>> {
  return within(await waitFor(() => document.querySelector<HTMLElement>("main") ?? Promise.reject(new Error("no main region"))));
}

/** The "Blocked attachments" section, without waiting for its form. */
async function sectionOf(name = "Blocked attachments"): Promise<HTMLElement> {
  const heading = (await (await main()).findByRole("heading", { name, level: 2 })) as HTMLElement;
  return heading.closest("section") as HTMLElement;
}

/** The "Blocked attachments" card, once its form is there. */
async function card(): Promise<ReturnType<typeof within>> {
  const section = await sectionOf();
  // By its label, not by role: role queries over a page of chips are slow on CI.
  await within(section).findByLabelText(/^Blocked attachments of /, undefined, { timeout: 5000 });
  return within(section);
}

/** Save is never `disabled` (focus would fall to the page while it saves): it says so with aria-disabled. */
const saveOf = (section: ReturnType<typeof within>) => (section.getByLabelText(/^Blocked attachments of /) as HTMLElement).querySelector("button[type=submit]") as HTMLButtonElement;
/** The remove button of one type, looked for inside its own list item. */
const removeOf = (section: ReturnType<typeof within>, extension: string) => {
  const item = [...section.getByLabelText("Blocked types").children].find((child) => child.textContent === `.${extension}`) as HTMLElement;
  return within(item).getByRole("button", { name: `Remove .${extension}` });
};
const usable = (enabled: boolean) => ["aria-disabled", String(!enabled)] as const;

/** The extensions shown in a list of chips. */
function chips(list: HTMLElement): string[] {
  // The list's own items, read directly: a role query over 63 chips is slow on CI.
  return [...list.children].filter((item) => item.tagName === "LI").map((item) => item.textContent ?? "");
}

describe("blocked attachments", () => {
  it("shows the defaults, and a custom list that starts as them", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/example.org" });
    const section = await card();
    expect(section.getByText(/both mail received by example.org and mail sent from it/)).toBeInTheDocument();
    expect(section.getByText(/Files inside ZIP archives are checked too/)).toBeInTheDocument();
    expect(section.getByLabelText("Block dangerous attachment types")).toBeChecked();
    expect(section.getByLabelText("Block dangerous attachment types")).toHaveAttribute("role", "switch");
    expect(section.getByLabelText("The default list", { selector: "input" })).toBeChecked();
    expect(section.getByText(/The list follows RustPost updates/)).toBeInTheDocument();
    expect(chips(section.getByLabelText("The default list", { selector: "ul" }))).toHaveLength(DEFAULT_BLOCKED.length);
    expect(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)")).not.toBeChecked();
    expect(section.getByText(/Their contents can't be checked/)).toBeInTheDocument();
    expect(section.getByText(/attachments that can't be checked, such as damaged or unusual archives, are refused too/)).toBeInTheDocument();
    const save = saveOf(section);
    expect(save).toHaveAccessibleName("Save blocked types");
    expect(save).toHaveAttribute(...usable(false));

    // A custom list starts as the defaults.
    await user.click(section.getByLabelText("A custom list"));
    expect(chips(section.getByLabelText("Blocked types"))).toHaveLength(DEFAULT_BLOCKED.length);
    expect(sent(fetchMock, "PUT", "/api/admin/domains/example.org/attachments")).toEqual([]);
  });

  // A short list: the defaults as chips with buttons are slow to render on CI.
  it("edits a custom list and saves it against the revision read", async () => {
    const { user, server, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/example.org" });
    const revision = server.attachments.changeAs("example.org", { extensions: ["bat", "js"] }).revision;
    const section = await card();
    const save = saveOf(section);
    const list = section.getByLabelText("Blocked types");
    await user.click(removeOf(section, "bat"));
    expect(chips(list)).toEqual([".js"]);

    // What can't be a type is said under the field, and nothing is added.
    const field = section.getByLabelText("Add types");
    // Pasted, as admins do with a list (and one render instead of one per key: CI is slow).
    await user.click(field);
    await user.paste("ok, bad!");
    await user.keyboard("{Enter}");
    expect(section.getByText('"bad!" isn\'t a valid type. Use 1 to 32 letters, digits, - or _.')).toBeInTheDocument();
    expect(chips(list)).not.toContain(".ok");
    // Upper case, dots, commas and spaces are fine; duplicates are dropped.
    await user.clear(field);
    await user.paste(".EXE, .Torrent  pkg");
    await user.keyboard("{Enter}");
    expect(field).toHaveValue("");
    expect(chips(list)).toEqual(expect.arrayContaining([".exe", ".torrent", ".pkg"]));
    expect(chips(list).filter((chip) => chip === ".exe")).toHaveLength(1);

    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await user.click(save);
    expect(await screen.findByText("Blocked attachment types of example.org saved.")).toBeInTheDocument();
    expect(sent(fetchMock, "PUT", "/api/admin/domains/example.org/attachments")).toEqual([
      {
        enabled: true,
        useDefaults: false,
        extensions: ["exe", "js", "pkg", "torrent"],
        blockEncrypted: true,
        expectedRevision: revision,
        saveId: expect.stringMatching(/^[0-9a-f]{32}$/),
      },
    ]);
    await waitFor(() => expect(saveOf(section)).toHaveAttribute(...usable(false)));
    // Focus stayed on Save through the save, instead of falling to the page.
    expect(saveOf(section)).toHaveFocus();
    expect(section.getByText(/Last changed/)).toBeInTheDocument();
  });

  it("adds what is typed in the field when the form is saved", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    expect(section.getByLabelText("A custom list")).toBeChecked();
    await user.type(section.getByLabelText("Add types"), "iso");
    await user.click(saveOf(section));
    expect(await screen.findByText("Blocked attachment types of acme.example saved.")).toBeInTheDocument();
    const [body] = sent(fetchMock, "PUT", "/api/admin/domains/acme.example/attachments") as { extensions: string[] }[];
    expect(body!.extensions).toContain("iso");
  });

  it("adds the default types to the custom list, keeping the admin's own, and goes back to the defaults", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    const list = section.getByLabelText("Blocked types");
    expect(chips(list)).toHaveLength(9);
    await user.type(section.getByLabelText("Add types"), "pkg{Enter}");
    await user.click(section.getByText("Add the default types").closest("button")!);
    // The defaults joined the list; pkg, added by the admin, is still there.
    expect(chips(list)).toEqual([...new Set([...DEFAULT_BLOCKED, "pkg"])].sort().map((extension) => `.${extension}`));
    expect(section.getByLabelText("A custom list")).toBeChecked();

    await user.click(section.getByLabelText("The default list", { selector: "input" }));
    await user.click(section.getByLabelText("Block dangerous attachment types"));
    expect(section.getByText(/With blocking off, this policy no longer refuses mail with programs/)).toBeInTheDocument();
    await user.click(saveOf(section));
    await screen.findByText("Blocked attachment types of acme.example saved.");
    expect(sent(fetchMock, "PUT", "/api/admin/domains/acme.example/attachments")).toEqual([
      { enabled: false, useDefaults: true, extensions: [], blockEncrypted: true, expectedRevision: 2, saveId: expect.stringMatching(/^[0-9a-f]{32}$/) },
    ]);
  });

  it("on a conflict shows what is saved now and lets the admin reapply their changes", async () => {
    const { user, server, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    await user.click(removeOf(section, "vbs"));
    await user.type(section.getByLabelText("Add types"), "iso{Enter}");
    // Meanwhile another administrator adds .hta and allows password-protected archives.
    server.attachments.changeAs("acme.example", { extensions: [...server.attachments.policy("acme.example").extensions, "hta"], blockEncrypted: false });
    await user.click(saveOf(section));

    const alert = await section.findByText("Another administrator changed these settings");
    const box = within(alert.closest(".MuiAlert-root") as HTMLElement);
    // Shown once the read decided it, focused, and read out as a region rather than also as an alert,
    // described by what it says and its list of changes (review L1).
    const region = alert.closest(".MuiAlert-root") as HTMLElement;
    expect(region).toHaveFocus();
    expect(region).toHaveAttribute("role", "region");
    expect(region).toHaveAccessibleDescription(
      "They saved their changes while you were editing. The form now shows what is stored, which doesn't have these changes of yours. Reapply or discard them before saving again: Add .iso Remove .vbs",
    );
    expect(box.getByText("Add .iso")).toBeInTheDocument();
    expect(box.getByText("Remove .vbs")).toBeInTheDocument();
    // Focused, it says itself: nothing more in the alert region.
    expect(section.queryByText("Not saved: another administrator changed these settings.")).toBeNull();
    // The form shows what is saved now: their .hta and .vbs, not the edits.
    await waitFor(() => expect(chips(section.getByLabelText("Blocked types"))).toContain(".hta"));
    const list = section.getByLabelText("Blocked types");
    expect(chips(list)).toContain(".vbs");
    expect(chips(list)).not.toContain(".iso");
    expect(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)")).not.toBeChecked();
    expect(saveOf(section)).toHaveAttribute(...usable(false));

    await user.click(box.getByRole("button", { name: "Reapply my changes" }));
    expect(section.queryByText("Another administrator changed these settings")).not.toBeInTheDocument();
    // The keyboard goes on from Save, not from the page.
    expect(saveOf(section)).toHaveFocus();
    expect(chips(section.getByLabelText("Blocked types"))).toEqual(expect.arrayContaining([".hta", ".iso"]));
    expect(chips(section.getByLabelText("Blocked types"))).not.toContain(".vbs");
    await user.click(saveOf(section));
    await screen.findByText("Blocked attachment types of acme.example saved.");
    const bodies = sent(fetchMock, "PUT", "/api/admin/domains/acme.example/attachments") as { expectedRevision: number; extensions: string[]; blockEncrypted: boolean }[];
    expect(bodies.map((body) => body.expectedRevision)).toEqual([2, 3]);
    expect(bodies[1]!.extensions).toEqual(expect.arrayContaining(["hta", "iso"]));
    expect(bodies[1]!.blockEncrypted).toBe(false);
  });

  it("drops the edits of a conflict only when asked", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/domains/example.org" });
    const section = await card();
    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    server.attachments.changeAs("example.org", { enabled: false });
    await user.click(saveOf(section));
    const alert = await section.findByText("Another administrator changed these settings");
    const box = within(alert.closest(".MuiAlert-root") as HTMLElement);
    expect(box.getByText("Block password-protected archives")).toBeInTheDocument();
    await waitFor(() => expect(section.getByLabelText("Block dangerous attachment types")).not.toBeChecked());
    // The form takes no edits until the earlier ones are reapplied or discarded: it shows what is stored.
    await user.click(section.getByLabelText("Block dangerous attachment types"));
    expect(section.getByLabelText("Block dangerous attachment types")).not.toBeChecked();
    expect(saveOf(section)).toHaveAttribute(...usable(false));
    await user.click(box.getByRole("button", { name: "Discard them" }));
    expect(section.queryByText("Another administrator changed these settings")).not.toBeInTheDocument();
    expect(saveOf(section)).toHaveFocus();
    expect(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)")).not.toBeChecked();
    expect(saveOf(section)).toHaveAttribute(...usable(false));
    await user.click(section.getByLabelText("Block dangerous attachment types"));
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
    await user.click(removeOf(section, "vbs"));
    await user.click(saveOf(section));
    expect(await section.findByText('"bat" isn\'t a valid type. Use 1 to 32 letters, digits, - or _.')).toBeInTheDocument();
    // Said under the field, in a polite live region that was there before; nothing above the button.
    expect(section.getByText(/"bat" isn't a valid type/).closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
    expect(section.getAllByRole("alert").map((region: HTMLElement) => region.textContent)).toEqual(["", ""]);

    answer = problem(422, "request.invalid", { errors: [{ field: "extensions", code: "value.range" }] });
    await user.click(saveOf(section));
    expect(await section.findByText("A list can have at most 500 types.")).toBeInTheDocument();

    answer = problem(403, "admin.forbidden");
    await user.click(saveOf(section));
    // Inside a live region that was mounted empty.
    expect((await section.findByText("Your admin role doesn't allow this.")).closest("[role=alert]")).not.toBeNull();
    // Nothing the admin did is lost, and nothing claims it was saved.
    expect(chips(section.getByLabelText("Blocked types"))).not.toContain(".vbs");
    expect(screen.queryByText("Blocked attachment types of acme.example saved.")).not.toBeInTheDocument();
  });

  it("keeps focus in the list when a type is removed, and saves nothing for a type already listed", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    await user.click(removeOf(section, "cmd"));
    expect(removeOf(section, "exe")).toHaveFocus();
    await user.click(saveOf(section));
    await screen.findByText("Blocked attachment types of acme.example saved.");

    await user.type(section.getByLabelText("Add types"), ".EXE");
    expect(saveOf(section)).toHaveAttribute(...usable(false));
    // What can't be a type, typed and saved: said under the field, nothing sent.
    await user.clear(section.getByLabelText("Add types"));
    await user.type(section.getByLabelText("Add types"), "a/b");
    await user.click(saveOf(section));
    expect(section.getByText(/"a\/b" isn't a valid type/).closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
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
    await rendered.user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await rendered.user.click(saveOf(section));
    expect(await screen.findByText("Blocked attachment types of example.org saved.")).toBeInTheDocument();
    expect(saveOf(section)).toHaveAttribute(...usable(false));
    expect(section.queryByText(/may have been saved/)).not.toBeInTheDocument();
    expect(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)")).toBeChecked();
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
    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await user.click(saveOf(section));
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
    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await user.click(saveOf(section));
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
  });

  it("says a failed save may have been saved and, once the read fails too, offers Check again (review B)", async () => {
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
    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await user.click(saveOf(section));
    // No read on its way any more: "may have been saved, couldn't confirm", with Check again; the form stays.
    expect(await section.findByText("Your changes may have been saved, but we couldn't confirm it.")).toBeInTheDocument();
    expect(section.getByText("Check again").closest("button")).toBeEnabled();
    expect(section.queryByText(/press Try again|checking what is stored/)).not.toBeInTheDocument();
    await waitFor(() => expect(saveOf(section)).toHaveAttribute(...usable(true)));
    expect(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)")).toBeChecked();
  });

  it("checks a 409 before calling it a conflict: a lost save that went through is just saved (review: the false alert)", async () => {
    let server: MockAdminServer | null = null;
    let step = 0;
    let answerRead: (() => void) | null = null;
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
          // The read that decides the 409, released by the test once it has looked (CodeRabbit 4985911366).
          return new Promise<Response>((resolve) => {
            answerRead = () => void server!.handle(url, init).then((answer) => resolve(answer!));
          }) as unknown as Response;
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
      await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
      await user.click(saveOf(section));
      await section.findByText("Your changes may have been saved, but we couldn't confirm it.");
      // Save again: the revision moved with the first save, so this gets a 409.
      await user.click(saveOf(section));
      expect(await section.findByText("Checking what is saved…")).toBeInTheDocument();
      // Meanwhile the edits stay in the form, which waits, and focus stays on Save.
      expect(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)")).toBeChecked();
      expect(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)")).toHaveAttribute("aria-disabled", "true");
      expect(saveOf(section)).toHaveFocus();
      act(() => answerRead!());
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
    const section = within(await sectionOf());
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
    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await user.click(saveOf(section));
    // The card unmounts: its save is cancelled, and a late answer is no "saved".
    act(() => navigate({ page: "domains" }));
    await (await main()).findByRole("heading", { name: "Domains", level: 1 });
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
    await (await main()).findByRole("heading", { name: "example.org", level: 1 });
    const next = await card();
    await waitFor(() => expect(next.getByLabelText("The default list", { selector: "input" })).toBeChecked());
    await user.click(next.getByLabelText("A custom list"));
    expect(next.getByLabelText("Add types")).toHaveValue("");
  });

  it("says saved once, not again when the language changes", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/example.org" });
    const section = await card();
    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await user.click(saveOf(section));
    expect(await screen.findByText("Blocked attachment types of example.org saved.")).toBeInTheDocument();
    await user.click(screen.getByLabelText(/Language/));
    // Inside its menu, not over the whole screen.
    const menu = await waitFor(() => document.querySelector<HTMLElement>("[role=menu]") ?? Promise.reject(new Error("no menu")));
    await user.click(within(menu).getByRole("menuitem", { name: "Español" }));
    await sectionOf("Adjuntos bloqueados");
    expect(screen.queryByText("Se guardaron los tipos de adjuntos bloqueados de example.org.")).not.toBeInTheDocument();
  });

  it("while a save waits, says so and lets nothing else start", async () => {
    let step = 0;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => {
        if (!url.endsWith("/attachments")) return null;
        const method = init.method ?? "GET";
        if (method === "PUT" && step === 0) {
          step = 1;
          return problem(500, "server.error");
        }
        if (method === "GET" && step === 1) {
          step = 2;
          return problem(503, "server.error");
        }
        // The second save never answers.
        if (method === "PUT") return new Promise<Response>(() => {}) as unknown as Response;
        return null;
      },
    });
    const section = await card();
    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await user.click(saveOf(section));
    await section.findByText("Your changes may have been saved, but we couldn't confirm it.");
    // Past the moment the failed read would be announced, so its alert would show if it were allowed to.
    await new Promise((resolve) => setTimeout(resolve, 150));
    await user.click(saveOf(section));
    expect(await section.findByText("Saving…")).toBeInTheDocument();
    expect(saveOf(section)).toHaveAttribute(...usable(false));
    expect(saveOf(section)).toHaveFocus();
    // Unusable, not disabled: focus would fall to the page.
    expect(section.getByLabelText("Block dangerous attachment types")).toHaveAttribute("aria-disabled", "true");
    expect(section.getByLabelText("Block dangerous attachment types")).not.toBeDisabled();
    // aria-disabled, not disabled: it keeps focus, like Save.
    // Nothing else to start meanwhile: no retry is offered while the save waits.
    expect(section.queryByText("Try again")).not.toBeInTheDocument();
    expect(section.queryByText("Check again")).not.toBeInTheDocument();
  });

  it("keeps text typed before a conflict opened when the unusable Save is clicked (review 9)", async () => {
    let answerRead: (() => void) | null = null;
    let server: MockAdminServer | null = null;
    let puts = 0;
    const rendered = renderApp({
      signedInAs: ADMIN,
      path: "/domains/acme.example",
      intercept: (url, init) => {
        if (!url.endsWith("/attachments")) return null;
        if (init.method === "PUT") {
          puts += 1;
          return problem(500, "server.error");
        }
        if (puts === 0) return null;
        return new Promise<Response>((resolve) => {
          answerRead = () => void server!.handle(url, init).then((answer) => resolve(answer!));
        }) as unknown as Response;
      },
    });
    server = rendered.server;
    const { user } = rendered;
    const section = await card();
    await user.click(removeOf(section, "vbs"));
    await user.click(saveOf(section));
    await section.findByText("Checking what is saved…");
    await user.type(section.getByLabelText("Add types"), "iso");
    // Another administrator saved meanwhile: the read opens the conflict.
    server.attachments.changeAs("acme.example", { blockEncrypted: false });
    act(() => answerRead!());
    await section.findByText("Another administrator changed these settings");
    await user.click(saveOf(section));
    // Nothing was added or dropped: the text waits in the field.
    expect(section.getByLabelText("Add types")).toHaveValue("iso");
    expect(chips(section.getByLabelText("Blocked types"))).not.toContain(".iso");
    expect(puts).toBe(1);
    // Discard drops every unsaved edit, the text typed and not added included: nothing is left to save (review suspicion 2).
    await user.click(section.getByRole("button", { name: "Discard them" }));
    expect(section.getByLabelText("Add types")).toHaveValue("");
    expect(saveOf(section)).toHaveAttribute(...usable(false));
  });

  it("lists no change what is stored already has: a lost save landed and another save kept it (review M1)", async () => {
    let server: MockAdminServer | null = null;
    const rendered = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => {
        if (!url.endsWith("/attachments") || init.method !== "PUT") return null;
        // The server stores the save; the answer is lost. Then another administrator saves on top of it.
        return (async () => {
          await server!.handle(url, init);
          server!.attachments.changeAs("example.org", { enabled: false });
          throw new TypeError("Failed to fetch");
        })() as unknown as Response;
      },
    });
    server = rendered.server;
    const { user } = rendered;
    const section = await card();
    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await user.click(saveOf(section));
    const title = await section.findByText("Another administrator changed these settings");
    const box = within(title.closest(".MuiAlert-root") as HTMLElement);
    // What is stored has the change: nothing is said lost, nothing is offered to reapply.
    expect(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)")).toBeChecked();
    expect(section.queryByText(/doesn't have these changes of yours/)).toBeNull();
    expect(box.getByText(/What is stored now already has the changes you made, so there is nothing to reapply/)).toBeInTheDocument();
    expect(box.queryByRole("listitem")).toBeNull();
    expect(box.queryByRole("button", { name: "Reapply my changes" })).toBeNull();
    await user.click(box.getByRole("button", { name: "OK" }));
    expect(section.queryByText("Another administrator changed these settings")).toBeNull();
    expect(saveOf(section)).toHaveFocus();
  });

  /**
   * acme.example, whose reads after a save wait for `answer()`; each save is stored, then answered as
   * `put` says (by default, as the server does).
   */
  function waitingReads(put?: (url: string, init: RequestInit, server: MockAdminServer) => Promise<Response>) {
    const waiting: (() => void)[] = [];
    let saved = false;
    let server: MockAdminServer | null = null;
    const rendered = renderApp({
      signedInAs: ADMIN,
      path: "/domains/acme.example",
      intercept: (url, init) => {
        if (!url.endsWith("/attachments")) return null;
        if (init.method === "PUT") {
          saved = true;
          return put ? (put(url, init, server!) as unknown as Response) : null;
        }
        if (!saved) return null;
        return new Promise<Response>((resolve) => {
          waiting.push(() => void server!.handle(url, init).then((answer) => resolve(answer!)));
        }) as unknown as Response;
      },
    });
    server = rendered.server;
    return { ...rendered, server, answer: () => act(() => waiting.shift()!()) };
  }

  it("reapplies exactly what it lists: a type the stored default list has keeps it the default list (review 11 M1)", async () => {
    const { user, server, answer } = waitingReads();
    const section = await card();
    await user.type(section.getByLabelText("Add types"), "iso{Enter}");
    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    // Another administrator switched to the default list, which blocks .iso, and kept the archives blocked.
    server.attachments.changeAs("acme.example", { extensions: null });
    await user.click(saveOf(section));
    await section.findByText("Checking what is saved…");
    answer();
    const title = await section.findByText("Another administrator changed these settings");
    const box = within(title.closest(".MuiAlert-root") as HTMLElement);
    expect(box.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Allow password-protected archives"]);
    await user.click(box.getByRole("button", { name: "Reapply my changes" }));
    expect(section.getByLabelText("The default list", { selector: "input" })).toBeChecked();
    expect(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)")).not.toBeChecked();
  });

  it("lists the custom list Reapply makes from a stored default list (review 12)", async () => {
    const { user, server, answer } = waitingReads();
    const section = await card();
    await user.click(removeOf(section, "vbs"));
    // Another administrator switched to the default list, which blocks .vbs.
    server.attachments.changeAs("acme.example", { extensions: null });
    await user.click(saveOf(section));
    await section.findByText("Checking what is saved…");
    answer();
    const title = await section.findByText("Another administrator changed these settings");
    const box = within(title.closest(".MuiAlert-root") as HTMLElement);
    expect(box.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Use a custom list", "Remove .vbs"]);
    await user.click(box.getByRole("button", { name: "Reapply my changes" }));
    expect(section.getByLabelText("A custom list")).toBeChecked();
    expect(chips(section.getByLabelText("Blocked types"))).not.toContain(".vbs");
  });

  it("closes a conflict with nothing to reapply without dropping what is typed, and says so when unseen (review 11 L1, L2)", async () => {
    // The save is stored, its answer lost; another administrator saves on top and keeps it.
    const { user, answer } = waitingReads(async (url, init, server) => {
      await server.handle(url, init);
      server.attachments.changeAs("acme.example", { enabled: false });
      throw new TypeError("Failed to fetch");
    });
    const section = await card();
    await user.click(removeOf(section, "vbs"));
    await user.click(saveOf(section));
    await section.findByText("Checking what is saved…");
    await user.type(section.getByLabelText("Add types"), "iso");
    const outside = document.createElement("input");
    outside.setAttribute("aria-label", "outside");
    document.body.appendChild(outside);
    try {
      await user.click(outside);
      answer();
      const title = await section.findByText("Another administrator changed these settings");
      // Unseen, it is said in the alert region as the box says it: nothing was lost.
      expect(section.getByText("Another administrator changed these settings. What is stored already has your changes.").closest("[role=alert]")).not.toBeNull();
      expect(section.queryByText("Not saved: another administrator changed these settings.")).toBeNull();
      await user.click(within(title.closest(".MuiAlert-root") as HTMLElement).getByRole("button", { name: "OK" }));
      expect(section.queryByText("Another administrator changed these settings")).toBeNull();
      // OK ends the conflict; only Discard drops what is typed.
      expect(section.getByLabelText("Add types")).toHaveValue("iso");
    } finally {
      outside.remove();
    }
  });

  it("does not say a lost save was not saved when another save passed it: it may have been (CodeRabbit 4990393254)", async () => {
    // The save gets no answer that says what happened; another administrator saves before the read.
    const { user, server, answer } = waitingReads(async () => problem(500, "server.error"));
    const section = await card();
    await user.click(removeOf(section, "vbs"));
    await user.click(saveOf(section));
    await section.findByText("Checking what is saved…");
    server.attachments.changeAs("acme.example", { blockEncrypted: false });
    const outside = document.createElement("input");
    outside.setAttribute("aria-label", "outside");
    document.body.appendChild(outside);
    try {
      await user.click(outside);
      answer();
      await section.findByText("Another administrator changed these settings");
      expect(section.getByText("Your changes are not in what is stored: another administrator changed these settings.").closest("[role=alert]")).not.toBeNull();
      expect(section.queryByText("Not saved: another administrator changed these settings.")).toBeNull();
    } finally {
      outside.remove();
    }
  });

  it("drops a typed entry's error with Discard (review 11)", async () => {
    // The save gets no answer that says what happened: the read after it waits, and the form stays editable.
    const { user, server, answer } = waitingReads(async () => problem(500, "server.error"));
    const section = await card();
    await user.click(removeOf(section, "vbs"));
    await user.click(saveOf(section));
    await section.findByText("Checking what is saved…");
    await user.type(section.getByLabelText("Add types"), "bad!{Enter}");
    expect(section.getByText(/"bad!" isn't a valid type/)).toBeInTheDocument();
    // Another administrator saved meanwhile: the read opens the conflict, the error still under the field.
    server.attachments.changeAs("acme.example", { blockEncrypted: false });
    answer();
    await section.findByText("Another administrator changed these settings");
    expect(section.getByText(/"bad!" isn't a valid type/)).toBeInTheDocument();
    await user.click(section.getByRole("button", { name: "Discard them" }));
    expect(section.queryByText(/"bad!" isn't a valid type/)).toBeNull();
    expect(section.getByLabelText("Add types")).toHaveValue("");
  });

  it("says nothing of an earlier unseen conflict when a later one takes focus (review 11)", async () => {
    const { user, server, answer } = waitingReads();
    const section = await card();
    const outside = document.createElement("input");
    outside.setAttribute("aria-label", "outside");
    document.body.appendChild(outside);
    try {
      await user.click(removeOf(section, "vbs"));
      server.attachments.changeAs("acme.example", { blockEncrypted: false });
      await user.click(saveOf(section));
      await section.findByText("Checking what is saved…");
      await user.click(outside);
      answer();
      await section.findByText("Not saved: another administrator changed these settings.");
      await user.click(section.getByRole("button", { name: "Discard them" }));
      // A second conflict, with focus in the card: it takes focus and says itself; no notice.
      await user.click(removeOf(section, "vbs"));
      server.attachments.changeAs("acme.example", { blockEncrypted: true });
      await user.click(saveOf(section));
      await section.findByText("Checking what is saved…");
      answer();
      const title = await section.findByText("Another administrator changed these settings");
      expect(title.closest(".MuiAlert-root")).toHaveFocus();
      expect(section.queryByText("Not saved: another administrator changed these settings.")).toBeNull();
    } finally {
      outside.remove();
    }
  });

  it("takes nothing typed during a conflict, and does nothing when the unusable Save is clicked", async () => {
    const { user, server, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    await user.click(removeOf(section, "vbs"));
    server.attachments.changeAs("acme.example", { blockEncrypted: false });
    await user.click(saveOf(section));
    await section.findByText("Another administrator changed these settings");
    await user.type(section.getByLabelText("Add types"), "iso");
    expect(section.getByLabelText("Add types")).toHaveValue("");
    expect(saveOf(section)).toHaveAttribute(...usable(false));
    await user.click(saveOf(section));
    expect(chips(section.getByLabelText("Blocked types"))).not.toContain(".iso");
    expect(sent(fetchMock, "PUT", "/api/admin/domains/acme.example/attachments")).toHaveLength(1);
  });

  it("says when attachments that can't be checked are refused: only with a list or password-protected archives blocked", async () => {
    const { server } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    server.attachments.changeAs("acme.example", { extensions: [], blockEncrypted: false });
    const section = await card();
    expect(
      section.getByText(/While blocking is on, attachments that can't be checked, such as damaged or unusual archives, are refused too, as long as the list isn't empty or password-protected archives are blocked\./),
    ).toBeInTheDocument();
    expect(
      section.getByText(
        "The list is empty: no type is blocked. If password-protected archives are blocked, those and attachments that can't be checked are still refused; otherwise nothing is.",
      ),
    ).toBeInTheDocument();
  });

  it("keeps the password-protected archives box, unusable, while blocking is off", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    const box = section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)");
    expect(box).toBeChecked();
    expect(section.getByText(/^Applies only while blocking is on\./)).toBeInTheDocument();
    await user.click(section.getByLabelText("Block dangerous attachment types"));
    expect(box).toHaveAttribute("aria-disabled", "true");
    expect(box).toBeChecked();
    // Clicking it changes nothing.
    await user.click(box);
    expect(box).toBeChecked();
    await user.click(section.getByLabelText("Block dangerous attachment types"));
    expect(box).toHaveAttribute("aria-disabled", "false");
  });

  it("says saved for this domain only: going to another domain is no save", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/example.org" });
    const section = await card();
    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await user.click(saveOf(section));
    await screen.findByText("Blocked attachment types of example.org saved.");
    act(() => navigate({ page: "domain", name: "acme.example" }));
    await (await main()).findByRole("heading", { name: "acme.example", level: 1 });
    await card();
    expect(screen.queryByText("Blocked attachment types of acme.example saved.")).not.toBeInTheDocument();
  });

  it("opens the conflict when a lost save is read past by another administrator's save (review D3)", async () => {
    let server: MockAdminServer | null = null;
    const rendered = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => {
        if (init.method !== "PUT" || !url.endsWith("/attachments")) return null;
        // Lost; meanwhile another administrator saves.
        server!.attachments.changeAs("example.org", { enabled: false });
        return problem(500, "server.error");
      },
    });
    server = rendered.server;
    const section = await card();
    await rendered.user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await rendered.user.click(saveOf(section));
    // Not "save them again" (that could only get a 409): the conflict, with the edits offered.
    expect(await section.findByText("Another administrator changed these settings")).toBeInTheDocument();
    expect(section.queryByText(/Save them again/)).not.toBeInTheDocument();
  });

  it("announces the same load failure again: its region is emptied before it is filled", async () => {
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => ((init.method ?? "GET") === "GET" && url.endsWith("/attachments") ? problem(503, "server.error") : null),
    });
    const section = within(await sectionOf());
    const message = "The server had a problem. Try again later.";
    await section.findByText(message);
    const region = section.getByText(message).closest("[role=alert]") as HTMLElement;
    const texts: string[] = [];
    const observer = new MutationObserver(() => texts.push(region.textContent ?? ""));
    observer.observe(region, { childList: true, subtree: true, characterData: true });
    try {
      await user.click(section.getByText("Try again").closest("button")!);
      // Emptied, then the same text again.
      await waitFor(() => {
        const emptied = texts.indexOf("");
        expect(emptied).toBeGreaterThanOrEqual(0);
        expect(texts.slice(emptied).some((text) => text.includes(message))).toBe(true);
      });
    } finally {
      observer.disconnect();
    }
  });

  it("says a 409 explained by this admin's own earlier save was not stored, without blaming another administrator (review E)", async () => {
    let server: MockAdminServer | null = null;
    let first = true;
    const rendered = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => {
        if (!url.endsWith("/attachments")) return null;
        const method = init.method ?? "GET";
        if (method === "PUT" && first) {
          // Stored, but answered 500; the read after it fails.
          first = false;
          server!.attachments.handle("PUT", "example.org", JSON.parse(String(init.body)) as Record<string, unknown>);
          return problem(500, "server.error");
        }
        if (method === "GET" && !first && fails > 0) {
          fails -= 1;
          return problem(503, "server.error");
        }
        return null;
      },
    });
    let fails = 1;
    server = rendered.server;
    const { user } = rendered;
    const section = await card();
    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await user.click(saveOf(section));
    await section.findByText("Your changes may have been saved, but we couldn't confirm it.");
    // More edits, saved against the old revision: 409, and the read shows the first save.
    await user.click(section.getByLabelText("Block dangerous attachment types"));
    await user.click(saveOf(section));
    const said = await section.findByText("What is stored now is an earlier save of yours, without these changes. Save them again.");
    expect(said.textContent).not.toMatch(/another administrator/);
    expect(section.queryByText("Another administrator changed these settings")).not.toBeInTheDocument();
    expect(section.getByLabelText("Block dangerous attachment types")).not.toBeChecked();
    expect(saveOf(section)).toHaveAttribute(...usable(true));
  });

  it("says a 409 whose deciding read failed is not stored, with Check again (review A)", async () => {
    let step = 0;
    const { user, server } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => {
        if (!url.endsWith("/attachments")) return null;
        const method = init.method ?? "GET";
        // After the 409, the first read fails.
        if (method === "GET" && step === 1) {
          step = 2;
          return problem(503, "server.error");
        }
        if (method === "PUT") step = 1;
        return null;
      },
    });
    const section = await card();
    server.attachments.changeAs("example.org", { blockEncrypted: true });
    await user.click(section.getByLabelText("Block dangerous attachment types"));
    await user.click(saveOf(section));
    expect(
      await section.findByText("Your changes were not saved: the settings changed while you were editing, and we couldn't check what is stored now."),
    ).toBeInTheDocument();
    // The form's own Check again, not the read failure's Try again beside it.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(section.queryByText("Try again")).not.toBeInTheDocument();
    await user.click(section.getByText("Check again").closest("button")!);
    // The next read decides: another administrator saved, so a conflict.
    expect(await section.findByText("Another administrator changed these settings")).toBeInTheDocument();
  });

  it("shows a failed read with Try again once the form holds other edits than the unconfirmed save", async () => {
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
    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await user.click(saveOf(section));
    await section.findByText("Your changes may have been saved, but we couldn't confirm it.");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(section.queryByText("Try again")).not.toBeInTheDocument();
    // Other edits: the save's text is about edits the form no longer holds; the failed read is said instead.
    await user.click(section.getByLabelText("Block dangerous attachment types"));
    expect(section.queryByText("Your changes may have been saved, but we couldn't confirm it.")).not.toBeInTheDocument();
    expect(await section.findByText("Couldn't check what is saved. The server had a problem. Try again later.")).toBeInTheDocument();
  });

  it("keeps a paste that would make the list too long out of it, on Add and on Save (CodeRabbit 4985911380)", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    const list = section.getByLabelText("Blocked types");
    expect(chips(list)).toHaveLength(9);
    // 9 types and 492 new ones: one more than a list may hold.
    const field = section.getByLabelText("Add types");
    await user.click(field);
    await user.paste(Array.from({ length: 492 }, (_, index) => `x${index}`).join(" "));
    await user.keyboard("{Enter}");
    expect(section.getByText("A list can have at most 500 types.")).toBeInTheDocument();
    expect(chips(list)).toHaveLength(9);
    expect((field as HTMLInputElement).value).toMatch(/^x0 x1 /);
    await user.click(saveOf(section));
    expect(chips(list)).toHaveLength(9);
    expect(sent(fetchMock, "PUT", "/api/admin/domains/acme.example/attachments")).toEqual([]);
    expect(field).toHaveFocus();
  });

  it("counts distinct types against the limit, and says the same error again when it is hit again (review 13)", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    const list = section.getByLabelText("Blocked types");
    const field = section.getByLabelText("Add types");
    const fresh = Array.from({ length: 491 }, (_, index) => `x${index}`);
    // 9 in the list, 491 new ones, the same 491 in upper case, and the 9 again in upper case with dots: 500 types.
    const exactly = [...fresh, ...fresh.map((type) => type.toUpperCase()), ...chips(list).map((chip) => chip.toUpperCase())].join(" ");
    // One more is one too many, as often as it is tried.
    await user.click(field);
    await user.paste(`${exactly} x491`);
    await user.keyboard("{Enter}");
    const said = section.getByText("A list can have at most 500 types.");
    await user.keyboard("{Enter}");
    const again = section.getByText("A list can have at most 500 types.");
    // A new text in the polite live region, so it is announced again.
    expect(again).not.toBe(said);
    expect(said.isConnected).toBe(false);
    expect(chips(list)).toHaveLength(9);
    await user.clear(field);
    await user.paste(exactly);
    await user.keyboard("{Enter}");
    expect(section.queryByText("A list can have at most 500 types.")).toBeNull();
    expect(field).toHaveValue("");
    expect(list.children).toHaveLength(500);
  });

  it("writes the field's error in the language of the moment (CodeRabbit 4990393252)", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    await user.type(section.getByLabelText("Add types"), "bad!{Enter}");
    expect(section.getByText('"bad!" isn\'t a valid type. Use 1 to 32 letters, digits, - or _.')).toBeInTheDocument();
    await user.click(screen.getByLabelText(/Language/));
    const menu = await waitFor(() => document.querySelector<HTMLElement>("[role=menu]") ?? Promise.reject(new Error("no menu")));
    await user.click(within(menu).getByRole("menuitem", { name: "Español" }));
    const spanish = within(await sectionOf("Adjuntos bloqueados"));
    expect(spanish.getByText("«bad!» no es un tipo válido. Usa de 1 a 32 letras, dígitos, - o _.")).toBeInTheDocument();
  });

  it("adds no default type when the list would then be too long (CodeRabbit 4990393249)", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    // 445 types of its own: with the defaults the list would pass 500.
    server.attachments.changeAs("acme.example", { extensions: Array.from({ length: 445 }, (_, index) => `x${index}`) });
    const section = await card();
    const list = section.getByLabelText("Blocked types");
    expect(list.children).toHaveLength(445);
    await user.click(section.getByText("Add the default types").closest("button")!);
    expect(section.getByText("A list can have at most 500 types.")).toBeInTheDocument();
    expect(list.children).toHaveLength(445);
    expect(saveOf(section)).toHaveAttribute(...usable(false));
  });

  it("says the defaults made the list too long only about the list they were refused for, and not after a save (CodeRabbit 4990804015)", async () => {
    let failSaves = false;
    const { user, server } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/acme.example",
      intercept: (url, init) => (failSaves && init.method === "PUT" && url.endsWith("/attachments") ? problem(503, "server.error") : null),
    });
    const defaults = server.attachments.policy("acme.example").defaults.length;
    // With the defaults, the list would pass 500 by 8 types.
    server.attachments.changeAs("acme.example", { extensions: Array.from({ length: 500 - defaults + 8 }, (_, index) => `x${index}`) });
    const section = await card();
    const field = section.getByLabelText("Add types");
    const tooLong = "A list can have at most 500 types.";
    const addDefaults = () => user.click(section.getByText("Add the default types").closest("button")!);
    await addDefaults();
    const first = section.getByText(tooLong);
    // Refused again: a new node, so it is announced again.
    await addDefaults();
    expect(section.getByText(tooLong)).not.toBe(first);
    // Another list: the refusal was about the one before. The same types back make another list again.
    await user.click(removeOf(section, "x0"));
    expect(section.queryByText(tooLong)).toBeNull();
    await user.type(field, "x0{Enter}");
    expect(chips(section.getByLabelText("Blocked types"))).toContain(".x0");
    expect(section.queryByText(tooLong)).toBeNull();
    // Refused on a list with edits, then a save that fails: the save was a new attempt all the same.
    await user.click(removeOf(section, "x1"));
    await addDefaults();
    expect(section.getByText(tooLong)).toBeInTheDocument();
    failSaves = true;
    await user.click(saveOf(section));
    expect(await section.findByText(/couldn't|could not/i)).toBeInTheDocument();
    expect(section.queryByText(tooLong)).toBeNull();
    // A save that lands ends it too.
    failSaves = false;
    await addDefaults();
    expect(section.getByText(tooLong)).toBeInTheDocument();
    await user.click(saveOf(section));
    expect(await screen.findByText("Blocked attachment types of acme.example saved.")).toBeInTheDocument();
    expect(section.queryByText(tooLong)).toBeNull();
  });

  it("keeps what is wrong with the text when the defaults are added or refused (review of 4990804015)", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const defaults = server.attachments.policy("acme.example").defaults.length;
    server.attachments.changeAs("acme.example", { extensions: Array.from({ length: 500 - defaults + 1 }, (_, index) => `x${index}`) });
    const section = await card();
    const field = section.getByLabelText("Add types");
    const invalid = '"bad!" isn\'t a valid type. Use 1 to 32 letters, digits, - or _.';
    const tooLong = "A list can have at most 500 types.";
    const addDefaults = () => user.click(section.getByText("Add the default types").closest("button")!);
    await user.type(field, "bad!{Enter}");
    const wrong = section.getByText(invalid);
    // Refused: both are said, each in a node of its own; what was said already is not said again.
    await addDefaults();
    // What is wrong with the text first.
    expect(wrong.compareDocumentPosition(section.getByText(tooLong)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(section.getByText(invalid)).toBe(wrong);
    // The list changes: the refusal ends, the text is still wrong, and its node stays as it was.
    await user.click(removeOf(section, "x0"));
    await user.click(removeOf(section, "x1"));
    expect(section.queryByText(tooLong)).toBeNull();
    expect(section.getByText(invalid)).toBe(wrong);
    // Added: the text is still wrong.
    await addDefaults();
    expect(section.getByText(invalid)).toBe(wrong);
    expect(field).toHaveValue("bad!");
  });

  it("says nothing wrong with the text after a save that did not add it (review of 4990804015)", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    const invalid = '"bad!" isn\'t a valid type. Use 1 to 32 letters, digits, - or _.';
    await user.type(section.getByLabelText("Add types"), "bad!{Enter}");
    expect(section.getByText(invalid)).toBeInTheDocument();
    // The default list hides the field and saves without what is typed: a new attempt all the same.
    await user.click(section.getByLabelText("The default list", { selector: "input" }));
    await user.click(saveOf(section));
    expect(await screen.findByText("Blocked attachment types of acme.example saved.")).toBeInTheDocument();
    await user.click(section.getByLabelText("A custom list", { selector: "input" }));
    expect(section.getByLabelText("Add types")).toHaveValue("bad!");
    expect(section.queryByText(invalid)).toBeNull();
  });

  it("says typed types are too many only for the list they were refused for (review of 4990804015)", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    const list = section.getByLabelText("Blocked types");
    const field = section.getByLabelText("Add types");
    const tooLong = "A list can have at most 500 types.";
    // 9 types and 492 new ones: one too many.
    await user.click(field);
    await user.paste(Array.from({ length: 492 }, (_, index) => `x${index}`).join(" "));
    await user.keyboard("{Enter}");
    expect(section.getByText(tooLong)).toBeInTheDocument();
    // One type out: the text stays, and the refusal was about the list before.
    const [first] = chips(list);
    await user.click(removeOf(section, first!.slice(1)));
    expect(section.queryByText(tooLong)).toBeNull();
    expect((field as HTMLInputElement).value).toMatch(/^x0 x1 /);
    // Added now: it fits.
    await user.click(field);
    await user.keyboard("{Enter}");
    expect(list.children).toHaveLength(500);
  });

  it("says too many types once when both what is typed and the defaults were refused, each refusal again (review of 4990804015, CodeRabbit 4991138178)", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    const field = section.getByLabelText("Add types");
    const tooLong = "A list can have at most 500 types.";
    // A long list of its own first, so the defaults would make it too long.
    await user.click(field);
    await user.paste(Array.from({ length: 480 }, (_, index) => `x${index}`).join(" "));
    await user.keyboard("{Enter}");
    await user.paste(Array.from({ length: 20 }, (_, index) => `y${index}`).join(" "));
    await user.keyboard("{Enter}");
    expect(section.getAllByText(tooLong)).toHaveLength(1);
    await user.click(section.getByText("Add the default types").closest("button")!);
    expect(section.getAllByText(tooLong)).toHaveLength(1);
    // Each refusal of what is typed is said again, though the defaults' refusal holds (CodeRabbit 4991138178).
    const defaultsSaid = section.getByText(tooLong);
    await user.click(field);
    await user.keyboard("{Enter}");
    const typedSaid = section.getByText(tooLong);
    expect(typedSaid).not.toBe(defaultsSaid);
    await user.keyboard("{Enter}");
    const said = section.getByText(tooLong);
    expect(said).not.toBe(typedSaid);
    expect(section.getAllByText(tooLong)).toHaveLength(1);
    // The text changes: the defaults' refusal still holds, and is not said again.
    await user.type(field, "z");
    expect(section.getByText(tooLong)).toBe(said);
  });

  it("ends a refusal of what is typed when the text changes, and says each refusal again (review of 4991138178)", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    const field = section.getByLabelText("Add types");
    const invalid = '"bad!" isn\'t a valid type. Use 1 to 32 letters, digits, - or _.';
    await user.type(field, "bad!{Enter}");
    const first = section.getByText(invalid);
    await user.keyboard("{Enter}");
    expect(section.getByText(invalid)).not.toBe(first);
    await user.type(field, "x");
    expect(section.queryByText(invalid)).toBeNull();
    // Too many: 9 types and 492 new ones; one character more and the text is another one.
    await user.clear(field);
    await user.paste(Array.from({ length: 492 }, (_, index) => `x${index}`).join(" "));
    await user.keyboard("{Enter}");
    expect(section.getByText("A list can have at most 500 types.")).toBeInTheDocument();
    await user.keyboard("{Backspace}");
    expect(section.queryByText("A list can have at most 500 types.")).toBeNull();
  });

  it("does not say a refusal of what was typed again when the same text is typed again (review of 4991138178)", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    const field = section.getByLabelText("Add types");
    const tooLong = "A list can have at most 500 types.";
    const tooMany = Array.from({ length: 492 }, (_, index) => `x${index}`).join(" ");
    // Refused on Enter, then on Save: the text changed and back is not refused again until it is tried again.
    for (const attempt of [() => user.keyboard("{Enter}"), () => user.click(saveOf(section))]) {
      await user.clear(field);
      await user.click(field);
      await user.paste(tooMany);
      await attempt();
      expect(section.getByText(tooLong)).toBeInTheDocument();
      await user.click(field);
      await user.keyboard("{Backspace}");
      expect(section.queryByText(tooLong)).toBeNull();
      await user.keyboard("1");
      expect(section.queryByText(tooLong)).toBeNull();
    }
  });

  it("does not say the server's refusal of the list again when a refusal of the form ends (review of 4991138178)", async () => {
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/acme.example",
      intercept: (url, init) => (init.method === "PUT" && url.endsWith("/attachments") ? problem(422, "request.invalid", { errors: [{ field: "extensions", code: "value.range" }] }) : null),
    });
    const section = await card();
    const field = section.getByLabelText("Add types");
    await user.type(field, "zz");
    await user.click(saveOf(section));
    const first = await section.findByText("A list can have at most 500 types.");
    await user.type(field, "bad!{Enter}");
    await user.type(field, "x");
    expect(section.getByText("A list can have at most 500 types.")).toBe(first);
  });

  it("ends every refusal held before a save refused for too many types typed (review of 4991138180)", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const defaults = server.attachments.policy("acme.example").defaults.length;
    server.attachments.changeAs("acme.example", { extensions: Array.from({ length: 500 - defaults + 1 }, (_, index) => `x${index}`) });
    const section = await card();
    const tooLong = "A list can have at most 500 types.";
    await user.click(section.getByText("Add the default types").closest("button")!);
    const field = section.getByLabelText("Add types");
    await user.click(field);
    await user.paste(Array.from({ length: 100 }, (_, index) => `y${index}`).join(" "));
    await user.click(saveOf(section));
    expect(section.getByText(tooLong)).toBeInTheDocument();
    // Only the save's own refusal was left, and it ends with the text.
    await user.click(field);
    await user.keyboard("{Backspace}");
    expect(section.queryByText(tooLong)).toBeNull();
  });

  it("keeps no refusal of the defaults from another list with a refusal of what is typed (review of 4991138178)", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const defaults = server.attachments.policy("acme.example").defaults.length;
    server.attachments.changeAs("acme.example", { extensions: Array.from({ length: 500 - defaults + 1 }, (_, index) => `x${index}`) });
    const section = await card();
    const tooLong = "A list can have at most 500 types.";
    await user.click(section.getByText("Add the default types").closest("button")!);
    await user.click(removeOf(section, "x0"));
    expect(section.queryByText(tooLong)).toBeNull();
    const field = section.getByLabelText("Add types");
    await user.click(field);
    await user.paste(Array.from({ length: 100 }, (_, index) => `y${index}`).join(" "));
    await user.keyboard("{Enter}");
    expect(section.getByText(tooLong)).toBeInTheDocument();
    await user.keyboard("{Backspace}");
    expect(section.queryByText(tooLong)).toBeNull();
  });

  it("ends the defaults' refusal on a save refused for what is typed (CodeRabbit 4991138180)", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const defaults = server.attachments.policy("acme.example").defaults.length;
    server.attachments.changeAs("acme.example", { extensions: Array.from({ length: 500 - defaults + 1 }, (_, index) => `x${index}`) });
    const section = await card();
    const tooLong = "A list can have at most 500 types.";
    await user.click(section.getByText("Add the default types").closest("button")!);
    expect(section.getByText(tooLong)).toBeInTheDocument();
    await user.type(section.getByLabelText("Add types"), "bad!");
    await user.click(saveOf(section));
    expect(section.getByText('"bad!" isn\'t a valid type. Use 1 to 32 letters, digits, - or _.')).toBeInTheDocument();
    expect(section.queryByText(tooLong)).toBeNull();
  });

  it("gives focus back to Try again when its read fails too (CodeRabbit 4985911391)", async () => {
    let answerRead: (() => void) | null = null;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => {
        if ((init.method ?? "GET") !== "GET" || !url.endsWith("/attachments")) return null;
        // Every read fails; the second one waits to be released.
        if (answerRead === null) {
          answerRead = () => {};
          return problem(503, "server.error");
        }
        return new Promise<Response>((resolve) => {
          answerRead = () => resolve(problem(503, "server.error"));
        }) as unknown as Response;
      },
    });
    const section = within(await sectionOf());
    await user.click((await section.findByText("Try again")).closest("button")!);
    expect(document.activeElement).toBe(section.getByRole("status", { name: "Loading blocked attachment types…" }));
    act(() => answerRead!());
    const again = (await section.findByText("Try again")).closest("button")!;
    expect(again).toHaveFocus();
  });

  it("keeps focus in the card when Try again starts its read, and shows no stale failure meanwhile (review D1)", async () => {
    let reads = 0;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => {
        if ((init.method ?? "GET") !== "GET" || !url.endsWith("/attachments")) return null;
        reads += 1;
        return reads === 1 ? problem(503, "server.error") : (new Promise<Response>(() => {}) as unknown as Response);
      },
    });
    const sectionElement = await sectionOf();
    const section = within(sectionElement);
    await user.click((await section.findByText("Try again")).closest("button")!);
    // The button went away with the failure it was about; focus waits on the loading box, named, not on the page.
    expect(document.activeElement).toBe(section.getByRole("status", { name: "Loading blocked attachment types…" }));
    expect(sectionElement.contains(document.activeElement)).toBe(true);
    expect(section.queryByText("The server had a problem. Try again later.")).not.toBeInTheDocument();
  });

  it("keeps focus in the card when Check again starts its read, and shows no stale failure meanwhile (review D1)", async () => {
    let failed = false;
    let hang = false;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url, init) => {
        if (!url.endsWith("/attachments")) return null;
        if (init.method === "PUT") {
          failed = true;
          return problem(500, "server.error");
        }
        if (hang) return new Promise<Response>(() => {}) as unknown as Response;
        return failed ? problem(503, "server.error") : null;
      },
    });
    const sectionElement = await sectionOf();
    const section = await card();
    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await user.click(saveOf(section));
    await section.findByText("Your changes may have been saved, but we couldn't confirm it.");
    hang = true;
    await user.click(section.getByText("Check again").closest("button")!);
    await section.findByText("Checking what is saved…");
    await new Promise((resolve) => setTimeout(resolve, 150));
    // Check again went away as its read started: focus is on the form's first control, which has a name.
    expect(document.activeElement).toBe(section.getByLabelText("Block dangerous attachment types"));
    expect(sectionElement.contains(document.activeElement)).toBe(true);
    // The earlier read's failure is not the latest word any more.
    expect(section.queryByText(/Couldn't check what is saved/)).not.toBeInTheDocument();
  });

  describe("focus never falls to the page or to a disabled control (review class F)", () => {
    /** Activates every control of the card by mouse, Enter and Space, and says where focus went wrong. */
    async function sweep(user: ReturnType<typeof renderApp>["user"], sectionElement: HTMLElement): Promise<string[]> {
      const problems: string[] = [];
      const controls = [...sectionElement.querySelectorAll<HTMLElement>("button, input")];
      for (const control of controls) {
        for (const how of ["mouse", "{Enter}", " "] as const) {
          if (!control.isConnected) break;
          if (how === "mouse") await user.click(control);
          else {
            control.focus();
            await user.keyboard(how);
          }
          const active = document.activeElement as HTMLElement & { disabled?: boolean };
          const name = control.getAttribute("aria-label") ?? control.textContent ?? control.tagName;
          if (active === document.body) problems.push(`${name} by ${how}: focus on the page`);
          else if (active.disabled) problems.push(`${name} by ${how}: focus on a disabled control`);
          // Nothing in the card is disabled, ever.
          const disabled = sectionElement.querySelector(":disabled");
          if (disabled) problems.push(`${name} by ${how}: ${disabled.outerHTML.slice(0, 80)} is disabled`);
        }
      }
      return problems;
    }

    /** acme.example with a short custom list, so the sweep stays quick on CI. */
    function render(intercept?: RenderOptions["intercept"]) {
      const rendered = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example", intercept });
      rendered.server.attachments.changeAs("acme.example", { extensions: ["exe", "js"] });
      return rendered;
    }

    it("idle", async () => {
      const { user } = render();
      await card();
      expect(await sweep(user, await sectionOf())).toEqual([]);
    });

    it("saving", async () => {
      const { user } = render((url, init) => (init.method === "PUT" && url.endsWith("/attachments") ? (new Promise<Response>(() => {}) as unknown as Response) : null));
      const section = await card();
      await user.click(section.getByLabelText("Block dangerous attachment types"));
      await user.click(saveOf(section));
      await section.findByText("Saving…");
      expect(await sweep(user, await sectionOf())).toEqual([]);
      // Read-only meanwhile: what was typed into it didn't go in.
      expect(section.getByLabelText("Add types")).toHaveValue("");
      expect(section.getByLabelText("Add types")).toHaveAttribute("readonly");
    });

    it("checking a 409", async () => {
      let put = false;
      const { user, server } = render((url, init) => {
        if (!url.endsWith("/attachments")) return null;
        if (init.method === "PUT") put = true;
        else if (put) return new Promise<Response>(() => {}) as unknown as Response;
        return null;
      });
      const section = await card();
      server.attachments.changeAs("acme.example", { blockEncrypted: false });
      await user.click(section.getByLabelText("Block dangerous attachment types"));
      await user.click(saveOf(section));
      await section.findByText("Checking what is saved…");
      expect(await sweep(user, await sectionOf())).toEqual([]);
      expect(section.getByLabelText("Add types")).toHaveValue("");
      expect(section.getByLabelText("Add types")).toHaveAttribute("readonly");
    });

    it("conflict", async () => {
      const { user, server } = render();
      const section = await card();
      server.attachments.changeAs("acme.example", { blockEncrypted: false });
      await user.click(section.getByLabelText("Block dangerous attachment types"));
      await user.click(saveOf(section));
      await section.findByText("Another administrator changed these settings");
      expect(await sweep(user, await sectionOf())).toEqual([]);
    });

    /**
     * A card whose next read waits until `answerRead` is called: a save fails (500), the read after it
     * fails (503), the edit is undone, and Try again starts the read that waits.
     */
    async function waitingRead() {
      let put = false;
      let gets = 0;
      let answerRead: (() => void) | null = null;
      let server: MockAdminServer | null = null;
      const rendered = render((url, init) => {
        if (!url.endsWith("/attachments")) return null;
        if (init.method === "PUT") {
          put = true;
          return problem(500, "server.error");
        }
        if (!put) return null;
        gets += 1;
        if (gets === 1) return problem(503, "server.error");
        return new Promise<Response>((resolve) => {
          answerRead = () => void server!.handle(url, init).then((answer) => resolve(answer!));
        }) as unknown as Response;
      });
      server = rendered.server;
      const { user } = rendered;
      const section = await card();
      await user.click(section.getByLabelText("Block dangerous attachment types"));
      await user.click(saveOf(section));
      await section.findByText("Your changes may have been saved, but we couldn't confirm it.");
      await user.click(section.getByLabelText("Block dangerous attachment types"));
      await user.click((await section.findByText("Try again")).closest("button")!);
      return { section, server, user, answer: () => act(() => answerRead!()) };
    }

    it("keeps focus in the card when a read switches to the default list under a remove button (review F1)", async () => {
      const { section, server, answer } = await waitingRead();
      removeOf(section, "exe").focus();
      server.attachments.changeAs("acme.example", { extensions: null });
      answer();
      await waitFor(() => expect(section.getByLabelText("The default list", { selector: "input" })).toBeChecked());
      // The control is gone: focus goes to the form's first control, not to the page.
      expect(document.activeElement).toBe(section.getByLabelText("Block dangerous attachment types"));
    });

    it("keeps focus in the card when a read drops the focused type (review F1)", async () => {
      const { section, server, answer } = await waitingRead();
      removeOf(section, "exe").focus();
      server.attachments.changeAs("acme.example", { extensions: ["js"] });
      answer();
      await waitFor(() => expect(chips(section.getByLabelText("Blocked types"))).toEqual([".js"]));
      expect(document.activeElement).toBe(section.getByLabelText("Block dangerous attachment types"));
    });

    it("does nothing at all for Enter on an unusable remove button while saving: focus stays where it is put (review F2)", async () => {
      let answerPut: (() => void) | null = null;
      let server: MockAdminServer | null = null;
      const rendered = render((url, init) => {
        if (init.method !== "PUT" || !url.endsWith("/attachments")) return null;
        return new Promise<Response>((resolve) => {
          answerPut = () => void server!.handle(url, init).then((answer) => resolve(answer!));
        }) as unknown as Response;
      });
      server = rendered.server;
      const { user } = rendered;
      const section = await card();
      await user.click(section.getByLabelText("Block dangerous attachment types"));
      await user.click(saveOf(section));
      await section.findByText("Saving…");
      removeOf(section, "exe").focus();
      await user.keyboard("{Enter}");
      saveOf(section).focus();
      act(() => answerPut!());
      await screen.findByText("Blocked attachment types of acme.example saved.");
      expect(saveOf(section)).toHaveFocus();
    });

    it("does nothing at all for Enter on an unusable remove button while a 409 is checked (review F2)", async () => {
      let put = false;
      let answerRead: (() => void) | null = null;
      let server: MockAdminServer | null = null;
      const rendered = render((url, init) => {
        if (!url.endsWith("/attachments")) return null;
        if (init.method === "PUT") put = true;
        else if (put)
          return new Promise<Response>((resolve) => {
            answerRead = () => void server!.handle(url, init).then((answer) => resolve(answer!));
          }) as unknown as Response;
        return null;
      });
      server = rendered.server;
      const { user } = rendered;
      const section = await card();
      server.attachments.changeAs("acme.example", { blockEncrypted: false });
      await user.click(section.getByLabelText("Block dangerous attachment types"));
      await user.click(saveOf(section));
      await section.findByText("Checking what is saved…");
      removeOf(section, "exe").focus();
      await user.keyboard("{Enter}");
      expect(chips(section.getByLabelText("Blocked types"))).toEqual([".exe", ".js"]);
      saveOf(section).focus();
      act(() => answerRead!());
      // The conflict takes focus, as it does when it opens; nothing sends it back to the list.
      const region = await section.findByRole("region", { name: "Another administrator changed these settings" });
      expect(region).toHaveFocus();
    });
  });

  describe("a conflict opening, and what spins (review 10)", () => {
    /** acme.example: another administrator saved, and the read after the 409 waits until `answer()`. */
    async function conflictPending() {
      let put = false;
      let answerRead: (() => void) | null = null;
      let server: MockAdminServer | null = null;
      const rendered = renderApp({
        signedInAs: ADMIN,
        path: "/domains/acme.example",
        intercept: (url, init) => {
          if (!url.endsWith("/attachments")) return null;
          if (init.method === "PUT") put = true;
          else if (put)
            return new Promise<Response>((resolve) => {
              answerRead = () => void server!.handle(url, init).then((answer) => resolve(answer!));
            }) as unknown as Response;
          return null;
        },
      });
      server = rendered.server;
      const section = await card();
      server.attachments.changeAs("acme.example", { blockEncrypted: false });
      await rendered.user.click(section.getByLabelText("Block dangerous attachment types"));
      await rendered.user.click(saveOf(section));
      await section.findByText("Checking what is saved…");
      return { ...rendered, section, answer: () => act(() => answerRead!()) };
    }

    it("leaves focus on a control outside the card when the conflict opens", async () => {
      const { section, answer, user } = await conflictPending();
      const outside = document.createElement("input");
      outside.setAttribute("aria-label", "outside");
      document.body.appendChild(outside);
      try {
        await user.click(outside);
        answer();
        await section.findByText("Another administrator changed these settings");
        expect(outside).toHaveFocus();
        // Not focused, so said in the form's alert region, mounted empty (review M2).
        const notice = section.getByText("Not saved: another administrator changed these settings.");
        expect(notice.closest("[role=alert]")).not.toBeNull();
      } finally {
        outside.remove();
      }
    });

    it("leaves focus on the page after a click on page space when the conflict opens, and says it (review 15)", async () => {
      const { section, answer, user } = await conflictPending();
      expect(saveOf(section)).toHaveFocus();
      // A click on page space that takes no focus: the page's heading.
      await user.click(within(document.querySelector<HTMLElement>("main")!).getByRole("heading", { level: 1 }));
      expect(document.activeElement).toBe(document.body);
      answer();
      await section.findByText("Another administrator changed these settings");
      expect(document.activeElement).toBe(document.body);
      expect(section.getByText("Not saved: another administrator changed these settings.").closest("[role=alert]")).not.toBeNull();
    });

    it("spins only while a request is on its way, with a name", async () => {
      const { section, answer } = await conflictPending();
      // Checking what the 409 means: a read is on its way.
      expect(within(saveOf(section)).getByRole("progressbar", { name: "Checking what is saved…" })).toBeInTheDocument();
      expect(section.getAllByRole("progressbar", { name: "Checking what is saved…" })).toHaveLength(2);
      answer();
      await section.findByText("Another administrator changed these settings");
      // The conflict waits for the administrator, not for the server.
      expect(within(saveOf(section)).queryByRole("progressbar")).toBeNull();
      expect(section.queryByRole("progressbar")).toBeNull();
    });

    it("names the spinner while saving", async () => {
      const { user } = renderApp({
        signedInAs: ADMIN,
        path: "/domains/acme.example",
        intercept: (url, init) => (init.method === "PUT" && url.endsWith("/attachments") ? (new Promise<Response>(() => {}) as unknown as Response) : null),
      });
      const section = await card();
      await user.click(section.getByLabelText("Block dangerous attachment types"));
      await user.click(saveOf(section));
      await section.findByText("Saving…");
      expect(within(saveOf(section)).getByRole("progressbar", { name: "Saving…" })).toBeInTheDocument();
      expect(section.getAllByRole("progressbar", { name: "Saving…" })).toHaveLength(2);
    });
  });

  it("keeps the typed text when Enter is pressed in the field during a conflict, and adds nothing (review 10)", async () => {
    let answerRead: (() => void) | null = null;
    let server: MockAdminServer | null = null;
    let puts = 0;
    const rendered = renderApp({
      signedInAs: ADMIN,
      path: "/domains/acme.example",
      intercept: (url, init) => {
        if (!url.endsWith("/attachments")) return null;
        if (init.method === "PUT") {
          puts += 1;
          return problem(500, "server.error");
        }
        if (puts === 0) return null;
        return new Promise<Response>((resolve) => {
          answerRead = () => void server!.handle(url, init).then((answer) => resolve(answer!));
        }) as unknown as Response;
      },
    });
    server = rendered.server;
    const { user } = rendered;
    const section = await card();
    await user.click(removeOf(section, "vbs"));
    await user.click(saveOf(section));
    await section.findByText("Checking what is saved…");
    await user.type(section.getByLabelText("Add types"), "iso");
    server.attachments.changeAs("acme.example", { blockEncrypted: false });
    act(() => answerRead!());
    await section.findByText("Another administrator changed these settings");
    section.getByLabelText("Add types").focus();
    await user.keyboard("{Enter}");
    expect(section.getByLabelText("Add types")).toHaveValue("iso");
    expect(chips(section.getByLabelText("Blocked types"))).not.toContain(".iso");
  });

  it("takes nothing in the field while saving, Enter included (review 10)", async () => {
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/acme.example",
      intercept: (url, init) => (init.method === "PUT" && url.endsWith("/attachments") ? (new Promise<Response>(() => {}) as unknown as Response) : null),
    });
    const section = await card();
    await user.click(section.getByLabelText("Block dangerous attachment types"));
    await user.click(saveOf(section));
    await section.findByText("Saving…");
    await user.type(section.getByLabelText("Add types"), "iso{Enter}");
    expect(section.getByLabelText("Add types")).toHaveValue("");
    expect(chips(section.getByLabelText("Blocked types"))).not.toContain(".iso");
  });

  it("says comprobar, as the webmail does, for checking attachments in Spanish (review 10)", async () => {
    const { server } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example", locale: "es" });
    server.attachments.changeAs("acme.example", { extensions: [] });
    const main = within(await waitFor(() => document.querySelector<HTMLElement>("main") ?? Promise.reject(new Error("no main"))));
    const heading = await main.findByRole("heading", { name: "Adjuntos bloqueados", level: 2 });
    const section = heading.closest("section") as HTMLElement;
    await within(section).findByText(/^La lista está vacía/);
    expect(section.textContent).toContain("comprob");
    expect(section.textContent).not.toMatch(/revis/);
  });

  it("says nothing about an empty list while blocking is off: nothing is refused then", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    server.attachments.changeAs("acme.example", { extensions: [] });
    const section = await card();
    expect(section.getByText(/^The list is empty: no type is blocked/)).toBeInTheDocument();
    await user.click(section.getByLabelText("Block dangerous attachment types"));
    expect(section.queryByText(/^The list is empty: no type is blocked/)).not.toBeInTheDocument();
    expect(section.getByText(/With blocking off/)).toBeInTheDocument();
  });

  it("saves nothing when the typed text holds an invalid type, and says so under the field (review guard)", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const section = await card();
    await user.type(section.getByLabelText("Add types"), "iso, bad!");
    await user.click(saveOf(section));
    expect(section.getByText(/"bad!" isn't a valid type/)).toBeInTheDocument();
    expect(chips(section.getByLabelText("Blocked types"))).not.toContain(".iso");
    expect(sent(fetchMock, "PUT", "/api/admin/domains/acme.example/attachments")).toEqual([]);
  });

  it("keeps the text typed for a custom list when a read switches the form to the default list (review suspicion)", async () => {
    let answerRead: (() => void) | null = null;
    let server: MockAdminServer | null = null;
    let put = false;
    const rendered = renderApp({
      signedInAs: ADMIN,
      path: "/domains/acme.example",
      intercept: (url, init) => {
        if (!url.endsWith("/attachments")) return null;
        if (init.method === "PUT") {
          put = true;
          return problem(500, "server.error");
        }
        if (!put) return null;
        // The read after the lost save waits until the admin has typed.
        return new Promise<Response>((resolve) => {
          answerRead = () => void server!.handle(url, init).then((answer) => resolve(answer!));
        }) as unknown as Response;
      },
    });
    server = rendered.server;
    const { user } = rendered;
    const section = await card();
    await user.click(removeOf(section, "vbs"));
    await user.click(saveOf(section));
    await section.findByText("Checking what is saved…");
    await user.type(section.getByLabelText("Add types"), "iso");
    // Another administrator switched to the default list; the read shows it.
    server.attachments.changeAs("acme.example", { extensions: null });
    act(() => answerRead!());
    await section.findByText("Another administrator changed these settings");
    expect(section.getByLabelText("The default list", { selector: "input" })).toBeChecked();
    // Reapplied (the removal of .vbs makes the list a custom one again), the text is still there.
    await user.click(section.getByRole("button", { name: "Reapply my changes" }));
    expect(section.getByLabelText("A custom list")).toBeChecked();
    expect(section.getByLabelText("Add types")).toHaveValue("iso");
  });

  it("lets a domain admin change their own domain", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: DOMAIN_ADMIN, path: "/domains/example.org" });
    const section = await card();
    await user.click(section.getByLabelText("Block password-protected archives (ZIP, RAR, 7z)"));
    await user.click(saveOf(section));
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
    const section = await sectionOf();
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
    const put = (body: Record<string, unknown>) => call(server, "PUT", path, { enabled: true, useDefaults: false, blockEncrypted: false, expectedRevision: 0, saveId: "s1", ...body });
    expect(await put({ extensions: ["exe", "a.b"] })).toMatchObject({ status: 422, body: { code: "request.invalid", errors: [{ field: "extensions[1]", code: "extension.invalid" }] } });
    // Checked before lower-casing, as the server does: the Kelvin sign is not "k".
    expect((await put({ extensions: ["exe", "\u212A"] })).body?.errors).toEqual([{ field: "extensions[1]", code: "extension.invalid" }]);
    const many = Array.from({ length: 501 }, (_, index) => `x${index}`);
    expect((await put({ extensions: many })).body?.errors).toEqual([{ field: "extensions", code: "value.range" }]);
    // A custom list must be sent; the save id must be one the contract allows.
    expect((await put({})).body?.errors).toEqual([{ field: "extensions", code: "value.required" }]);
    expect((await put({ extensions: ["exe"], saveId: "not ok" })).body?.errors).toEqual([{ field: "saveId", code: "value.invalid" }]);
    const saved = await put({ extensions: [" .EXE", "js", "exe"], blockEncrypted: true });
    // One revision sequence for all domains: acme.example already has 2.
    expect(saved.body).toMatchObject({ useDefaults: false, extensions: ["exe", "js"], blockEncrypted: true, revision: 3, saveId: "s1" });
    expect((await call(server, "GET", path)).body).toMatchObject({ revision: 3, saveId: "s1" });
    expect(await put({ useDefaults: true, extensions: [], saveId: "s2" })).toMatchObject({ status: 409, body: { code: "attachments.changed" } });
    // JSON that is no object is no policy: 400, as the server answers (CodeRabbit 4985911412).
    for (const bare of [null, [], 3]) expect(await call(server, "PUT", path, bare)).toMatchObject({ status: 400, body: { code: "request.invalid" } });
    // With the defaults the list is ignored, but its shape is still checked, as the server reads it (review 10).
    for (const extensions of ["exe", [1], { exe: true }]) {
      expect((await put({ useDefaults: true, extensions, expectedRevision: 3, saveId: "s4" })).body?.errors).toEqual([{ field: "extensions", code: "value.invalid" }]);
    }
    // Its content isn't checked: past validation, a stale revision gets its 409.
    expect((await put({ useDefaults: true, extensions: ["not ok!"], expectedRevision: 0, saveId: "s5" })).status).toBe(409);
    // The save id is optional: without one, the policy names none.
    expect(await put({ useDefaults: true, expectedRevision: 3, saveId: undefined })).toMatchObject({ status: 200, body: { saveId: null } });

    // null is no save id and no list, as left out (CodeRabbit 4990393262).
    const now = ((await call(server, "GET", path)).body as { revision: number }).revision;
    expect(await put({ useDefaults: true, expectedRevision: now, saveId: null })).toMatchObject({ status: 200, body: { saveId: null } });
    expect((await put({ extensions: null, expectedRevision: now + 1 })).body?.errors).toEqual([{ field: "extensions", code: "value.required" }]);

    // A server admin learns that a domain doesn't exist.
    expect((await call(server, "GET", "/api/admin/domains/nowhere.example/attachments")).status).toBe(404);
    server.signInAs(DOMAIN_ADMIN);
    expect((await call(server, "GET", path)).status).toBe(200);
    const other = { enabled: true, useDefaults: true, extensions: [], blockEncrypted: false, expectedRevision: 2, saveId: "s3" };
    expect((await call(server, "PUT", "/api/admin/domains/acme.example/attachments", other)).status).toBe(403);
    // A domain admin gets 403 before 404 for a domain they don't administer, existing or not (contract section 6).
    expect((await call(server, "GET", "/api/admin/domains/nowhere.example/attachments")).status).toBe(403);
    expect((await call(server, "PUT", "/api/admin/domains/nowhere.example/attachments", other)).status).toBe(403);
  });

  it("reads the domain as the server does, and the body only after it (CodeRabbit 4990393257, 4990393259)", async () => {
    const server = new MockAdminServer();
    const raw = async (path: string, body: string | undefined, json = true) =>
      (await server.handle(path, {
        method: "PUT",
        headers: { "X-RustPost-Request": "1", ...(json ? { "Content-Type": "application/json" } : {}) },
        body,
      }))!.status;
    // A trailing dot and upper case name the same domain, for its own administrator too.
    server.signInAs(DOMAIN_ADMIN);
    expect((await call(server, "GET", "/api/admin/domains/Example.ORG./attachments")).status).toBe(200);
    server.signInAs(ADMIN);
    expect((await call(server, "GET", "/api/admin/domains/example.org./attachments")).body).toMatchObject({ domain: "example.org" });
    // The body is read after the domain: a missing domain is 404 whatever the body; a body that isn't JSON is 400.
    expect(await raw("/api/admin/domains/nowhere.example/attachments", "{not json")).toBe(404);
    expect(await raw("/api/admin/domains/example.org/attachments", "{not json")).toBe(400);
    expect(await raw("/api/admin/domains/example.org/attachments", undefined)).toBe(400);
    expect(await raw("/api/admin/domains/example.org/attachments", "{}", false)).toBe(400);
  });
});
