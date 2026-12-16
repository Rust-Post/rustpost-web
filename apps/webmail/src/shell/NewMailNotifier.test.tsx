import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { arrivingEmail } from "../mock/data.ts";
import { OTHER_ACCOUNT } from "../mock/credentials.ts";
import type { MockServerOptions } from "../mock/server.ts";
import { NewMailWatcher } from "../mail/newMail.ts";
import { DEFAULT_SETTINGS } from "../settings/store.ts";
import { jmapCalls, renderApp } from "../test/renderApp.tsx";

/** The browser's Notification, as far as the app uses it. */
class FakeNotification {
  static permission: NotificationPermission = "default";
  /** What the user answers when asked. */
  static answer: NotificationPermission = "granted";
  static shown: FakeNotification[] = [];
  static requestPermission = vi.fn(async () => {
    FakeNotification.permission = FakeNotification.answer;
    return FakeNotification.answer;
  });
  readonly title: string;
  readonly options: NotificationOptions;
  onclick: ((event: Event) => void) | null = null;
  close = vi.fn();
  constructor(title: string, options: NotificationOptions = {}) {
    this.title = title;
    this.options = options;
    FakeNotification.shown.push(this);
  }
}

beforeEach(() => {
  FakeNotification.permission = "default";
  FakeNotification.answer = "granted";
  FakeNotification.shown = [];
  FakeNotification.requestPermission.mockClear();
  vi.stubGlobal("Notification", FakeNotification);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

async function openNotificationSettings() {
  const user = userEvent.setup();
  const view = renderApp({ signedIn: true });
  await screen.findByRole("listbox", { name: /Messages in Inbox/ });
  await user.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByRole("dialog", { name: "Settings" });
  await user.click(await within(dialog).findByRole("button", { name: "Layout" }));
  const section = await within(dialog).findByRole("region", { name: "Notifications" });
  return { user, dialog, section, ...view };
}

describe("new mail notifications setting", () => {
  it("asks for the browser's permission when turned on, and says it works", async () => {
    const { user, section, server } = await openNotificationSettings();
    const toggle = within(section).getByRole("switch", { name: "New mail notifications" });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    expect(FakeNotification.shown.map((notification) => notification.title)).toEqual(["Notifications are on"]);
    // The watching starts at once, not when the page next gains focus.
    await waitFor(() => expect(jmapCalls(server).some(([name, args]) => name === "Email/query" && args.limit === 1)).toBe(true));
    expect(JSON.parse(localStorage.getItem("rustpost.settings")!).newMailNotifications).toBe(true);
    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(JSON.parse(localStorage.getItem("rustpost.settings")!).newMailNotifications).toBe(false);
  });

  it("stays off and says how to allow them when the user blocks them", async () => {
    FakeNotification.answer = "denied";
    const { user, section } = await openNotificationSettings();
    const toggle = within(section).getByRole("switch", { name: "New mail notifications" });
    await user.click(toggle);
    expect(await within(section).findByRole("status")).toHaveTextContent(/blocked for this site/);
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
  });

  it("stays off when the browser refuses to show one from a page", async () => {
    const { user, section } = await openNotificationSettings();
    vi.stubGlobal(
      "Notification",
      class extends FakeNotification {
        constructor() {
          super("");
          throw new TypeError("Illegal constructor");
        }
      },
    );
    await user.click(within(section).getByRole("switch", { name: "New mail notifications" }));
    expect(await within(section).findByRole("status")).toHaveTextContent("This browser does not show notifications from a web page.");
    expect(within(section).getByRole("switch", { name: "New mail notifications" })).not.toBeChecked();
  });

  it("cannot be turned on where the browser has no notifications", async () => {
    vi.stubGlobal("Notification", undefined);
    const { section } = await openNotificationSettings();
    expect(within(section).getByRole("switch", { name: "New mail notifications" })).toBeDisabled();
    expect(within(section).getByRole("status")).toHaveTextContent("This browser cannot show notifications.");
  });
});

describe("new mail notifications setting, as the browser changes", () => {
  it("follows the permission when it changes in the browser's site settings", async () => {
    FakeNotification.permission = "granted";
    localStorage.setItem("rustpost.settings", JSON.stringify({ ...DEFAULT_SETTINGS, newMailNotifications: true }));
    const { section } = await openNotificationSettings();
    const toggle = within(section).getByRole("switch", { name: "New mail notifications" });
    expect(toggle).toBeChecked();
    FakeNotification.permission = "denied";
    act(() => window.dispatchEvent(new Event("focus")));
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
  });

  it("stays off when asking for the permission fails", async () => {
    FakeNotification.requestPermission.mockRejectedValueOnce(new TypeError("not allowed"));
    const { user, section } = await openNotificationSettings();
    const toggle = within(section).getByRole("switch", { name: "New mail notifications" });
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).not.toBeChecked();
    expect(FakeNotification.shown).toEqual([]);
  });

  it("says that notifications need HTTPS on a page served without it", async () => {
    vi.stubGlobal("isSecureContext", false);
    const { section } = await openNotificationSettings();
    expect(within(section).getByRole("switch", { name: "New mail notifications" })).toBeDisabled();
    expect(within(section).getByRole("status")).toHaveTextContent("secure (HTTPS) connection");
  });
});

describe("new mail notifier", () => {
  /** Signed in with notifications on and allowed, the page out of sight; resolves once the watcher has its first state. */
  async function watching(server: MockServerOptions = {}) {
    FakeNotification.permission = "granted";
    localStorage.setItem("rustpost.settings", JSON.stringify({ ...DEFAULT_SETTINGS, newMailNotifications: true }));
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    const user = userEvent.setup();
    const view = renderApp({ signedIn: true, server });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    // The watcher's first read asks for the Inbox's newest message.
    await waitFor(() => expect(jmapCalls(view.server).some(([name, args]) => name === "Email/query" && args.limit === 1)).toBe(true));
    // And has its answer: until then a nudge waits for the next tick.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    return { user, focus, ...view };
  }

  let delivered = 0;
  async function deliver(server: ReturnType<typeof renderApp>["server"], count = 1) {
    const emails = Array.from({ length: count }, (_, i) => {
      const id = `Enew${++delivered}`;
      return { ...arrivingEmail(Date.now() + 60_000 + i * 1000), id, blobId: `M${id}`, threadId: `T${id}` };
    });
    const email = emails[0]!;
    server.mutateEmails((all) => [...emails, ...all]);
    // The network is back: the watcher asks now rather than at its next tick.
    act(() => window.dispatchEvent(new Event("online")));
    return email;
  }

  it("shows new mail in the Inbox, and a click opens it in Mail", async () => {
    const { user, server, focus } = await watching();
    await user.click(screen.getByRole("button", { name: "Calendar" }));
    const email = await deliver(server);
    await waitFor(() => expect(FakeNotification.shown).toHaveLength(1));
    const [notification] = FakeNotification.shown;
    expect(notification!.title).toBe(email.from![0]!.name);
    expect(notification!.options.body).toBe(email.subject);
    act(() => notification!.onclick!(new Event("click")));
    expect(focus).toHaveBeenCalled();
    expect(notification!.close).toHaveBeenCalled();
    expect(await screen.findByRole("heading", { level: 2, name: email.subject! })).toBeInTheDocument();
  });

  it("shows nothing while the user is looking at the page", async () => {
    const { server } = await watching();
    vi.mocked(document.hasFocus).mockReturnValue(true);
    await deliver(server);
    await waitFor(() => expect(jmapCalls(server).some(([name]) => name === "Email/changes")).toBe(true));
    // The answer is in: nothing was shown for it.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(FakeNotification.shown).toEqual([]);
  });

  it("shows nothing while the user looks at another page of the webmail, and shows again once it is gone", async () => {
    const { server } = await watching();
    const other = new BroadcastChannel("rustpost.presence");
    other.postMessage({ page: "other", looking: true });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    await deliver(server);
    await waitFor(() => expect(jmapCalls(server).filter(([name]) => name === "Email/changes")).toHaveLength(1));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(FakeNotification.shown).toEqual([]);
    other.postMessage({ page: "other", looking: false });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    await deliver(server);
    await waitFor(() => expect(FakeNotification.shown).toHaveLength(1));
    other.close();
  });

  it("closes what it showed when the user signs out", async () => {
    const { user, server } = await watching();
    await deliver(server);
    await waitFor(() => expect(FakeNotification.shown).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: /^Account:/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    await screen.findByLabelText("Username");
    expect(FakeNotification.shown[0]!.close).toHaveBeenCalled();
  });

  it("hands a session that is gone to the sign-in, as every other request does", async () => {
    const { server } = await watching();
    // Signed out elsewhere: the server no longer knows this session.
    await server.handle("/api/auth/logout", { method: "POST", headers: { "X-RustPost-Request": "1", "Content-Type": "application/json" }, body: "{}" });
    act(() => window.dispatchEvent(new Event("online")));
    expect(await screen.findByLabelText("Username")).toBeInTheDocument();
  });

  const changesAsked = (server: ReturnType<typeof renderApp>["server"]) => jmapCalls(server).filter(([name]) => name === "Email/changes").length;
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

  it("shows one notification that counts them for more than three, and its click opens the Inbox", async () => {
    const { user, server } = await watching();
    await user.click(screen.getByRole("button", { name: "Calendar" }));
    await deliver(server, 4);
    await waitFor(() => expect(FakeNotification.shown).toHaveLength(1));
    expect(FakeNotification.shown[0]!.title).toBe("4 new messages");
    act(() => FakeNotification.shown[0]!.onclick!(new Event("click")));
    expect(await screen.findByRole("listbox", { name: /Messages in Inbox/ })).toBeInTheDocument();
    // The Inbox, with no message open.
    await settle();
    expect(screen.queryByRole("heading", { level: 2, name: arrivingEmail().subject! })).not.toBeInTheDocument();
  });

  it("closes the settings to show the message a click opens", async () => {
    const { user, server } = await watching();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await screen.findByRole("dialog", { name: "Settings" });
    const email = await deliver(server);
    await waitFor(() => expect(FakeNotification.shown).toHaveLength(1));
    act(() => FakeNotification.shown[0]!.onclick!(new Event("click")));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).not.toBeInTheDocument());
    expect(await screen.findByRole("heading", { level: 2, name: email.subject! })).toBeInTheDocument();
  });

  it("shows nothing while a page that was looked at before this one started still is", async () => {
    // Another page, looked at, that answers when asked.
    const other = new BroadcastChannel("rustpost.presence");
    other.onmessage = (event: MessageEvent<{ query?: boolean }>) => {
      if (event.data.query) other.postMessage({ page: "other", looking: true });
    };
    const { server } = await watching();
    await deliver(server);
    await waitFor(() => expect(changesAsked(server)).toBe(1));
    await settle();
    expect(FakeNotification.shown).toEqual([]);
    other.close();
  });

  it("forgets a looked-at page that has said nothing for a while", async () => {
    const other = new BroadcastChannel("rustpost.presence");
    const { server } = await watching();
    other.postMessage({ page: "other", looking: true });
    await settle();
    const later = Date.now() + 60_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    await deliver(server);
    await waitFor(() => expect(FakeNotification.shown).toHaveLength(1));
    other.close();
  });

  it("stops watching and closes what it showed when it is turned off in another tab", async () => {
    const stop = vi.spyOn(NewMailWatcher.prototype, "stop");
    const { server } = await watching();
    const other = new BroadcastChannel("rustpost.presence");
    const heard: { looking: boolean }[] = [];
    other.onmessage = (event: MessageEvent<{ looking: boolean }>) => heard.push(event.data);
    await deliver(server);
    await waitFor(() => expect(FakeNotification.shown).toHaveLength(1));
    localStorage.setItem("rustpost.settings", JSON.stringify({ ...DEFAULT_SETTINGS, newMailNotifications: false }));
    act(() => window.dispatchEvent(new StorageEvent("storage", { key: "rustpost.settings" })));
    expect(FakeNotification.shown[0]!.close).toHaveBeenCalled();
    expect(stop).toHaveBeenCalled();
    // And this page no longer says where it stands, even when asked.
    await settle();
    heard.length = 0;
    other.postMessage({ page: "other", looking: false, query: true });
    await settle();
    expect(heard).toEqual([]);
    other.close();
    const asked = changesAsked(server);
    await deliver(server);
    await settle();
    expect(changesAsked(server)).toBe(asked);
  });

  it("does not watch without the browser's permission", async () => {
    localStorage.setItem("rustpost.settings", JSON.stringify({ ...DEFAULT_SETTINGS, newMailNotifications: true }));
    const view = renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await settle();
    expect(jmapCalls(view.server).some(([name, args]) => name === "Email/query" && args.limit === 1)).toBe(false);
  });

  it("closes this account's notifications once another account is signed in elsewhere, and leaves the session alone", async () => {
    let elsewhere = false;
    const { server, fetchMock } = await watching({ signedInElsewhere: () => elsewhere });
    await deliver(server);
    await waitFor(() => expect(FakeNotification.shown).toHaveLength(1));
    elsewhere = true;
    const asked = fetchMock.mock.calls.length;
    // The next poll names an account the session no longer has.
    act(() => window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(FakeNotification.shown[0]!.close).toHaveBeenCalled());
    expect(fetchMock.mock.calls.slice(asked).some(([input]) => String(input).endsWith("/api/auth/me"))).toBe(false);
    expect(screen.queryByRole("button", { name: `Account: ${OTHER_ACCOUNT.displayName}` })).not.toBeInTheDocument();
  });

  it("closes the settings opened after the notification was shown, when it is clicked", async () => {
    const { user, server } = await watching();
    const email = await deliver(server);
    await waitFor(() => expect(FakeNotification.shown).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await screen.findByRole("dialog", { name: "Settings" });
    act(() => FakeNotification.shown[0]!.onclick!(new Event("click")));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).not.toBeInTheDocument());
    expect(await screen.findByRole("heading", { level: 2, name: email.subject! })).toBeInTheDocument();
  });

  it("does not watch on a page served without HTTPS", async () => {
    vi.stubGlobal("isSecureContext", false);
    FakeNotification.permission = "granted";
    localStorage.setItem("rustpost.settings", JSON.stringify({ ...DEFAULT_SETTINGS, newMailNotifications: true }));
    const view = renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await settle();
    expect(jmapCalls(view.server).some(([name, args]) => name === "Email/query" && args.limit === 1)).toBe(false);
  });

  it("watches only from the page that holds the lock of the account", async () => {
    const asked: { name: string; grant: () => void }[] = [];
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        // Another page holds every lock until `grant`.
        request: (name: string, _options: unknown, callback: () => Promise<void> | void) =>
          new Promise<void>((resolve) => asked.push({ name, grant: () => void Promise.resolve(callback()).then(() => resolve()) })),
      },
    });
    onTestFinished(() => void Reflect.deleteProperty(navigator, "locks"));
    FakeNotification.permission = "granted";
    localStorage.setItem("rustpost.settings", JSON.stringify({ ...DEFAULT_SETTINGS, newMailNotifications: true }));
    const { server } = renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await settle();
    const firstRead = () => jmapCalls(server).some(([name, args]) => name === "Email/query" && args.limit === 1);
    expect(asked.map((lock) => lock.name)).toEqual(["rustpost.new-mail.A7c2f9d1"]);
    expect(firstRead()).toBe(false);
    // The page that held it goes away: this one takes over.
    act(() => asked[0]!.grant());
    await waitFor(() => expect(firstRead()).toBe(true));
  });

  it("does not watch when the setting is off", async () => {
    FakeNotification.permission = "granted";
    const view = renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await deliver(view.server);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(jmapCalls(view.server).some(([name]) => name === "Email/changes")).toBe(false);
    expect(FakeNotification.shown).toEqual([]);
  });
});
