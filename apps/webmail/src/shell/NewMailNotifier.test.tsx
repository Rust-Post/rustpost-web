import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { arrivingEmail } from "../mock/data.ts";
import { OTHER_ACCOUNT } from "../mock/credentials.ts";
import type { MockServerOptions } from "../mock/server.ts";
import { NewMailWatcher } from "../mail/newMail.ts";
import { DEFAULT_SETTINGS } from "../settings/store.ts";
import { FakeAudioContext } from "../test/fakeAudio.ts";
import { resetChime } from "./chime.ts";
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
  FakeAudioContext.reset();
  vi.stubGlobal("AudioContext", FakeAudioContext);
});

afterEach(() => {
  resetChime();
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
    // Without sound, nothing watches until desktop notifications are on.
    localStorage.setItem("rustpost.settings", JSON.stringify({ ...DEFAULT_SETTINGS, newMailSound: false }));
    const { user, section, server } = await openNotificationSettings();
    const toggle = within(section).getByRole("switch", { name: "Show desktop notifications" });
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
    const toggle = within(section).getByRole("switch", { name: "Show desktop notifications" });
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
    await user.click(within(section).getByRole("switch", { name: "Show desktop notifications" }));
    expect(await within(section).findByRole("status")).toHaveTextContent("This browser does not show desktop notifications from a web page.");
    expect(within(section).getByRole("switch", { name: "Show desktop notifications" })).not.toBeChecked();
  });

  it("cannot be turned on where the browser has no notifications", async () => {
    vi.stubGlobal("Notification", undefined);
    const { section } = await openNotificationSettings();
    expect(within(section).getByRole("switch", { name: "Show desktop notifications" })).toBeDisabled();
    expect(within(section).getByRole("status")).toHaveTextContent("This browser cannot show desktop notifications.");
  });
});

describe("new mail notifications setting, as the browser changes", () => {
  it("follows the permission when it changes in the browser's site settings", async () => {
    FakeNotification.permission = "granted";
    localStorage.setItem("rustpost.settings", JSON.stringify({ ...DEFAULT_SETTINGS, newMailNotifications: true }));
    const { section } = await openNotificationSettings();
    const toggle = within(section).getByRole("switch", { name: "Show desktop notifications" });
    expect(toggle).toBeChecked();
    FakeNotification.permission = "denied";
    act(() => window.dispatchEvent(new Event("focus")));
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
  });

  it("stays off when asking for the permission fails", async () => {
    FakeNotification.requestPermission.mockRejectedValueOnce(new TypeError("not allowed"));
    const { user, section } = await openNotificationSettings();
    const toggle = within(section).getByRole("switch", { name: "Show desktop notifications" });
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).not.toBeChecked();
    expect(FakeNotification.shown).toEqual([]);
  });

  it("says that notifications need HTTPS on a page served without it", async () => {
    vi.stubGlobal("isSecureContext", false);
    const { section } = await openNotificationSettings();
    expect(within(section).getByRole("switch", { name: "Show desktop notifications" })).toBeDisabled();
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
    localStorage.setItem("rustpost.settings", JSON.stringify({ ...DEFAULT_SETTINGS, newMailNotifications: false, newMailSound: false }));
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

  it("does not show desktop notifications, nor watch for them, without the browser's permission", async () => {
    localStorage.setItem("rustpost.settings", JSON.stringify({ ...DEFAULT_SETTINGS, newMailNotifications: true, newMailSound: false }));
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

  it("does not watch for desktop notifications on a page served without HTTPS", async () => {
    vi.stubGlobal("isSecureContext", false);
    FakeNotification.permission = "granted";
    localStorage.setItem("rustpost.settings", JSON.stringify({ ...DEFAULT_SETTINGS, newMailNotifications: true, newMailSound: false }));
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

  it("does not watch when sound and desktop notifications are off", async () => {
    FakeNotification.permission = "granted";
    localStorage.setItem("rustpost.settings", JSON.stringify({ ...DEFAULT_SETTINGS, newMailNotifications: false, newMailSound: false }));
    const view = renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await deliver(view.server);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(jmapCalls(view.server).some(([name]) => name === "Email/changes")).toBe(false);
    expect(FakeNotification.shown).toEqual([]);
  });
});

describe("new mail sound", () => {
  /** Signed in with the default settings (sound on, no desktop notifications); resolves once the watcher has its first state. */
  async function listening({ looked = false, server: options = {} }: { looked?: boolean; server?: MockServerOptions } = {}) {
    vi.spyOn(document, "hasFocus").mockReturnValue(looked);
    const view = renderApp({ signedIn: true, server: options });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await waitFor(() => expect(jmapCalls(view.server).some(([name, args]) => name === "Email/query" && args.limit === 1)).toBe(true));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    return view;
  }

  let arrived = 0;
  function arrive(server: ReturnType<typeof renderApp>["server"]) {
    const id = `Esnd${++arrived}`;
    const email = { ...arrivingEmail(Date.now() + 60_000), id, blobId: `M${id}`, threadId: `T${id}` };
    server.mutateEmails((all) => [email, ...all]);
    act(() => window.dispatchEvent(new Event("online")));
    return email;
  }
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

  it("chimes for new mail by default, with no permission asked and no desktop notification", async () => {
    const { server } = await listening();
    arrive(server);
    await waitFor(() => expect(FakeAudioContext.chimes()).toBe(1));
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    expect(FakeNotification.shown).toEqual([]);
  });

  it("chimes and shows a notice in the page the user looks at", async () => {
    const { server } = await listening({ looked: true });
    const email = arrive(server);
    expect(await screen.findByText(`New message from ${email.from![0]!.name}: ${email.subject}`)).toBeInTheDocument();
    expect(FakeAudioContext.chimes()).toBe(1);
  });

  it("does nothing here while the user looks at another page, and tells the other pages what came", async () => {
    const other = new BroadcastChannel("rustpost.presence");
    other.onmessage = (event: MessageEvent<{ query?: boolean }>) => {
      if (event.data.query) other.postMessage({ page: "other", looking: true });
    };
    const heard: { accountId: string; arrivals: { id: string }[] }[] = [];
    const arrivals = new BroadcastChannel("rustpost.new-mail");
    arrivals.onmessage = (event: MessageEvent<(typeof heard)[number]>) => heard.push(event.data);
    const { server } = await listening();
    const email = arrive(server);
    await waitFor(() => expect(heard).toHaveLength(1));
    expect(heard[0]).toMatchObject({ accountId: "A7c2f9d1", arrivals: [{ id: email.id }] });
    await settle();
    expect(FakeAudioContext.chimes()).toBe(0);
    other.close();
    arrivals.close();
  });

  it("chimes on the page the user looks at when another page found the mail, for this account only", async () => {
    // Another page holds the lock, so this one only hears.
    Object.defineProperty(navigator, "locks", { configurable: true, value: { request: () => new Promise(() => {}) } });
    onTestFinished(() => void Reflect.deleteProperty(navigator, "locks"));
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await settle();
    const finder = new BroadcastChannel("rustpost.new-mail");
    const arrival = { id: "Ex1", from: [{ name: "Ana", email: "ana@example.com" }], subject: "Lunch", receivedAt: new Date().toISOString() };
    finder.postMessage({ accountId: "someone-else", arrivals: [arrival] });
    await settle();
    expect(FakeAudioContext.chimes()).toBe(0);
    finder.postMessage({ accountId: "A7c2f9d1", arrivals: [arrival] });
    expect(await screen.findByText("New message from Ana: Lunch")).toBeInTheDocument();
    expect(FakeAudioContext.chimes()).toBe(1);
    finder.close();
  });

  it("chimes in a browser that allows sound only for audio readied in a gesture, once the user clicked the page", async () => {
    FakeAudioContext.policy = "gesture";
    const { server } = await listening();
    FakeAudioContext.gesture(document.body);
    arrive(server);
    await waitFor(() => expect(FakeAudioContext.chimes()).toBe(1));
  });

  it("does not chime on a page that only heard of the mail while the user looks at none", async () => {
    Object.defineProperty(navigator, "locks", { configurable: true, value: { request: () => new Promise(() => {}) } });
    onTestFinished(() => void Reflect.deleteProperty(navigator, "locks"));
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await settle();
    const finder = new BroadcastChannel("rustpost.new-mail");
    finder.postMessage({ accountId: "A7c2f9d1", arrivals: [{ id: "Ex2", from: null, subject: "Hi", receivedAt: new Date().toISOString() }] });
    await settle();
    // The page that found it chimes.
    expect(FakeAudioContext.chimes()).toBe(0);
    finder.close();
  });

  it("does not chime when the sound is off, and still shows the desktop notification", async () => {
    FakeNotification.permission = "granted";
    localStorage.setItem("rustpost.settings", JSON.stringify({ ...DEFAULT_SETTINGS, newMailNotifications: true, newMailSound: false }));
    const { server } = await listening();
    arrive(server);
    await waitFor(() => expect(FakeNotification.shown).toHaveLength(1));
    expect(FakeAudioContext.chimes()).toBe(0);
  });

  it("is on by default, plays when turned on, and stays off when turned off", async () => {
    const { user, section } = await openNotificationSettings();
    const toggle = within(section).getByRole("switch", { name: "Play a sound" });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(JSON.parse(localStorage.getItem("rustpost.settings")!).newMailSound).toBe(false);
    const before = FakeAudioContext.chimes();
    await user.click(toggle);
    expect(toggle).toBeChecked();
    expect(FakeAudioContext.chimes()).toBe(before + 1);
  });
});
