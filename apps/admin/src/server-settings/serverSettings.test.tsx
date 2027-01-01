import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionTiming } from "../auth/limited.ts";
import { problem, renderApp } from "../test/renderApp.tsx";

const ADMIN = "admin@rustpost.test";
const requestMs = sessionTiming.requestMs;
afterEach(() => {
  vi.unstubAllGlobals();
  sessionTiming.requestMs = requestMs;
});

const isSave = (url: string, init: RequestInit) => url.endsWith("/api/admin/settings") && init.method === "PUT";

async function open(intercept?: (url: string, init: RequestInit) => Response | null) {
  const view = renderApp({ signedInAs: ADMIN, path: "/settings", intercept });
  const perUser = await screen.findByLabelText("Per user");
  return { ...view, perUser };
}
const save = () => screen.getByRole("button", { name: "Save" });
const nav = () => within(screen.getByRole("navigation", { name: "Admin sections" }));
const section = () => screen.getByRole("region", { name: "Configuration file" });

/** From now on, such requests get no answer; they end only when aborted. */
function hang(fetchMock: ReturnType<typeof renderApp>["fetchMock"], match: (url: string, init: RequestInit) => boolean) {
  const signals: AbortSignal[] = [];
  const usual = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((input, init = {}) => {
    if (!match(String(input), init)) return usual(input, init);
    return new Promise((_, reject) => {
      const signal = init.signal!;
      signals.push(signal);
      signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  });
  return signals;
}

function asksBeforeUnload(): boolean {
  const unload = new Event("beforeunload", { cancelable: true });
  const asked = vi.fn();
  Object.defineProperty(unload, "returnValue", { set: asked });
  window.dispatchEvent(unload);
  expect(asked).toHaveBeenCalledTimes(unload.defaultPrevented ? 1 : 0);
  return unload.defaultPrevented;
}

describe("the settings page", () => {
  it("is for server admins only", async () => {
    const { requests } = renderApp({ signedInAs: "lucia@example.org", path: "/settings" });
    expect(await screen.findByText("Page not found")).toBeInTheDocument();
    expect(nav().queryByRole("link", { name: "Settings" })).not.toBeInTheDocument();
    expect(requests().some((request) => /\/(settings|server)$/.test(request))).toBe(false);
  });

  it("saves each field under its own name", async () => {
    const { user, perUser, server } = await open();
    expect(save()).toBeDisabled();
    await user.clear(perUser);
    expect(perUser).toHaveAccessibleDescription("Enter a whole number from 3 to 1,000.");
    const values = {
      "Per user": "12",
      "Per network address": "31",
      Minutes: "16",
      "Reading mail (IMAP)": "129",
      "Sending mail": "51",
      "Mail from other servers (port 25)": "52",
      "Filter editors (ManageSieve)": "17",
      "Recipients per hour and user": "1001",
    };
    for (const [label, value] of Object.entries(values)) {
      await user.clear(screen.getByLabelText(label));
      await user.type(screen.getByLabelText(label), value);
    }
    await user.click(screen.getByRole("button", { name: "Add a network" }));
    const network = screen.getByLabelText("Network 1");
    expect(network).toHaveFocus();
    expect(save()).toBeDisabled();
    await user.type(network, "192.0.2.0/24");
    await user.type(screen.getByLabelText("Note 1"), "Office");
    await user.click(screen.getByRole("switch", { name: "Trust Microsoft's mail service" }));
    await user.click(save());
    expect(await screen.findByRole("status")).toHaveTextContent("Saved.");
    expect(server.serverSettings.stored).toMatchObject({
      failedLogins: { perUser: 12, perClient: 31, windowMinutes: 16 },
      connectionsPerClient: { imap: 129, submission: 51, smtp: 52, managesieve: 17 },
      maxRecipientsPerHour: 1001,
      trustedNetworks: [{ network: "192.0.2.0/24", note: "Office" }],
      trustMicrosoft: false,
      revision: 1,
    });
    expect(save()).toBeDisabled();
  });

  it("marks every field the server refuses", async () => {
    const fields = {
      "failedLogins.perUser": "Per user",
      "failedLogins.perClient": "Per network address",
      "failedLogins.windowMinutes": "Minutes",
      "connectionsPerClient.imap": "Reading mail (IMAP)",
      "connectionsPerClient.smtp": "Mail from other servers (port 25)",
      "connectionsPerClient.submission": "Sending mail",
      "connectionsPerClient.managesieve": "Filter editors (ManageSieve)",
      maxRecipientsPerHour: "Recipients per hour and user",
      "trustedNetworks[0].note": "Note 1",
    };
    let field = "";
    const { user } = await open((url, init) =>
      isSave(url, init) ? problem(422, "request.invalid", { errors: [{ field, code: "value.range" }] }) : null,
    );
    await user.click(screen.getByRole("button", { name: "Add a network" }));
    await user.type(screen.getByLabelText("Network 1"), "192.0.2.1");
    for (const [name, label] of Object.entries(fields)) {
      field = name;
      await user.click(save());
      await waitFor(() => expect(screen.getByLabelText(label)).toBeInvalid());
      for (const other of Object.values(fields)) if (other !== label) expect(screen.getByLabelText(other)).toBeValid();
    }
  });

  it("shows a refusal at its row, and not after the row above it goes", async () => {
    const { user } = await open();
    for (const [position, address] of [[1, "10.0.0.0/8"], [2, "0.0.0.0/0"], [3, "10.1.2.3/8"]] as const) {
      await user.click(screen.getByRole("button", { name: "Add a network" }));
      await user.type(screen.getByLabelText(`Network ${position}`), address);
    }
    await user.click(save());
    await waitFor(() => expect(screen.getByLabelText("Network 2")).toBeInvalid());
    expect(screen.getByLabelText("Network 2")).toHaveAccessibleDescription(/too large/);
    expect(screen.getByLabelText("Network 3")).toHaveAccessibleDescription(/already in the list/);
    expect(screen.getByLabelText("Network 1")).toBeValid();
    await user.click(screen.getByRole("button", { name: "Remove network 1" }));
    expect(screen.getByLabelText("Network 1")).toHaveValue("0.0.0.0/0");
    expect(screen.getByRole("button", { name: "Add a network" })).toHaveFocus();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("edits one of several stored networks, and discards it", async () => {
    const { user, server } = await open();
    server.serverSettings.changeAs({ trustedNetworks: [{ network: "192.0.2.1", note: "a" }, { network: "192.0.2.2", note: "b" }] });
    await user.click(nav().getByRole("link", { name: "Domains" }));
    await user.click(nav().getByRole("link", { name: "Settings" }));
    await user.type(await screen.findByLabelText("Note 2"), "!");
    expect(screen.getByLabelText("Note 1")).toHaveValue("a");
    expect(screen.getByLabelText("Note 2")).toHaveValue("b!");
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(screen.getByLabelText("Note 2")).toHaveValue("b");
    expect(save()).toBeDisabled();
  });

  it("takes at most 200 networks", async () => {
    const { user, server } = await open();
    const trustedNetworks = Array.from({ length: 199 }, (_, i) => ({ network: `192.0.2.${i}`, note: "" }));
    server.serverSettings.changeAs({ trustedNetworks });
    await user.click(nav().getByRole("link", { name: "Domains" }));
    await user.click(nav().getByRole("link", { name: "Settings" }));
    const add = await screen.findByText("Add a network");
    await waitFor(() => expect(add).toBeEnabled());
    await user.click(add);
    expect(add).toBeDisabled();
  }, 30_000);

  it("keeps the draft when someone else saved, and loads theirs on request", async () => {
    const { user, perUser, server } = await open();
    server.serverSettings.changeAs({ maxRecipientsPerHour: 77 });
    await user.clear(perUser);
    await user.type(perUser, "12");
    await user.click(save());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Someone else changed the settings");
    expect(perUser).toHaveValue("12");
    expect(save()).toBeDisabled();
    await user.click(within(alert).getByRole("button", { name: "Load the current settings" }));
    await waitFor(() => expect(screen.getByLabelText("Recipients per hour and user")).toHaveValue("77"));
    expect(screen.getByLabelText("Per user")).toHaveValue("10");
  });

  it("says that a save without an answer may have landed", async () => {
    const { user, perUser, fetchMock } = await open();
    const signals = hang(fetchMock, isSave);
    sessionTiming.requestMs = 150;
    await user.type(perUser, "1");
    await user.click(save());
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    for (const field of screen.getAllByRole("textbox")) expect(field).toBeDisabled();
    expect(await screen.findByRole("alert")).toHaveTextContent("may or may not be saved");
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
    expect(save()).toBeDisabled();
  });

  it("gives its requests up when the page closes", async () => {
    const { user, fetchMock } = await open();
    await user.click(nav().getByRole("link", { name: "Domains" }));
    const signals = hang(fetchMock, (url) => /\/api\/admin\/(settings|server)$/.test(url));
    await user.click(nav().getByRole("link", { name: "Settings" }));
    await waitFor(() => expect(signals).toHaveLength(2));
    await user.click(nav().getByRole("link", { name: "Domains" }));
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
  });

  it("can try again when reading the settings again fails", async () => {
    let broken = false;
    const { user, perUser } = await open((url, init) => (broken && url.endsWith("/api/admin/settings") && !isSave(url, init) ? problem(503, "x") : null));
    await user.type(perUser, "1");
    await user.click(save());
    await screen.findByText(/^Saved\./);
    await user.click(nav().getByRole("link", { name: "Domains" }));
    broken = true;
    await user.click(nav().getByRole("link", { name: "Settings" }));
    const alert = await screen.findByRole("alert");
    expect(screen.queryByText(/^Saved\./)).toBeNull();
    broken = false;
    await user.click(within(alert).getByRole("button", { name: "Load the current settings" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("can try again after an answer that isn't the server's", async () => {
    let odd = true;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/settings",
      intercept: (url) => (odd && /\/api\/admin\/(settings|server)$/.test(url) ? Response.json({ trustedNetworks: [], listeners: [] }) : null),
    });
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
    odd = false;
    for (const button of screen.getAllByRole("button", { name: "Try again" })) await user.click(button);
    expect(await screen.findByLabelText("Per user")).toHaveValue("10");
    expect(await within(section()).findByText("mail.rustpost.test")).toBeInTheDocument();
  });

  it("keeps the draft on another page, and asks before signing out with it", async () => {
    const { user, perUser } = await open();
    expect(asksBeforeUnload()).toBe(false);
    await user.type(perUser, "1");
    await user.click(nav().getByRole("link", { name: "Domains" }));
    expect(asksBeforeUnload()).toBe(true);
    await user.click(screen.getByRole("button", { name: /^Account:/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("What you changed in Settings is not saved yet.");
    await user.click(within(dialog).getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(nav().getByRole("link", { name: "Settings" }));
    expect(await screen.findByLabelText("Per user")).toHaveValue("101");
  });

  it("asks the server about the session after a 403, and lets a lost draft go", async () => {
    let demoted = false;
    const { user, perUser, fetchMock } = await open((url, init) => (demoted && isSave(url, init) ? problem(403, "admin.forbidden") : null));
    const usual = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const answer = await usual(input, init);
      if (!demoted || !String(input).endsWith("/api/admin/me")) return answer;
      return Response.json({ ...(await answer.json()), grants: [{ role: "domain_admin", scope: "example.org" }] });
    });
    await user.type(perUser, "1");
    demoted = true;
    await user.click(save());
    expect(await screen.findByText("Page not found")).toBeInTheDocument();
    expect(asksBeforeUnload()).toBe(false);
    await user.click(screen.getByRole("button", { name: /^Account:/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    expect(await screen.findByLabelText("Password")).toBeInTheDocument();
  });

  it("asks about the session when only the configuration is refused", async () => {
    let ended = false;
    const { user, perUser, requests } = await open((url) => (ended && url.endsWith("/api/admin/server") ? problem(401, "auth.required") : null));
    await user.type(perUser, "1");
    await user.click(nav().getByRole("link", { name: "Domains" }));
    ended = true;
    const asked = () => requests().filter((request) => request.endsWith("/me")).length;
    const before = asked();
    await user.click(nav().getByRole("link", { name: "Settings" }));
    await waitFor(() => expect(asked()).toBeGreaterThan(before));
  });

  it("shows how the server was started, also when that fails at first", async () => {
    let fail = true;
    const { user, server } = await open((url) => (fail && url.endsWith("/api/admin/server") ? problem(500, "server.error") : null));
    server.serverSettings.info = { ...server.serverSettings.info, queueWorker: false };
    const alert = await within(section()).findByRole("alert");
    // The settings above can be used all the same.
    expect(screen.getByLabelText("Per user")).toBeEnabled();
    fail = false;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await within(section()).findByText("mail.rustpost.test")).toBeInTheDocument();
    expect(section()).toHaveTextContent("Access for AI assistants (MCP): Off");
    expect(section()).toHaveTextContent("rustpost @ postgres:5432");
    expect(within(section()).getByText("Delivers outgoing mail").nextElementSibling).toHaveTextContent("No");
  });

  it("shows no answer whose switches aren't switches", async () => {
    let broken = {};
    const { user, server } = await open((url) =>
      url.endsWith("/api/admin/server") ? Response.json({ ...server.serverSettings.info, ...broken }) : null,
    );
    for (const change of [{ queueWorker: "false" }, { features: [{ name: "mcp", enabled: "false" }] }]) {
      broken = change;
      await user.click(nav().getByRole("link", { name: "Domains" }));
      await user.click(nav().getByRole("link", { name: "Settings" }));
      expect(await within(section()).findByRole("alert")).toBeInTheDocument();
    }
  });

  it("says that an older server has no settings to change", async () => {
    renderApp({ signedInAs: ADMIN, path: "/settings", intercept: (url) => (/\/api\/admin\/(settings|server)$/.test(url) ? problem(404, "not_found") : null) });
    expect(await screen.findByText(/Update the server first/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("region", { name: "Configuration file" })).toBeNull());
  });
});

