import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OTHER_ACCOUNT } from "../../mock/credentials.ts";
import { ACCOUNT_ID } from "../../mock/data.ts";
import { MOCK_OAUTH_CLAUDE } from "../../mock/oauth.ts";
import { MAILBOX } from "../../test/mockClient.ts";
import type { MockServerOptions } from "../../mock/server.ts";
import { renderApp } from "../../test/renderApp.tsx";
import { settingsLinkFromHash } from "../link.ts";
import { COPY_WAIT_MS } from "./copy.ts";
import { connectedAppsHref, expectedAccount, type ExpectedAccount } from "./link.ts";
import { MAX_STRAY_LISTS } from "./handoff.ts";
import { header } from "../../test/shell.ts";

afterEach(() => vi.unstubAllGlobals());

async function openSettings(server: MockServerOptions = {}, strict = false) {
  const user = userEvent.setup();
  const view = renderApp({ signedIn: true, server, strict });
  await screen.findByRole("listbox", { name: /Messages in Inbox/ });
  await user.click(header().getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByRole("dialog", { name: "Settings" });
  return { user, dialog, ...view };
}

async function openConnectedApps(server: MockServerOptions = {}, strict = false) {
  const view = await openSettings(server, strict);
  await view.user.click(await within(view.dialog).findByRole("button", { name: "Connected apps" }));
  await within(view.dialog).findByRole("heading", { name: "Connected apps" });
  return view;
}

describe("connected apps", () => {
  it("is offered only when the server announces MCP", async () => {
    const { dialog } = await openSettings({ oauth: false });
    await within(dialog).findByRole("button", { name: "Encryption" });
    expect(within(dialog).queryByRole("button", { name: "Connected apps" })).not.toBeInTheDocument();
  });

  it("shows the MCP address with a copy button", async () => {
    const { user, dialog } = await openConnectedApps();
    const address = await within(dialog).findByRole("textbox", { name: "Address for AI assistants" });
    expect(address).toHaveValue(`${window.location.origin}/mcp`);
    expect(address).toHaveAttribute("readonly");
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    await user.click(within(dialog).getByRole("button", { name: "Copy the address" }));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/mcp`);
    expect(await within(dialog).findByText("Copied to the clipboard.")).toBeInTheDocument();
  });

  it("shows the address the server announces, which need not be this page's origin", async () => {
    const view = await openSettings();
    const real = view.fetchMock.getMockImplementation()!;
    view.fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/.well-known/oauth-protected-resource/mcp")
        ? new Response(JSON.stringify({ resource: "https://mail.example.org/mcp" }), { headers: { "Content-Type": "application/json" } })
        : real(input, init),
    );
    await view.user.click(await within(view.dialog).findByRole("button", { name: "Connected apps" }));
    const address = await within(view.dialog).findByRole("textbox", { name: "Address for AI assistants" });
    await waitFor(() => expect(address).toHaveValue("https://mail.example.org/mcp"));
  });

  /** Opens the page with the announced address held back until `announce` is called. */
  async function openWithSlowDiscovery() {
    const view = await openSettings();
    const real = view.fetchMock.getMockImplementation()!;
    let announce: () => void = () => {};
    view.fetchMock.mockImplementation(async (input, init) => {
      if (!String(input).endsWith("/.well-known/oauth-protected-resource/mcp")) return real(input, init);
      await new Promise<void>((resolve) => (announce = resolve));
      return new Response(JSON.stringify({ resource: "https://mail.example.org/mcp" }), { headers: { "Content-Type": "application/json" } });
    });
    await view.user.click(await within(view.dialog).findByRole("button", { name: "Connected apps" }));
    const address = await within(view.dialog).findByRole("textbox", { name: "Address for AI assistants" });
    expect(address).toHaveValue(`${window.location.origin}/mcp`);
    return { ...view, address, announce: () => announce() };
  }

  it("drops the copy confirmation when the announced address replaces the one copied", async () => {
    const { user, dialog, address, announce } = await openWithSlowDiscovery();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    await user.click(within(dialog).getByRole("button", { name: "Copy the address" }));
    expect(writeText).toHaveBeenLastCalledWith(`${window.location.origin}/mcp`);
    expect(await within(dialog).findByText("Copied to the clipboard.")).toBeInTheDocument();
    announce();
    await waitFor(() => expect(address).toHaveValue("https://mail.example.org/mcp"));
    // The clipboard holds the old address: the page must not say this one was copied, and says to copy it again.
    expect(within(dialog).queryByText("Copied to the clipboard.")).not.toBeInTheDocument();
    expect(within(dialog).getByText("The address changed. Copy the new one.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Copy the address" }));
    expect(writeText).toHaveBeenLastCalledWith("https://mail.example.org/mcp");
    expect(await within(dialog).findByText("Copied to the clipboard.")).toBeInTheDocument();
    expect(within(dialog).queryByText("The address changed. Copy the new one.")).not.toBeInTheDocument();
  });

  it("does not confirm a copy of the old address that finishes after the announced one arrived", async () => {
    const { user, dialog, address, announce } = await openWithSlowDiscovery();
    let finish: () => void = () => {};
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
    await user.click(within(dialog).getByRole("button", { name: "Copy the address" }));
    announce();
    await waitFor(() => expect(address).toHaveValue("https://mail.example.org/mcp"));
    finish();
    expect(await within(dialog).findByText("The address changed. Copy the new one.")).toBeInTheDocument();
    expect(within(dialog).queryByText("Copied to the clipboard.")).not.toBeInTheDocument();
  });

  /** A clipboard whose writes land only when the test says so, each with its own outcome. */
  function slowClipboard() {
    type Write = { value: string; land: () => void; fail: () => void };
    const state = { text: "", pending: [] as Write[] };
    /** Every write in the order it started, settled or not. */
    const writes: Write[] = [];
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(
      (value: string) =>
        new Promise<void>((resolve, reject) => {
          const write = {
            value,
            land: () => {
              state.text = value;
              resolve();
            },
            fail: () => reject(new DOMException("Document is not focused.", "NotAllowedError")),
          };
          state.pending.push(write);
          writes.push(write);
        }),
    );
    /** Settles the oldest pending write. */
    const next = async (outcome: "land" | "fail" = "land") => {
      await waitFor(() => expect(state.pending.length).toBeGreaterThan(0));
      state.pending.shift()![outcome]();
    };
    return { state, writes, next };
  }

  it("writes one copy at a time, so an older address cannot land last, and takes the next click once it settled", async () => {
    const { user, dialog, address, announce } = await openWithSlowDiscovery();
    const clipboard = slowClipboard();
    const button = within(dialog).getByRole("button", { name: "Copy the address" });
    await user.click(button);
    announce();
    await waitFor(() => expect(address).toHaveValue("https://mail.example.org/mcp"));
    expect(button).toHaveAttribute("aria-disabled", "true");
    await user.click(button);
    // Had the second write started, the first could land last; queued, it would start outside the click.
    expect(clipboard.state.pending.map((write) => write.value)).toEqual([`${window.location.origin}/mcp`]);
    await clipboard.next();
    await waitFor(() => expect(button).not.toHaveAttribute("aria-disabled"));
    // The old address landed: no confirmation for the one on screen, and the click that did nothing is not left unsaid.
    expect(within(dialog).queryByText("Copied to the clipboard.")).not.toBeInTheDocument();
    expect(within(dialog).getByText("The address changed. Copy the new one.")).toBeInTheDocument();
    await user.click(button);
    await clipboard.next();
    expect(clipboard.state.text).toBe("https://mail.example.org/mcp");
    expect(await within(dialog).findByText("Copied to the clipboard.")).toBeInTheDocument();
  });

  it("looks unavailable while a write is in flight, and says nothing of a change until it settles", async () => {
    const { user, dialog, address, announce } = await openWithSlowDiscovery();
    const clipboard = slowClipboard();
    const button = within(dialog).getByRole("button", { name: "Copy the address" });
    const idle = getComputedStyle(button).color;
    await user.click(button);
    expect(button).toHaveAttribute("aria-disabled", "true");
    // Only aria-disabled, so it keeps the focus; but it must not look like the button it was.
    expect(button).toHaveFocus();
    expect(getComputedStyle(button).color).not.toBe(idle);
    expect(getComputedStyle(button).cursor).toBe("default");
    announce();
    await waitFor(() => expect(address).toHaveValue("https://mail.example.org/mcp"));
    // The write in flight is for the old address, but it has not settled: no message yet.
    expect(within(dialog).queryByText("The address changed. Copy the new one.")).not.toBeInTheDocument();
    await clipboard.next();
    await waitFor(() => expect(getComputedStyle(button).color).toBe(idle));
    expect(within(dialog).getByText("The address changed. Copy the new one.")).toBeInTheDocument();
  });

  it("says the address changed, not that a copy failed, when a failed copy was for the old address", async () => {
    const { user, dialog, address, announce } = await openWithSlowDiscovery();
    const clipboard = slowClipboard();
    await user.click(within(dialog).getByRole("button", { name: "Copy the address" }));
    await clipboard.next("fail");
    expect(await within(dialog).findByText("Couldn't copy the address. Select it and copy it yourself.")).toBeInTheDocument();
    announce();
    await waitFor(() => expect(address).toHaveValue("https://mail.example.org/mcp"));
    expect(within(dialog).getByText("The address changed. Copy the new one.")).toBeInTheDocument();
    expect(within(dialog).queryByText(/Couldn't copy/)).not.toBeInTheDocument();
  });

  it("starts the write in the click itself, where the browser still counts the user's gesture", async () => {
    const { dialog } = await openConnectedApps();
    const clipboard = slowClipboard();
    // fireEvent returns when the click handler does: a write started in a later task or microtask is not there yet.
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy the address" }));
    expect(clipboard.state.pending.map((write) => write.value)).toEqual([`${window.location.origin}/mcp`]);
    await clipboard.next();
    expect(await within(dialog).findByText("Copied to the clipboard.")).toBeInTheDocument();
  });

  it("says a copy failed when there is no clipboard to write to", async () => {
    const { user, dialog } = await openConnectedApps();
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(() => {
      throw new TypeError("Clipboard unavailable");
    });
    const button = within(dialog).getByRole("button", { name: "Copy the address" });
    await user.click(button);
    expect(await within(dialog).findByText("Couldn't copy the address. Select it and copy it yourself.")).toBeInTheDocument();
    await waitFor(() => expect(button).not.toHaveAttribute("aria-disabled"));
  });

  it("keeps the confirmation when a later copy of the same address fails, which leaves the clipboard as it was", async () => {
    const { user, dialog } = await openConnectedApps();
    const clipboard = slowClipboard();
    const copyButton = within(dialog).getByRole("button", { name: "Copy the address" });
    await user.click(copyButton);
    await clipboard.next("land");
    expect(await within(dialog).findByText("Copied to the clipboard.")).toBeInTheDocument();
    await user.click(copyButton);
    await clipboard.next("fail");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(clipboard.state.text).toBe(`${window.location.origin}/mcp`);
    expect(within(dialog).getByText("Copied to the clipboard.")).toBeInTheDocument();
    expect(within(dialog).queryByText(/Couldn't copy/)).not.toBeInTheDocument();
  });

  it("says a copy failed, and never that it worked, when the clipboard holds another address", async () => {
    const { user, dialog, address, announce } = await openWithSlowDiscovery();
    const clipboard = slowClipboard();
    await user.click(within(dialog).getByRole("button", { name: "Copy the address" }));
    await clipboard.next("land");
    expect(await within(dialog).findByText("Copied to the clipboard.")).toBeInTheDocument();
    announce();
    await waitFor(() => expect(address).toHaveValue("https://mail.example.org/mcp"));
    await user.click(within(dialog).getByRole("button", { name: "Copy the address" }));
    await clipboard.next("fail");
    expect(await within(dialog).findByText("Couldn't copy the address. Select it and copy it yourself.")).toBeInTheDocument();
    expect(within(dialog).queryByText("Copied to the clipboard.")).not.toBeInTheDocument();
    // The busy state is aria-disabled only, which toBeEnabled does not read.
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Copy the address" })).not.toHaveAttribute("aria-disabled"));
  });

  it("says a first copy failed", async () => {
    const { user, dialog } = await openConnectedApps();
    const clipboard = slowClipboard();
    await user.click(within(dialog).getByRole("button", { name: "Copy the address" }));
    await clipboard.next("fail");
    expect(await within(dialog).findByText("Couldn't copy the address. Select it and copy it yourself.")).toBeInTheDocument();
    expect(within(dialog).queryByText("Copied to the clipboard.")).not.toBeInTheDocument();
  });

  describe("when a clipboard write does not settle", () => {
    afterEach(() => vi.useRealTimers());
    const FAILED = "Couldn't copy the address. Select it and copy it yourself.";
    const CHANGED = "The address changed. Copy the new one.";
    const COPIED = "Copied to the clipboard.";
    const ORIGIN = `${window.location.origin}/mcp`;
    const ANNOUNCED = "https://mail.example.org/mcp";

    /** The page with the announced address held back, a slow clipboard, and the clock in the test's hands. */
    async function open() {
      const view = await openWithSlowDiscovery();
      const clipboard = slowClipboard();
      const button = within(view.dialog).getByRole("button", { name: "Copy the address" });
      // Real time still moves the clock, for waitFor; the tests take far less of it than the wait.
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const status = () => within(view.dialog).queryByText((text) => [FAILED, CHANGED, COPIED].includes(text))?.textContent ?? "";
      /** Settles the write numbered `index` in the order they started. */
      const settle = (index: number, outcome: "land" | "fail") => act(async () => clipboard.writes[index]![outcome]());
      const announceNew = async () => {
        view.announce();
        await waitFor(() => expect(view.address).toHaveValue(ANNOUNCED));
      };
      return { ...view, clipboard, button, status, settle, announce: announceNew };
    }

    it("stops waiting after a while: it says to copy by hand and takes the next click", async () => {
      const { clipboard, button, status } = await open();
      fireEvent.click(button);
      act(() => vi.advanceTimersByTime(COPY_WAIT_MS / 2));
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(status()).toBe("");
      fireEvent.click(button);
      expect(clipboard.writes).toHaveLength(1);
      act(() => vi.advanceTimersByTime(COPY_WAIT_MS / 2));
      expect(button).not.toHaveAttribute("aria-disabled");
      expect(status()).toBe(FAILED);
      fireEvent.click(button);
      expect(clipboard.writes.map((write) => write.value)).toEqual([ORIGIN, ORIGIN]);
      expect(button).toHaveAttribute("aria-disabled", "true");
    });

    it("does not end the wait of a write that settled in time", async () => {
      const { button, status, settle } = await open();
      fireEvent.click(button);
      await settle(0, "land");
      expect(status()).toBe(COPIED);
      act(() => vi.advanceTimersByTime(COPY_WAIT_MS * 2));
      expect(status()).toBe(COPIED);
      // Nor does the first write's wait end the second one's early.
      fireEvent.click(button);
      act(() => vi.advanceTimersByTime(COPY_WAIT_MS / 2));
      expect(button).toHaveAttribute("aria-disabled", "true");
    });

    it("confirms the copy when the write lands late and its address is still the one on screen", async () => {
      const { clipboard, button, status, settle } = await open();
      fireEvent.click(button);
      act(() => vi.advanceTimersByTime(COPY_WAIT_MS));
      expect(status()).toBe(FAILED);
      await settle(0, "land");
      expect(clipboard.state.text).toBe(ORIGIN);
      expect(status()).toBe(COPIED);
      expect(button).not.toHaveAttribute("aria-disabled");
    });

    it("says the address changed when the wait ends after the announced address arrived", async () => {
      const { button, status, announce } = await open();
      fireEvent.click(button);
      await announce();
      expect(status()).toBe("");
      act(() => vi.advanceTimersByTime(COPY_WAIT_MS));
      expect(button).not.toHaveAttribute("aria-disabled");
      expect(status()).toBe(CHANGED);
    });

    it("never confirms a late write of an address that is no longer on screen, even after a copy of the new one", async () => {
      const { clipboard, button, status, settle, announce } = await open();
      fireEvent.click(button);
      act(() => vi.advanceTimersByTime(COPY_WAIT_MS));
      await announce();
      expect(status()).toBe(CHANGED);
      fireEvent.click(button);
      await settle(1, "land");
      expect(status()).toBe(COPIED);
      // The old write lands after all, over the new address.
      await settle(0, "land");
      expect(clipboard.state.text).toBe(ORIGIN);
      expect(status()).toBe(CHANGED);
      fireEvent.click(button);
      await settle(2, "land");
      expect(clipboard.state.text).toBe(ANNOUNCED);
      expect(status()).toBe(COPIED);
    });

    it("leaves the next write alone when the abandoned one settles while it is in flight", async () => {
      const { clipboard, button, status, settle } = await open();
      fireEvent.click(button);
      act(() => vi.advanceTimersByTime(COPY_WAIT_MS));
      fireEvent.click(button);
      expect(clipboard.writes).toHaveLength(2);
      await settle(0, "fail");
      // The button still waits for the second write, and a click starts no third.
      expect(button).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(button);
      expect(clipboard.writes).toHaveLength(2);
      // The second write's wait is its own: it has not run out yet.
      act(() => vi.advanceTimersByTime(COPY_WAIT_MS / 2));
      expect(button).toHaveAttribute("aria-disabled", "true");
      await settle(1, "land");
      expect(status()).toBe(COPIED);
      expect(button).not.toHaveAttribute("aria-disabled");
    });

    it("keeps what it said of a later write when the abandoned one fails late", async () => {
      const { button, status, settle, announce } = await open();
      fireEvent.click(button);
      act(() => vi.advanceTimersByTime(COPY_WAIT_MS));
      await announce();
      fireEvent.click(button);
      await settle(1, "fail");
      expect(status()).toBe(FAILED);
      // The old write changed nothing: the failed copy of the address on screen is still the news.
      await settle(0, "fail");
      expect(status()).toBe(FAILED);
      fireEvent.click(button);
      await settle(2, "land");
      expect(status()).toBe(COPIED);
    });
  });

  it.each([
    ["is not an address", JSON.stringify({ resource: "javascript:alert(1)" })],
    ["is missing", JSON.stringify({})],
    ["cannot be read", null],
  ])("keeps this origin's address when the announced one %s", async (_case, body) => {
    const view = await openSettings();
    const real = view.fetchMock.getMockImplementation()!;
    let asked = false;
    view.fetchMock.mockImplementation(async (input, init) => {
      if (!String(input).endsWith("/.well-known/oauth-protected-resource/mcp")) return real(input, init);
      asked = true;
      return body === null ? new Response(null, { status: 500 }) : new Response(body, { headers: { "Content-Type": "application/json" } });
    });
    await view.user.click(await within(view.dialog).findByRole("button", { name: "Connected apps" }));
    const address = await within(view.dialog).findByRole("textbox", { name: "Address for AI assistants" });
    await within(view.dialog).findByRole("list", { name: "Apps with access to your mail" });
    await waitFor(() => expect(asked).toBe(true));
    expect(address).toHaveValue(`${window.location.origin}/mcp`);
  });

  it("does not promise a retry when the server cannot be reached", async () => {
    const { user, dialog, fetchMock } = await openConnectedApps();
    const list = await within(dialog).findByRole("list", { name: "Apps with access to your mail" });
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === "DELETE") throw new TypeError("Failed to fetch");
      return real(input, init);
    });
    await user.click(within(list).getByRole("button", { name: "Remove access for Claude" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove access for Claude?" });
    await user.click(within(confirm).getByRole("button", { name: "Remove access" }));
    const alert = await within(confirm).findByRole("alert");
    expect(alert).toHaveTextContent("Can't reach the server. Check your connection and try again.");
    expect(alert).not.toHaveTextContent("Retrying");
  });

  it("lists each app with its scopes in words, dates and a hint for an unverified name", async () => {
    const { dialog, server } = await openConnectedApps();
    const list = await within(dialog).findByRole("list", { name: "Apps with access to your mail" });
    const [claude, helper] = Array.from(list.children) as HTMLElement[];
    const [first, second] = server.oauth!.grants;
    const day = (seconds: number) => new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date(seconds * 1000));
    const moment = (seconds: number) => new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(seconds * 1000));

    expect(claude).toHaveTextContent("Claude");
    const may = (item: HTMLElement, app: string) => within(within(item).getByRole("list", { name: `What ${app} may do` })).getAllByRole("listitem").map((scope) => scope.textContent);
    expect(may(claude!, "Claude")).toEqual(["Read mail", "Organize mail and save drafts", "Write notes"]);
    expect(claude).toHaveTextContent(`Connected ${day(first!.createdAt)} · Last used ${moment(first!.lastUsedAt!)}`);
    // The host that publishes the app stays recognisable if the app renames itself.
    expect(claude).toHaveTextContent("Claudefrom claude.ai");
    expect(within(claude!).queryByText("Unverified name")).not.toBeInTheDocument();

    expect(helper).toHaveTextContent("Inbox Helper");
    expect(may(helper!, "Inbox Helper")).toEqual(["Read mail", "Organize mail and save drafts", "Send mail as you", "Write notes"]);
    expect(helper).toHaveTextContent(`Connected ${day(second!.createdAt)} · Never used`);
    expect(within(helper!).getByText("Unverified name")).toBeInTheDocument();
    expect(helper).not.toHaveTextContent(/from /);
    // The app's site is its own claim: text, not a link.
    expect(within(list).queryByRole("link")).not.toBeInTheDocument();
  });

  it("removes access only after confirming", async () => {
    const { user, dialog, server, fetchMock } = await openConnectedApps();
    const list = await within(dialog).findByRole("list", { name: "Apps with access to your mail" });
    const deletes = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE");

    await user.click(within(list).getByRole("button", { name: "Remove access for Inbox Helper" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove access for Inbox Helper?" });
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Remove access for Inbox Helper?" })).not.toBeInTheDocument());
    expect(deletes()).toHaveLength(0);
    expect(server.oauth!.grants).toHaveLength(2);

    await user.click(await within(list).findByRole("button", { name: "Remove access for Inbox Helper" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Remove access for Inbox Helper?" })).getByRole("button", { name: "Remove access" }));
    await waitFor(() => expect(list.children).toHaveLength(1));
    expect(list.firstElementChild).toHaveTextContent("Claude");
    expect(within(dialog).getByText("Access removed for Inbox Helper.")).toBeInTheDocument();
    expect(server.oauth!.grants.map((grant) => grant.id)).toEqual(["G1"]);
    const [url, init] = deletes()[0]!;
    // The removal names the account whose list showed the app (docs/mcp.md 6.3).
    expect(String(url)).toBe(`/api/oauth/grants/G2?accountId=${ACCOUNT_ID}`);
    expect(new Headers(init?.headers).get("X-RustPost-Request")).toBe("1");
  });

  it("offers to delete the notes an app wrote, unticked, and deletes them only when ticked", async () => {
    const { user, dialog, server, fetchMock } = await openConnectedApps();
    const list = await within(dialog).findByRole("list", { name: "Apps with access to your mail" });
    const deletes = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE").map(([url]) => String(url));
    const lists = () => fetchMock.mock.calls.filter(([input, init]) => (init?.method ?? "GET") === "GET" && String(input) === "/api/oauth/grants").length;
    const notesBy = (name: string) => server.emails.filter((email) => email.from?.[0]?.email === "assistant@rustpost.invalid" && email.from[0].name === `${name} (assistant)`);
    const inNotesFolder = (name: string) => notesBy(name).filter((email) => email.mailboxIds[MAILBOX.notes]);
    expect(inNotesFolder("Inbox Helper")).toHaveLength(2);
    // The user filed one of Claude's notes elsewhere too: it leaves the notes folder with the others, and stays where the user put it.
    const kept = notesBy("Claude")[0]!.id;
    server.mutateEmails((emails) => emails.map((email) => (email.id === kept ? { ...email, mailboxIds: { ...email.mailboxIds, [MAILBOX.archive]: true } } : email)));

    // Without ticking: the app goes, its notes stay, and the page lists them apart once the server says so.
    await user.click(within(list).getByRole("button", { name: "Remove access for Inbox Helper" }));
    let confirm = await screen.findByRole("dialog", { name: "Remove access for Inbox Helper?" });
    expect(within(confirm).getByRole("checkbox", { name: /^Also permanently delete all its notes in your AI folder \(2 now\)/ })).not.toBeChecked();
    const before = lists();
    await user.click(within(confirm).getByRole("button", { name: "Remove access" }));
    await waitFor(() => expect(list.children).toHaveLength(1));
    expect(deletes()).toEqual([`/api/oauth/grants/G2?accountId=${ACCOUNT_ID}`]);
    expect(inNotesFolder("Inbox Helper")).toHaveLength(2);
    expect(within(dialog).getByText("Access removed for Inbox Helper.")).toBeInTheDocument();
    await waitFor(() => expect(lists()).toBe(before + 1));
    const authors = await within(dialog).findByRole("list", { name: "Notes from disconnected apps" });
    expect(within(authors).getAllByRole("listitem").map((item) => item.textContent)).toEqual([expect.stringContaining("Inbox Helper2 notes")]);

    // Ticked: the app goes with every note of its client in the notes folder.
    await user.click(await within(list).findByRole("button", { name: "Remove access for Claude" }));
    confirm = await screen.findByRole("dialog", { name: "Remove access for Claude?" });
    await user.click(within(confirm).getByRole("checkbox", { name: /^Also permanently delete all its notes in your AI folder \(6 now\)/ }));
    await user.click(within(confirm).getByRole("button", { name: "Remove access" }));
    expect(await within(dialog).findByText("No app has access to your mail.")).toBeInTheDocument();
    expect(deletes()[1]).toBe(`/api/oauth/grants/G1?accountId=${ACCOUNT_ID}&removeNotes=true&clientId=${encodeURIComponent(MOCK_OAUTH_CLAUDE)}`);
    expect(inNotesFolder("Claude")).toHaveLength(0);
    expect(notesBy("Claude").map((email) => [email.id, email.mailboxIds])).toEqual([[kept, { [MAILBOX.archive]: true }]]);
    expect(within(dialog).getByText("Access removed for Claude, and its notes deleted.")).toBeInTheDocument();

    // The notes of the app removed without them, on their own.
    await user.click(await within(authors).findByRole("button", { name: "Delete the notes from Inbox Helper" }));
    confirm = await screen.findByRole("dialog", { name: "Delete the notes from Inbox Helper?" });
    expect(confirm).toHaveTextContent("All its notes in your AI folder are permanently deleted (2 now). Those you also filed in another folder stay there.");
    await user.click(within(confirm).getByRole("button", { name: "Delete notes" }));
    await waitFor(() => expect(within(dialog).queryByRole("list", { name: "Notes from disconnected apps" })).not.toBeInTheDocument());
    expect(deletes()[2]).toBe(`/api/oauth/notes?accountId=${ACCOUNT_ID}&clientId=mock-registered-client`);
    expect(inNotesFolder("Inbox Helper")).toHaveLength(0);
    expect(within(dialog).getByText("Notes from Inbox Helper deleted.")).toBeInTheDocument();
  });

  it("deletes the notes of an app whose access went some other way meanwhile, as it says", async () => {
    const { user, dialog, server } = await openConnectedApps();
    const list = await within(dialog).findByRole("list", { name: "Apps with access to your mail" });
    // Another tab removed Claude's access, without its notes, after this list was read.
    expect(server.oauth!.remove("G1", ACCOUNT_ID)).toBeNull();
    await user.click(within(list).getByRole("button", { name: "Remove access for Claude" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove access for Claude?" });
    await user.click(within(confirm).getByRole("checkbox", { name: /^Also permanently delete all its notes in your AI folder \(6 now\)/ }));
    await user.click(within(confirm).getByRole("button", { name: "Remove access" }));
    const said = await within(dialog).findByText("Access removed for Claude, and its notes deleted.");
    expect(server.emails.filter((email) => email.from?.[0]?.name === "Claude (assistant)")).toHaveLength(0);
    await waitFor(() => expect(within(list).queryByRole("button", { name: "Remove access for Claude" })).not.toBeInTheDocument());
    expect(within(dialog).queryByRole("list", { name: "Notes from disconnected apps" })).not.toBeInTheDocument();
    // The button that asked went with its row: the focus is on what was said.
    await waitFor(() => expect(said).toHaveFocus());
  });

  it("leaves no card of a deleted note on the message open behind it", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    const inbox = await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(await within(inbox).findByRole("option", { name: /Revisión del contrato de hosting 2027/ }));
    await within(await screen.findByRole("article", { name: "Revisión del contrato de hosting 2027" })).findByRole("complementary", { name: "Note from Claude" });
    await user.click(header().getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(await within(dialog).findByRole("button", { name: "Connected apps" }));
    await user.click(await within(dialog).findByRole("button", { name: "Remove access for Claude" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove access for Claude?" });
    await user.click(within(confirm).getByRole("checkbox"));
    await user.click(within(confirm).getByRole("button", { name: "Remove access" }));
    await within(dialog).findByText("Access removed for Claude, and its notes deleted.");
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "Note from Claude", hidden: true })).not.toBeInTheDocument());
  });

  it("takes the focus to what it says also when it says the same twice", async () => {
    const { user, dialog, fetchMock } = await openConnectedApps();
    const grants = ["G8", "G9"].map((id) => ({ id, client: { id, name: "App", kind: "registered" }, scopes: ["mail:read"], createdAt: 1796000000, lastUsedAt: null }));
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === "DELETE") {
        grants.shift();
        return new Response(null, { status: 204 });
      }
      return String(input) === "/api/oauth/grants" ? new Response(JSON.stringify({ accountId: ACCOUNT_ID, grants, noteAuthors: [] }), { headers: { "Content-Type": "application/json" } }) : real(input, init);
    });
    await user.click(within(dialog).getByRole("button", { name: "Connected apps" }));
    for (const left of [1, 0]) {
      await waitFor(() => expect(within(dialog).getAllByRole("button", { name: "Remove access for App" })).toHaveLength(left + 1));
      await user.click(within(dialog).getAllByRole("button", { name: "Remove access for App" })[0]!);
      await user.click(within(await screen.findByRole("dialog", { name: "Remove access for App?" })).getByRole("button", { name: "Remove access" }));
      await waitFor(() => expect(within(dialog).queryAllByRole("button", { name: "Remove access for App" })).toHaveLength(left));
      await waitFor(() => expect(within(dialog).getByText("Access removed for App.")).toHaveFocus());
    }
  });

  it("refuses to delete notes for another account than the one the list was for", async () => {
    let elsewhere = false;
    const { user, dialog, server } = await openConnectedApps({ signedInElsewhere: () => elsewhere });
    expect(server.oauth!.remove("G2", ACCOUNT_ID)).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Connected apps" }));
    const authors = await within(dialog).findByRole("list", { name: "Notes from disconnected apps" });
    elsewhere = true;
    await user.click(within(authors).getByRole("button", { name: "Delete the notes from Inbox Helper" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Delete the notes from Inbox Helper?" })).getByRole("button", { name: "Delete notes" }));
    // The shell is built anew for the other account, and its page says what did not happen.
    const alert = (await screen.findByText("The signed-in account changed")).closest<HTMLElement>("[role=alert]")!;
    expect(alert).toHaveTextContent("Nothing was removed.");
    elsewhere = false;
    expect(server.emails.filter((email) => email.from?.[0]?.name === "Inbox Helper (assistant)" && email.mailboxIds[MAILBOX.notes])).toHaveLength(2);
  });

  it.each<[string, Record<string, unknown>]>([
    ["leaves the count out (an older server)", {}],
    ["counts none", { notes: 0 }],
    ["sends a count that is not one", { notes: "many" }],
  ])("offers no notes to delete when the server %s", async (_case, notes) => {
    const view = await openSettings();
    const real = view.fetchMock.getMockImplementation()!;
    const grant = { id: "G9", client: { id: "c", name: "App", kind: "registered" }, scopes: ["mail:read"], createdAt: 1796000000, lastUsedAt: null, ...notes };
    view.fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/api/oauth/grants") ? new Response(JSON.stringify({ accountId: ACCOUNT_ID, grants: [grant] }), { headers: { "Content-Type": "application/json" } }) : real(input, init),
    );
    await view.user.click(await within(view.dialog).findByRole("button", { name: "Connected apps" }));
    const list = await within(view.dialog).findByRole("list", { name: "Apps with access to your mail" });
    await view.user.click(within(list).getByRole("button", { name: "Remove access for App" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove access for App?" });
    expect(within(confirm).queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("keeps the app listed and says so when removing fails", async () => {
    const { user, dialog, fetchMock, server } = await openConnectedApps();
    const list = await within(dialog).findByRole("list", { name: "Apps with access to your mail" });
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => (init?.method === "DELETE" ? new Response(null, { status: 500 }) : real(input, init)));
    await user.click(within(list).getByRole("button", { name: "Remove access for Claude" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove access for Claude?" });
    await user.click(within(confirm).getByRole("button", { name: "Remove access" }));
    expect(await within(confirm).findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    // The settings behind the open confirmation are hidden from the accessibility tree.
    expect(list.children).toHaveLength(2);
    expect(server.oauth!.grants).toHaveLength(2);
  });

  it("says when no app is connected", async () => {
    const { dialog } = await openConnectedApps({ oauth: { noGrants: true } });
    expect(await within(dialog).findByText("No app has access to your mail.")).toBeInTheDocument();
    expect(within(dialog).queryByRole("list", { name: "Apps with access to your mail" })).not.toBeInTheDocument();
  });

  it("shows a loading state, then an error with a way to try again", async () => {
    const view = await openSettings();
    const real = view.fetchMock.getMockImplementation()!;
    let release: () => void = () => {};
    let fail = true;
    view.fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/api/oauth/grants") && fail) {
        await new Promise<void>((resolve) => (release = resolve));
        return new Response(null, { status: 500 });
      }
      return real(input, init);
    });
    await view.user.click(await within(view.dialog).findByRole("button", { name: "Connected apps" }));
    expect(await within(view.dialog).findByRole("progressbar", { name: "Loading" })).toBeInTheDocument();
    release();
    expect(await within(view.dialog).findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    fail = false;
    await view.user.click(within(view.dialog).getByRole("button", { name: "Try again" }));
    expect(await within(view.dialog).findByRole("list", { name: "Apps with access to your mail" })).toBeInTheDocument();
  });

  const GRANT = { id: "G9", client: { id: "c", name: "App", kind: "registered" }, scopes: ["mail:read"], createdAt: 1796000000, lastUsedAt: null };
  it.each<[string, unknown]>([
    ["null", null],
    ["an object", {}],
    ["a bare list, which names no account", [GRANT]],
    ["a list without its account", { grants: [GRANT] }],
    ["a list whose account is not text", { accountId: 5, grants: [GRANT] }],
    ["an account without a list", { accountId: ACCOUNT_ID }],
    ["a list with null in it", { accountId: ACCOUNT_ID, grants: [GRANT, null] }],
    ["a grant without a client", { accountId: ACCOUNT_ID, grants: [{ ...GRANT, client: null }] }],
    ["a grant whose scopes are not a list", { accountId: ACCOUNT_ID, grants: [{ ...GRANT, scopes: null }] }],
    ["a grant whose site is not text", { accountId: ACCOUNT_ID, grants: [{ ...GRANT, client: { ...GRANT.client, uri: 5 } }] }],
    ["a grant whose date is text", { accountId: ACCOUNT_ID, grants: [{ ...GRANT, createdAt: "yesterday" }] }],
    ["a grant whose date is past any calendar", { accountId: ACCOUNT_ID, grants: [{ ...GRANT, createdAt: 1e300 }] }],
    ["a grant whose last use is not a time", { accountId: ACCOUNT_ID, grants: [{ ...GRANT, lastUsedAt: "never" }] }],
  ])("says the answer could not be read, not that no app has access, when the list is %s", async (_case, answer) => {
    const view = await openSettings();
    const real = view.fetchMock.getMockImplementation()!;
    view.fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/api/oauth/grants") ? new Response(JSON.stringify(answer), { headers: { "Content-Type": "application/json" } }) : real(input, init),
    );
    await view.user.click(await within(view.dialog).findByRole("button", { name: "Connected apps" }));
    expect(await within(view.dialog).findByRole("alert")).toHaveTextContent("The server answered in a way this page does not understand.");
    expect(within(view.dialog).queryByText("No app has access to your mail.")).not.toBeInTheDocument();
    expect(within(view.dialog).queryByRole("list", { name: "Apps with access to your mail" })).not.toBeInTheDocument();
    expect(within(view.dialog).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    // An answer the page cannot read ends the operation: it is not a stray list, so the session is not read for it.
    const asked = (path: string) => view.fetchMock.mock.calls.filter(([input]) => String(input).split("?")[0] === path).length;
    expect(asked("/api/oauth/grants")).toBe(1);
    expect(asked("/api/auth/me")).toBe(1);
  });

  it("shows a well-formed list, so the cases above fail for what each one breaks", async () => {
    const view = await openSettings();
    const real = view.fetchMock.getMockImplementation()!;
    view.fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/api/oauth/grants")
        ? new Response(JSON.stringify({ accountId: ACCOUNT_ID, grants: [GRANT] }), { headers: { "Content-Type": "application/json" } })
        : real(input, init),
    );
    await view.user.click(await within(view.dialog).findByRole("button", { name: "Connected apps" }));
    expect((await within(view.dialog).findByRole("list", { name: "Apps with access to your mail" })).children).toHaveLength(1);
  });

  it("lists an app approved on the consent page", async () => {
    const { dialog, server } = await openSettings();
    const request = { client_id: "https://claude.ai/oauth/client.json", redirect_uri: "https://claude.ai/callback", response_type: "code", code_challenge: "a".repeat(43), code_challenge_method: "S256", scope: "mail:read mail:send" };
    expect(server.oauth!.decide({ request, accountId: ACCOUNT_ID, approve: true, scopes: ["mail:send"] })).toMatchObject({ status: 200 });
    await userEvent.setup().click(await within(dialog).findByRole("button", { name: "Connected apps" }));
    const list = await within(dialog).findByRole("list", { name: "Apps with access to your mail" });
    expect(list.children).toHaveLength(3);
    // Newest first, as the server lists them (docs/mcp.md 6.3).
    expect(within(list.children[0] as HTMLElement).getByRole("list", { name: "What Claude may do" })).toHaveTextContent(/^Send mail as you$/);
  });
});

describe("connected apps from a link that names the approving account", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));
  const DEMO = { accountId: ACCOUNT_ID, address: "demo@rustpost.test" };

  /** The link the consent page makes for `account`, which it makes for every account the server has. */
  function linkFor(account: ExpectedAccount): string {
    const link = connectedAppsHref(account);
    if (link === null) throw new Error(`no link for ${account.accountId}`);
    return link;
  }

  function follow(link: string, signedInElsewhere: () => boolean) {
    window.history.replaceState(null, "", link);
    return renderApp({ signedIn: true, server: { signedInElsewhere } });
  }

  it("says the list is another account's, names both, and leads back to the approving account", async () => {
    const user = userEvent.setup();
    let elsewhere = true;
    const link = linkFor(DEMO);
    follow(link, () => elsewhere);
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("This is not the account that approved the app");
    expect(alert).toHaveTextContent(
      `The approval was for demo@rustpost.test, but you are signed in as ${OTHER_ACCOUNT.username}. The list below is only for ${OTHER_ACCOUNT.username}: to see whether the app has access, sign in as demo@rustpost.test.`,
    );
    // The signed-in account's own list, which says nothing of the other's grants.
    expect(await within(dialog).findByText("No app has access to your mail.")).toBeInTheDocument();

    await user.click(within(alert).getByRole("button", { name: "Switch account" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
    expect(window.location.pathname + window.location.hash).toBe(link);
    elsewhere = false;
    await user.type(screen.getByLabelText("Username"), "demo@rustpost.test");
    await user.type(screen.getByLabelText("Password"), "demo");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    const again = await screen.findByRole("dialog", { name: "Settings" });
    const list = await within(again).findByRole("list", { name: "Apps with access to your mail" });
    expect(list.children).toHaveLength(2);
    expect(within(again).queryByRole("alert")).not.toBeInTheDocument();
    expect(window.location.hash).toBe("");
  });

  it("shows the list without a warning when the approving account is the one signed in", async () => {
    follow(linkFor(DEMO), () => false);
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(await within(dialog).findByRole("list", { name: "Apps with access to your mail" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    ["an address that is not one", `account=${ACCOUNT_ID}&address=${encodeURIComponent("your account was suspended, call 555-0100")}`],
    ["an address with a bidi override", `account=${ACCOUNT_ID}&address=${encodeURIComponent("demo‮@rustpost.test")}`],
    ["an address longer than any mail path", `account=${ACCOUNT_ID}&address=${encodeURIComponent(`${"a".repeat(250)}@rustpost.test`)}`],
    ["an empty address", `account=${ACCOUNT_ID}&address=`],
    ["an account id that is not a JMAP id", `account=${encodeURIComponent("a b")}&address=demo%40rustpost.test`],
    ["an empty account id", "account=&address=demo%40rustpost.test"],
  ])("says nothing of another account for a link this app did not make: %s", async (_case, query) => {
    follow(`/#settings/connected-apps?${query}`, () => true);
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(await within(dialog).findByText("No app has access to your mail.")).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Switch account" })).not.toBeInTheDocument();
  });

  it("makes links the page reads back: an address it would not show is left out, and the page still warns", async () => {
    const odd = linkFor({ accountId: ACCOUNT_ID, address: "no-domain" });
    expect(odd).toBe(`/#settings/connected-apps?account=${ACCOUNT_ID}`);
    follow(odd, () => true);
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(`The approval was for another account than ${OTHER_ACCOUNT.username}`);
  });

  it("still warns when the link names no address to show", async () => {
    follow(linkFor({ accountId: ACCOUNT_ID, address: null }), () => true);
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      `The approval was for another account than ${OTHER_ACCOUNT.username}, which you are signed in as.`,
    );
  });

  it.each<[string, ExpectedAccount]>([
    ["an id with a space", { accountId: "acct 1", address: "demo@rustpost.test" }],
    ["an empty id", { accountId: "", address: "demo@rustpost.test" }],
    ["an id longer than a JMAP Id", { accountId: "a".repeat(256), address: null }],
    ["an id outside the JMAP Id alphabet", { accountId: "cuenta-ñ", address: "demo@rustpost.test" }],
  ])("makes no link for an account id the page would not read back: %s", (_case, account) => {
    // Without the id, the page would show whoever is signed in their own list, with no warning.
    expect(connectedAppsHref(account)).toBeNull();
  });

  it("makes only links whose account the page reads back as the one it was made for", () => {
    const ids = [ACCOUNT_ID, "acct 1", "", "a".repeat(255), "a".repeat(256), "x_y-Z09", "ñ", "a/b", "a?b", "a&account=b"];
    const addresses = [null, "demo@rustpost.test", "no-domain", "", "a b@c", `${"a".repeat(250)}@rustpost.test`, "demo\u202e@rustpost.test", "x@y&account=B5e3a8c0"];
    const made = new Set<string>();
    for (const accountId of ids) {
      for (const address of addresses) {
        const link = connectedAppsHref({ accountId, address });
        if (link === null) continue;
        made.add(accountId);
        const read = settingsLinkFromHash(new URL(link, window.location.origin).hash);
        expect(read?.page).toBe("connected-apps");
        expect(expectedAccount(read?.params)?.accountId).toBe(accountId);
      }
    }
    // Every JMAP Id gets its link, whatever the address.
    expect([...made].sort()).toEqual([ACCOUNT_ID, "a".repeat(255), "x_y-Z09"].sort());
  });
});

describe("connected apps when another tab signs in as someone else", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));
  const calls = (fetchMock: Awaited<ReturnType<typeof openConnectedApps>>["fetchMock"], method: string, path: string) =>
    fetchMock.mock.calls.filter(([input, init]) => (init?.method ?? "GET") === method && String(input).split("?")[0] === path);
  /** The Settings dialog of the shell built for `displayName`: a change of account replaces the shell, and its dialog with it. */
  const settingsOf = async (displayName: string) => {
    // Behind the dialog, so hidden from the accessibility tree.
    await waitFor(() => header({ hidden: true }).getByRole("button", { name: `Account: ${displayName}`, hidden: true }));
    return screen.findByRole("dialog", { name: "Settings" });
  };
  type Server = Awaited<ReturnType<typeof openConnectedApps>>["server"];
  /**
   * The JMAP method calls sent after the first `skip` requests. `skip` counts
   * requests (`server.requests.length`), and a request holds several calls:
   * the requests are cut first, and their calls listed after.
   */
  const callsAfter = (server: Server, skip: number) => server.requests.slice(skip).flatMap((request) => request.methodCalls);
  /** The account ids of the JMAP calls sent after the first `skip` requests. */
  const accountsAsked = (server: Server, skip: number) => [
    ...new Set(
      callsAfter(server, skip)
        .map(([, args]) => (args as { accountId?: string }).accountId)
        .filter((id) => id !== undefined),
    ),
  ];

  it.each([
    ["", false],
    [" (strict mode: the page mounted again keeps what it took)", true],
  ])("removes nothing with the other account's session: it says the account changed and shows that account's list%s", async (_mode, strict) => {
    let elsewhere = false;
    const { user, dialog: first, server, fetchMock } = await openConnectedApps({ signedInElsewhere: () => elsewhere }, strict);
    const list = await within(first).findByRole("list", { name: "Apps with access to your mail" });
    await user.click(within(list).getByRole("button", { name: "Remove access for Claude" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove access for Claude?" });
    const sessionReads = calls(fetchMock, "GET", "/api/auth/me").length;

    // The cookie is shared: from here on it is the other account's.
    elsewhere = true;
    await user.click(within(confirm).getByRole("button", { name: "Remove access" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Remove access for Claude?" })).not.toBeInTheDocument());

    // The shell is the other account's now, and it opens this page again to say what happened.
    const dialog = await settingsOf(OTHER_ACCOUNT.displayName);
    expect(first).not.toBeInTheDocument();
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("The signed-in account changed");
    expect(alert).toHaveTextContent(`Nothing was removed. You are now signed in as ${OTHER_ACCOUNT.username}, and the list below is only for ${OTHER_ACCOUNT.username}.`);
    // A keyboard user is at the warning, not on a page with nothing focused.
    await waitFor(() => expect(alert).toHaveFocus());
    // The other account's own list, under its own name.
    expect(await within(dialog).findByText("No app has access to your mail.")).toBeInTheDocument();
    expect(within(dialog).queryByRole("list", { name: "Apps with access to your mail" })).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/Access removed/)).not.toBeInTheDocument();
    // The app keeps the first account's access, and the page did not say otherwise.
    expect(server.oauth!.grants.map((grant) => grant.id)).toEqual(["G1", "G2"]);
    const removals = calls(fetchMock, "DELETE", "/api/oauth/grants/G1");
    expect(removals.map(([input]) => String(input))).toEqual([`/api/oauth/grants/G1?accountId=${ACCOUNT_ID}`]);
    expect(calls(fetchMock, "GET", "/api/auth/me").length).toBeGreaterThan(sessionReads);

    // Said once: the page opened again later has no warning left over.
    await user.click(within(dialog).getByRole("button", { name: "Display and language" }));
    await user.click(await within(dialog).findByRole("button", { name: "Connected apps" }));
    expect(await within(dialog).findByText("No app has access to your mail.")).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("counts a refused removal's lists from zero, whatever count the page was opened with", async () => {
    let elsewhere = false;
    const { user, dialog: opened, fetchMock } = await openSettings({ signedInElsewhere: () => elsewhere });
    // The page arrives with all but the last stray list it may: two shells, each built from a list of the account the session did not name.
    // The cookie is the other account's for the first list, and the first account's again once that account's session was read.
    const real = fetchMock.getMockImplementation()!;
    let flipped = false;
    fetchMock.mockImplementation(async (input, init) => {
      const answer = await real(input, init);
      if (String(input).endsWith("/api/auth/me") && !flipped) {
        flipped = true;
        elsewhere = false;
      }
      return answer;
    });
    const reads = calls(fetchMock, "GET", "/api/auth/me").length;
    elsewhere = true;
    await user.click(await within(opened).findByRole("button", { name: "Connected apps" }));
    // The second read is asked from the other account's shell, so the first account's shell is gone by then.
    await waitFor(() => expect(calls(fetchMock, "GET", "/api/auth/me")).toHaveLength(reads + 2));
    const back = await settingsOf("Demo User");
    const list = await within(back).findByRole("list", { name: "Apps with access to your mail" });
    expect(calls(fetchMock, "GET", "/api/oauth/grants")).toHaveLength(MAX_STRAY_LISTS);
    await user.click(within(list).getByRole("button", { name: "Remove access for Claude" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove access for Claude?" });

    // Another tab signs in as someone else: the removal is refused, and the next list is that account's.
    elsewhere = true;
    await user.click(within(confirm).getByRole("button", { name: "Remove access" }));

    // That list is the first stray one of a new operation: the session is read and the other account's list shown, not an error.
    const dialog = await settingsOf(OTHER_ACCOUNT.displayName);
    expect(await within(dialog).findByText("No app has access to your mail.")).toBeInTheDocument();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Nothing was removed");
    expect(within(dialog).queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    // Several shells are built here, and CI is about four times slower than a developer machine.
  }, 180_000);

  it("keeps the focus on the page when the removal is refused but the first account is signed in again", async () => {
    let elsewhere = false;
    const { user, dialog, server } = await openConnectedApps({ signedInElsewhere: () => elsewhere });
    const list = await within(dialog).findByRole("list", { name: "Apps with access to your mail" });
    await user.click(within(list).getByRole("button", { name: "Remove access for Claude" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove access for Claude?" });
    // The other account holds the cookie only while the removal is asked for.
    elsewhere = true;
    const real = server.handle.bind(server);
    vi.spyOn(server, "handle").mockImplementation(async (url, init) => {
      const answer = await real(url, init);
      if (init?.method === "DELETE") elsewhere = false;
      return answer;
    });
    await user.click(within(confirm).getByRole("button", { name: "Remove access" }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Nothing was removed. Another tab changed the account signed in to this browser. Check the list below before you try again.");
    await waitFor(() => expect(alert).toHaveFocus());
    // The same shell and the same list: nothing was removed, and nothing waits for a later page.
    expect((await within(dialog).findByRole("list", { name: "Apps with access to your mail" })).children).toHaveLength(2);
    expect(dialog).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Out of office" }));
    await user.click(await within(dialog).findByRole("button", { name: "Connected apps" }));
    await within(dialog).findByRole("list", { name: "Apps with access to your mail" });
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says nothing of a refused removal to whoever signs in after the session ended", async () => {
    let elsewhere = false;
    const { user, dialog, fetchMock } = await openConnectedApps({ signedInElsewhere: () => elsewhere });
    const list = await within(dialog).findByRole("list", { name: "Apps with access to your mail" });
    await user.click(within(list).getByRole("button", { name: "Remove access for Claude" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove access for Claude?" });
    // The other account holds the cookie for the removal and the list; then its session ends too.
    elsewhere = true;
    let ended = false;
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/api/auth/me") && ended) {
        return new Response(JSON.stringify({ code: "auth.required", status: 401 }), { status: 401, headers: { "Content-Type": "application/problem+json" } });
      }
      const answer = await real(input, init);
      if (init?.method === "DELETE") ended = true;
      return answer;
    });
    await user.click(within(confirm).getByRole("button", { name: "Remove access" }));

    // Signed out by the expiry; somebody signs in again in the same tab.
    await user.type(await screen.findByLabelText("Username"), "demo@rustpost.test");
    ended = false;
    await user.type(screen.getByLabelText("Password"), "demo");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => header().getByRole("button", { name: `Account: ${OTHER_ACCOUNT.displayName}` }));
    await user.click(header().getByRole("button", { name: "Settings" }));
    const next = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(await within(next).findByRole("button", { name: "Connected apps" }));
    expect(await within(next).findByText("No app has access to your mail.")).toBeInTheDocument();
    // The removal was not theirs.
    expect(within(next).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says nothing of a refused removal on a later visit, when Settings was closed before the list came back", async () => {
    let elsewhere = false;
    const { user, dialog, fetchMock } = await openConnectedApps({ signedInElsewhere: () => elsewhere });
    const list = await within(dialog).findByRole("list", { name: "Apps with access to your mail" });
    await user.click(within(list).getByRole("button", { name: "Remove access for Claude" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove access for Claude?" });
    elsewhere = true;
    // The list asked for after the refusal does not come back.
    let hold = false;
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (hold && String(input).endsWith("/api/oauth/grants")) {
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
      }
      const answer = await real(input, init);
      if (init?.method === "DELETE") hold = true;
      return answer;
    });
    await user.click(within(confirm).getByRole("button", { name: "Remove access" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("The signed-in account changed");
    await user.click(within(dialog).getByRole("button", { name: "Close settings" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());

    // The first account is signed in again by the time Settings is opened again.
    elsewhere = false;
    hold = false;
    await user.click(header().getByRole("button", { name: "Settings" }));
    // Settings opens where it was left, on this page.
    const again = await screen.findByRole("dialog", { name: "Settings" });
    expect((await within(again).findByRole("list", { name: "Apps with access to your mail" })).children).toHaveLength(2);
    expect(within(again).queryByRole("alert")).not.toBeInTheDocument();
  });

  /**
   * Holds every session read from now on until the test lets it through, like
   * a slow server that ignores the request's signal: a read given up can
   * still answer. The answer is the server's when the read is let through;
   * `answered` counts the reads the server has answered.
   */
  function holdSessionReads(fetchMock: Awaited<ReturnType<typeof openConnectedApps>>["fetchMock"]) {
    const held: (() => void)[] = [];
    const state = { answered: 0 };
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (!String(input).endsWith("/api/auth/me")) return real(input, init);
      await new Promise<void>((resolve) => held.push(resolve));
      const answer = await real(input, init);
      state.answered += 1;
      return answer;
    });
    return { held, state };
  }

  it("opens Connected apps again in the same shell with no refusal and a count of its own while the read after a refused removal waits", async () => {
    let elsewhere = false;
    const { user, dialog, fetchMock } = await openConnectedApps({ signedInElsewhere: () => elsewhere });
    const list = await within(dialog).findByRole("list", { name: "Apps with access to your mail" });
    await user.click(within(list).getByRole("button", { name: "Remove access for Claude" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove access for Claude?" });
    const { held, state } = holdSessionReads(fetchMock);
    /** When set, the next list is the first account's whoever is signed in: one more stray list for the page that gets it. */
    let strayNext = false;
    const holding = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (strayNext && String(input).endsWith("/api/oauth/grants") && (init?.method ?? "GET") === "GET") {
        strayNext = false;
        return new Response(JSON.stringify({ accountId: ACCOUNT_ID, grants: [] }), { headers: { "Content-Type": "application/json" } });
      }
      return holding(input, init);
    });

    // The removal is refused, the list is the other account's, and the session read waits.
    elsewhere = true;
    await user.click(within(confirm).getByRole("button", { name: "Remove access" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("The signed-in account changed");
    await waitFor(() => expect(held).toHaveLength(1));

    // Connected apps is selected again in the same shell: a page of its own, not the one a new shell opens.
    await user.click(within(dialog).getByRole("button", { name: "Connected apps" }));
    await waitFor(() => expect(held).toHaveLength(2));
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();

    // The read the first page gave up answers first: it builds nothing, so its refusal reaches no page.
    held[0]!();
    await waitFor(() => expect(state.answered).toBe(1));
    expect(dialog).toBeInTheDocument();
    // The second page's read builds the other account's shell. Its page gets one more stray list: the count
    // started at the second page, so it reads the session again instead of stopping at MAX_STRAY_LISTS.
    expect(MAX_STRAY_LISTS).toBe(3);
    strayNext = true;
    held[1]!();
    const other = await settingsOf(OTHER_ACCOUNT.displayName);
    await waitFor(() => expect(held).toHaveLength(3));
    held[2]!();
    expect(await within(other).findByText("No app has access to your mail.")).toBeInTheDocument();
    expect(within(other).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the refusal for the new shell when a read given up earlier answers after a newer page handed it over", async () => {
    let elsewhere = false;
    const { user, dialog, fetchMock } = await openSettings({ signedInElsewhere: () => elsewhere });
    const { held, state } = holdSessionReads(fetchMock);
    // The first page learns of the other account from its list, and its session read waits.
    elsewhere = true;
    await user.click(await within(dialog).findByRole("button", { name: "Connected apps" }));
    await waitFor(() => expect(held).toHaveLength(1));

    // The first account is back; the page is opened again, which gives that read up, and shows that account's list.
    elsewhere = false;
    await user.click(within(dialog).getByRole("button", { name: "Display and language" }));
    await user.click(await within(dialog).findByRole("button", { name: "Connected apps" }));
    const list = await within(dialog).findByRole("list", { name: "Apps with access to your mail" });
    // Another tab signs in as someone else again: the removal is refused, and this page's read waits too.
    await user.click(within(list).getByRole("button", { name: "Remove access for Claude" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove access for Claude?" });
    elsewhere = true;
    await user.click(within(confirm).getByRole("button", { name: "Remove access" }));
    await waitFor(() => expect(held).toHaveLength(2));

    // The read given up answers first, for the first account; then the newer one, for the other.
    elsewhere = false;
    held[0]!();
    await waitFor(() => expect(state.answered).toBe(1));
    elsewhere = true;
    held[1]!();
    const other = await settingsOf(OTHER_ACCOUNT.displayName);
    const alert = await within(other).findByRole("alert");
    expect(alert).toHaveTextContent(`Nothing was removed. You are now signed in as ${OTHER_ACCOUNT.username}, and the list below is only for ${OTHER_ACCOUNT.username}.`);
    expect(await within(other).findByText("No app has access to your mail.")).toBeInTheDocument();
  });

  it("builds no shell and asks for nothing more while the sign-out of Switch account waits for the server", async () => {
    let elsewhere = true;
    const link = connectedAppsHref({ accountId: ACCOUNT_ID, address: "demo@rustpost.test" })!;
    window.history.replaceState(null, "", link);
    const view = renderApp({ signedIn: true, server: { signedInElsewhere: () => elsewhere } });
    // The page's first list and the sign-out wait until the test lets them through.
    const real = view.fetchMock.getMockImplementation()!;
    const held = { list: null as (() => void) | null, logout: null as (() => void) | null, listed: 0 };
    view.fetchMock.mockImplementation(async (input, init) => {
      const path = String(input).split("?")[0];
      if (path === "/api/oauth/grants" && (init?.method ?? "GET") === "GET" && held.listed === 0) {
        await new Promise<void>((resolve) => (held.list = resolve));
        held.listed += 1;
      }
      if (path === "/api/auth/logout") await new Promise<void>((resolve) => (held.logout = resolve));
      return real(input, init);
    });
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("This is not the account that approved the app");
    await waitFor(() => expect(held.list).not.toBeNull());
    const reads = calls(view.fetchMock, "GET", "/api/auth/me").length;

    await userEvent.setup().click(within(alert).getByRole("button", { name: "Switch account" }));
    await waitFor(() => expect(held.logout).not.toBeNull());
    // Meanwhile another tab signs the approving account in, and the list asked before the click answers with its list.
    elsewhere = false;
    held.list!();
    await waitFor(() => expect(held.listed).toBe(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    // The session is ending: nothing is built for that account, and nothing more is asked.
    expect(screen.queryByRole("button", { name: "Account: Demo User", hidden: true })).not.toBeInTheDocument();
    expect(calls(view.fetchMock, "GET", "/api/oauth/grants")).toHaveLength(1);
    expect(calls(view.fetchMock, "GET", "/api/auth/me")).toHaveLength(reads);

    held.logout!();
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
    // The link Switch account made is still there for the next sign-in.
    expect(window.location.pathname + window.location.hash).toBe(link);
  });

  it("keeps the new account's shell when a mail poll of the shell before answers auth.required late", async () => {
    let elsewhere = false;
    const { user, dialog, fetchMock } = await openSettings({ signedInElsewhere: () => elsewhere });
    // The next JMAP request, a mail poll of the first account's shell, waits; it then answers that the session ended.
    const real = fetchMock.getMockImplementation()!;
    const poll = { held: null as (() => void) | null, waiting: true };
    fetchMock.mockImplementation(async (input, init) => {
      if (poll.waiting && String(input).endsWith("/jmap/api") && init?.method === "POST") {
        poll.waiting = false;
        await new Promise<void>((resolve) => (poll.held = resolve));
        return new Response(JSON.stringify({ type: "about:blank", title: "Authentication required", status: 401, code: "auth.required" }), {
          status: 401,
          headers: { "Content-Type": "application/problem+json" },
        });
      }
      return real(input, init);
    });
    // The window regains focus: the mail module polls.
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(poll.held).not.toBeNull());

    // Another tab signs in as someone else, and Connected apps builds that account's shell.
    elsewhere = true;
    await user.click(await within(dialog).findByRole("button", { name: "Connected apps" }));
    const other = await settingsOf(OTHER_ACCOUNT.displayName);
    expect(await within(other).findByText("No app has access to your mail.")).toBeInTheDocument();

    // The first shell's poll answers now: it was for a shell that is gone, and ends nothing.
    poll.held!();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByRole("heading", { level: 1, name: "Sign in" })).not.toBeInTheDocument();
    expect(other).toBeInTheDocument();
    expect(header({ hidden: true }).getByRole("button", { name: `Account: ${OTHER_ACCOUNT.displayName}`, hidden: true })).toBeInTheDocument();
  });

  it("builds the mailbox anew for the account now signed in, so nothing of the first account stays under its name", async () => {
    let elsewhere = false;
    const { user, dialog: first, server, fetchMock } = await openSettings({ signedInElsewhere: () => elsewhere });
    expect(accountsAsked(server, 0)).toEqual([ACCOUNT_ID]);
    const sessions = () => calls(fetchMock, "GET", "/jmap/session").length;
    const sessionsBefore = sessions();

    // Another tab signs in as someone else; this one learns it from the list.
    elsewhere = true;
    const sent = server.requests.length;
    await user.click(await within(first).findByRole("button", { name: "Connected apps" }));
    const dialog = await settingsOf(OTHER_ACCOUNT.displayName);
    expect(await within(dialog).findByText("No app has access to your mail.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Account: Demo User", hidden: true })).not.toBeInTheDocument();

    // The mailbox behind Settings is asked for again, for the account now signed in and for no other.
    await user.click(within(dialog).getByRole("button", { name: "Close settings" }));
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await waitFor(() => expect(callsAfter(server, sent).some(([name]) => name === "Mailbox/get")).toBe(true));
    expect(accountsAsked(server, sent)).toEqual([OTHER_ACCOUNT.accountId]);
    // The JMAP session kept for the first account was dropped, not reused.
    expect(sessions()).toBeGreaterThan(sessionsBefore);
  });

  it("reads the session again when the page opens on another account's list, and removes for the account the list is for", async () => {
    let elsewhere = false;
    const { user, dialog: first, server, fetchMock } = await openSettings({ signedInElsewhere: () => elsewhere });
    const sessionReads = () => calls(fetchMock, "GET", "/api/auth/me").length;
    const before = sessionReads();
    // Another tab signs in as someone else before the page is opened: the list is that account's.
    elsewhere = true;
    await user.click(await within(first).findByRole("button", { name: "Connected apps" }));
    const other = await settingsOf(OTHER_ACCOUNT.displayName);
    expect(await within(other).findByText("No app has access to your mail.")).toBeInTheDocument();
    expect(within(other).queryByRole("alert")).not.toBeInTheDocument();
    expect(sessionReads()).toBe(before + 1);

    // The first account comes back in another tab, and the page is opened again.
    elsewhere = false;
    await user.click(within(other).getByRole("button", { name: "Display and language" }));
    await user.click(await within(other).findByRole("button", { name: "Connected apps" }));
    const dialog = await settingsOf("Demo User");
    const list = await within(dialog).findByRole("list", { name: "Apps with access to your mail" });
    expect(list.children).toHaveLength(2);
    expect(sessionReads()).toBe(before + 2);
    await user.click(within(list).getByRole("button", { name: "Remove access for Claude" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Remove access for Claude?" })).getByRole("button", { name: "Remove access" }));
    expect(await within(dialog).findByText("Access removed for Claude.")).toBeInTheDocument();
    expect(server.oauth!.grants.map((grant) => grant.id)).toEqual(["G2"]);
    expect(calls(fetchMock, "DELETE", "/api/oauth/grants/G1").map(([input]) => String(input))).toEqual([`/api/oauth/grants/G1?accountId=${ACCOUNT_ID}`]);
  });

  it("does not show the other account's list as the answer for the account a link names", async () => {
    let elsewhere = false;
    let fail = true;
    const link = connectedAppsHref({ accountId: ACCOUNT_ID, address: "demo@rustpost.test" })!;
    window.history.replaceState(null, "", link);
    const view = renderApp({ signedIn: true, server: { signedInElsewhere: () => elsewhere } });
    const real = view.fetchMock.getMockImplementation()!;
    view.fetchMock.mockImplementation(async (input, init) => (String(input).endsWith("/api/oauth/grants") && fail ? new Response(null, { status: 500 }) : real(input, init)));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    expect(within(dialog).queryByText("This is not the account that approved the app")).not.toBeInTheDocument();

    // Another tab signs in as someone else, and the list is asked for again.
    elsewhere = true;
    fail = false;
    await userEvent.setup().click(within(dialog).getByRole("button", { name: "Try again" }));
    // The list is the other account's: the page says so before it says that account has no app.
    const other = await settingsOf(OTHER_ACCOUNT.displayName);
    const warning = await within(other).findByText("This is not the account that approved the app");
    expect(warning.closest('[role="alert"]')).toHaveTextContent(
      `The approval was for demo@rustpost.test, but you are signed in as ${OTHER_ACCOUNT.username}. The list below is only for ${OTHER_ACCOUNT.username}`,
    );
    expect(await within(other).findByText("No app has access to your mail.")).toBeInTheDocument();
  });

  it("never shows a list the server says is another account's than the one it says is signed in", async () => {
    const view = await openSettings();
    const real = view.fetchMock.getMockImplementation()!;
    // A server whose list and session never agree.
    view.fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/api/oauth/grants")
        ? new Response(JSON.stringify({ accountId: OTHER_ACCOUNT.accountId, grants: [] }), { headers: { "Content-Type": "application/json" } })
        : real(input, init),
    );
    await view.user.click(await within(view.dialog).findByRole("button", { name: "Connected apps" }));
    expect(await within(view.dialog).findByRole("alert")).toHaveTextContent("The server answered in a way this page does not understand.");
    expect(within(view.dialog).queryByText("No app has access to your mail.")).not.toBeInTheDocument();
    // It stopped asking.
    const asked = calls(view.fetchMock, "GET", "/api/oauth/grants").length;
    expect(asked).toBe(MAX_STRAY_LISTS);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls(view.fetchMock, "GET", "/api/oauth/grants")).toHaveLength(asked);
    expect(within(view.dialog).getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  /**
   * A server whose list and session name each other's account in turn: every
   * list is for the account that is not signed in, and the session read after
   * it agrees with that list. Each reload then changes the account, and the
   * shell with it. After `limit` lists it stops answering them, so that a
   * page that never stops asking fails the test instead of hanging it.
   */
  function alternatingServer(view: Awaited<ReturnType<typeof openSettings>>) {
    const accounts = [
      { accountId: ACCOUNT_ID, username: "demo@rustpost.test", displayName: "Demo User", admin: true, mcp: true },
      { ...OTHER_ACCOUNT, admin: false, mcp: true },
    ];
    /** Index of the account the session names. */
    let signedIn = 0;
    let listed = 0;
    let lists = 0;
    const limit = 4 * MAX_STRAY_LISTS;
    const shells: string[] = [];
    const real = view.fetchMock.getMockImplementation()!;
    const answer = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    view.fetchMock.mockImplementation(async (input, init) => {
      const path = String(input).split("?")[0];
      if (path === "/api/oauth/grants" && (init?.method ?? "GET") === "GET") {
        lists += 1;
        if (lists > limit) return new Promise<Response>(() => undefined);
        listed = 1 - signedIn;
        return answer({ accountId: accounts[listed]!.accountId, grants: [] });
      }
      if (path === "/api/auth/me") {
        signedIn = listed;
        shells.push(accounts[signedIn]!.displayName);
        return answer(accounts[signedIn]);
      }
      return real(input, init);
    });
    return { shells };
  }

  it("stops asking when the list and the session name each other's account in turn, however many shells that builds", async () => {
    const view = await openSettings();
    const { shells } = alternatingServer(view);
    await view.user.click(await within(view.dialog).findByRole("button", { name: "Connected apps" }));

    // The page stops, in whichever shell the last list arrived, and says it did.
    const alert = await screen.findByRole("alert", {}, { timeout: 4000 });
    expect(alert).toHaveTextContent("The server answered in a way this page does not understand.");
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByText("No app has access to your mail.")).not.toBeInTheDocument();
    // MAX_STRAY_LISTS lists over all the shells, not per shell, and a session read after each but the last.
    const lists = () => calls(view.fetchMock, "GET", "/api/oauth/grants").length;
    expect(lists()).toBe(MAX_STRAY_LISTS);
    expect(shells).toEqual([OTHER_ACCOUNT.displayName, "Demo User"]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lists()).toBe(MAX_STRAY_LISTS);
    expect(shells).toHaveLength(MAX_STRAY_LISTS - 1);

    // "Try again" is the user's: the count starts again, and the page stops again after as many.
    await view.user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(lists()).toBe(2 * MAX_STRAY_LISTS), { timeout: 4000 });
    expect(await screen.findByRole("alert", {}, { timeout: 4000 })).toHaveTextContent("The server answered in a way this page does not understand.");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lists()).toBe(2 * MAX_STRAY_LISTS);
    // Several shells are built here, and CI is about four times slower than a developer machine.
  }, 180_000);

  it("counts only the lists of one operation: changes of account that each end with a list shown never add up", async () => {
    let elsewhere = false;
    const { user, dialog: first, fetchMock } = await openSettings({ signedInElsewhere: () => elsewhere });
    // Two changes of account in a row, each learnt from a list: one stray list each, and then a list that agrees.
    elsewhere = true;
    await user.click(await within(first).findByRole("button", { name: "Connected apps" }));
    const other = await settingsOf(OTHER_ACCOUNT.displayName);
    expect(await within(other).findByText("No app has access to your mail.")).toBeInTheDocument();
    for (const [next, name] of [[false, "Demo User"], [true, OTHER_ACCOUNT.displayName], [false, "Demo User"], [true, OTHER_ACCOUNT.displayName]] as const) {
      elsewhere = next;
      const dialog = await screen.findByRole("dialog", { name: "Settings" });
      await user.click(within(dialog).getByRole("button", { name: "Display and language" }));
      await user.click(await within(dialog).findByRole("button", { name: "Connected apps" }));
      const rebuilt = await settingsOf(name);
      // More stray lists than the limit by now, but never that many in a row: each shell got its own list.
      await (next ? within(rebuilt).findByText("No app has access to your mail.") : within(rebuilt).findByRole("list", { name: "Apps with access to your mail" }));
      expect(within(rebuilt).queryByRole("alert")).not.toBeInTheDocument();
    }
    expect(calls(fetchMock, "GET", "/api/auth/me").length).toBeGreaterThan(MAX_STRAY_LISTS);
    // Several shells are built here, and CI is about four times slower than a developer machine.
  }, 180_000);
});
