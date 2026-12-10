import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LogAnswer } from "../api/tracking.ts";
import { MockAdminServer } from "../mock/server.ts";
import { problem, renderApp } from "../test/renderApp.tsx";
import { lineText } from "./LogsPage.tsx";
import { logPolling } from "./poll.ts";

const ADMIN = "admin@rustpost.test";
const defaults = { ...logPolling };

beforeEach(() => {
  // Follow fast, so the tests wait for lines and not for the clock.
  logPolling.intervalMs = 25;
  logPolling.retryMs = 25;
});

afterEach(() => {
  Object.assign(logPolling, defaults);
  vi.unstubAllGlobals();
});

function logRequests(requests: () => string[]): URLSearchParams[] {
  return requests()
    .filter((request) => request.startsWith("GET /api/admin/logs"))
    .map((request) => new URLSearchParams(request.split("?")[1] ?? ""));
}

/**
 * A button of the page header. Searching the whole page by role computes the
 * accessible name of every line's Copy button, which takes seconds and made
 * slow CI runners time out.
 */
const headerButton = (name: string) =>
  within(screen.getByRole("heading", { name: "Logs" }).closest("header")!).getByRole("button", { name });

const lastLogRequest = (requests: () => string[]) => logRequests(requests).at(-1)!;
const lines = () => within(screen.getByRole("log", { name: "Server log" })).queryAllByRole("listitem");

async function logs(server: MockAdminServer, query = ""): Promise<LogAnswer> {
  const response = await server.handle(`/api/admin/logs${query}`);
  return (await response!.json()) as LogAnswer;
}

describe("logs", () => {
  it("shows the newest lines, then follows the log with the cursor", async () => {
    const { server, requests } = renderApp({ signedInAs: ADMIN, path: "/logs" });
    const nav = await screen.findByRole("navigation", { name: "Admin sections" });
    expect(within(nav).getByRole("link", { name: "Logs" })).toHaveAttribute("aria-current", "page");
    await waitFor(() => expect(lines().length).toBeGreaterThan(100));
    const first = logRequests(requests)[0]!;
    expect(first.has("since")).toBe(false);
    expect(first.get("limit")).toBe("200");

    // Which node this is, and that its log is neither complete nor durable.
    const note = screen.getByText(/This is the log of the server process that answered/).closest('[role="note"]')!;
    expect(note).toHaveTextContent(server.tracking.node);
    expect(note).toHaveTextContent("It keeps only its newest 2,000 lines, in memory: they are gone when newer lines replace them or the server restarts.");
    expect(note).toHaveTextContent("each request can reach a different one");
    expect(note).toHaveTextContent("journald or the container log");
    expect(screen.getByText("Following: new lines appear by themselves.")).toBeInTheDocument();

    const before = lines().length;
    server.tracking.appendLog({ level: "warn", target: "rp_smtp::session", message: "a line that just happened", fields: { peer: "192.0.2.7:50000" } });
    const fresh = (await screen.findByText("a line that just happened")).closest("li")!;
    expect(lines()).toHaveLength(before + 1);
    expect(lines().at(-1)).toBe(fresh);
    expect(fresh).toHaveTextContent(/\d\d:\d\d:\d\d\.\d{3} WARN rp_smtp::session a line that just happened peer=192\.0\.2\.7:50000/);
    // The level is a word, not a colour; the line reads left to right.
    expect(fresh).toHaveAttribute("data-level", "warn");
    expect(within(fresh).getByText("WARN")).toBeInTheDocument();
    expect(fresh.querySelector('[dir="ltr"]')).toHaveTextContent("a line that just happened");
    const followed = lastLogRequest(requests);
    expect(followed.get("since")).toBeTruthy();
    expect(followed.has("limit")).toBe(false);
  });

  it("filters by level, text and module on the server", async () => {
    const { user, server, requests } = renderApp({ signedInAs: ADMIN, path: "/logs" });
    await waitFor(() => expect(lines().length).toBeGreaterThan(100));

    await user.click(screen.getByRole("combobox", { name: "Level" }));
    await user.click(await screen.findByRole("option", { name: "Warnings and errors" }));
    await waitFor(() => expect(lastLogRequest(requests).get("level")).toBe("warn"));
    await waitFor(() => {
      expect(lines().length).toBeGreaterThan(5);
      for (const line of lines()) expect(["warn", "error"]).toContain(line.dataset.level);
    });
    // New lines below the level stay out; the ones at it come in.
    server.tracking.appendLog({ level: "info", message: "routine line" });
    server.tracking.appendLog({ level: "error", message: "something broke" });
    expect(await screen.findByText("something broke")).toBeInTheDocument();
    expect(screen.queryByText("routine line")).not.toBeInTheDocument();

    await user.type(screen.getByRole("searchbox", { name: "Text in the line" }), "Greylisted");
    await waitFor(() => expect(lastLogRequest(requests).get("q")).toBe("Greylisted"));
    await waitFor(() => {
      expect(lines().length).toBeGreaterThan(0);
      for (const line of lines()) expect(line).toHaveTextContent("greylisted");
    });
    // The filter starts over with the newest matching lines: no cursor of the old filter.
    const restart = logRequests(requests).find((request) => request.get("q") === "Greylisted")!;
    expect(restart.has("since")).toBe(false);
    expect(restart.get("level")).toBe("warn");

    await user.clear(screen.getByRole("searchbox", { name: "Text in the line" }));
    await user.type(screen.getByLabelText("Module"), "rp_dns");
    await waitFor(() => expect(lastLogRequest(requests).get("target")).toBe("rp_dns"));
    await waitFor(() => {
      expect(lines().length).toBeGreaterThan(0);
      for (const line of lines()) expect(line).toHaveTextContent("ERROR rp_dns lookup failed");
    });

    await user.type(screen.getByRole("searchbox", { name: "Text in the line" }), "no line says this");
    expect(await screen.findByText("No lines match")).toBeInTheDocument();
  });

  it("pauses and resumes without losing lines", async () => {
    // A small initial window exercises the same cursor with fewer rows for jsdom to render.
    logPolling.firstLines = 3;
    const { user, server, requests } = renderApp({ signedInAs: ADMIN, path: "/logs" });
    await waitFor(() => expect(lines()).toHaveLength(logPolling.firstLines));

    await user.click(headerButton("Pause"));
    expect(screen.getByText("Paused: new lines aren't fetched.")).toBeInTheDocument();
    const sent = logRequests(requests).length;
    const shown = lines().length;
    server.tracking.appendLog({ message: "logged while paused" });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(logRequests(requests).length).toBeLessThanOrEqual(sent + 1);
    const settled = logRequests(requests).length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(logRequests(requests)).toHaveLength(settled);
    expect(screen.queryByText("logged while paused")).not.toBeInTheDocument();
    expect(lines()).toHaveLength(shown);

    await user.click(headerButton("Resume"));
    expect(await screen.findByText("logged while paused")).toBeInTheDocument();
    expect(lines()).toHaveLength(shown + 1);
    expect(screen.getByText("Following: new lines appear by themselves.")).toBeInTheDocument();
    expect(screen.queryByText("Lines are missing here.")).not.toBeInTheDocument();
  });

  it("copies a line as text", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/logs" });
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    await waitFor(() => expect(lines().length).toBeGreaterThan(100));
    const line = server.tracking.appendLog({ level: "error", target: "rp_smtp::queue", message: "delivery failed", fields: { rcpt: "eva@remote.test", reply: "550 5.9.9 mailbox is gone" } });
    const item = (await screen.findByText("550 5.9.9 mailbox is gone")).closest("li")!;
    await user.click(within(item).getByRole("button", { name: /^Copy the line "delivery failed" of / }));
    expect(writeText).toHaveBeenLastCalledWith(`${line.time} ERROR rp_smtp::queue: delivery failed rcpt=eva@remote.test reply="550 5.9.9 mailbox is gone"`);
    expect(await screen.findByText("Line copied.")).toBeInTheDocument();
    expect(lineText({ seq: 1, time: "2026-11-27T10:00:00.123Z", level: "info", target: "rp_smtp", message: "message accepted", fields: { peer: "192.0.2.7:50000", note: "" } })).toBe(
      '2026-11-27T10:00:00.123Z INFO rp_smtp: message accepted peer=192.0.2.7:50000 note=""',
    );
  });

  it("marks the gap when the answer says the log started over", async () => {
    const { server, requests } = renderApp({ signedInAs: ADMIN, path: "/logs" });
    await waitFor(() => expect(lines().length).toBeGreaterThan(100));
    const oldNode = server.tracking.node;
    const shown = lines().length;
    expect(screen.queryByText("Lines are missing here.")).not.toBeInTheDocument();

    server.tracking.restartNode();
    const gap = (await screen.findByText("Lines are missing here.")).closest("li")!;
    expect(gap).toHaveTextContent("The server restarted, another node answered, or the log moved on faster than this page could follow.");
    // The old lines stay above the gap; the new node's lines follow it.
    const all = lines();
    expect(all.indexOf(gap)).toBe(shown);
    expect(all.length).toBeGreaterThan(shown + 1);
    expect(all.at(-1)).toHaveTextContent("INFO rp_server listening");
    expect(server.tracking.node).not.toBe(oldNode);
    await waitFor(() => expect(screen.getByText(/This is the log of the server process that answered/).closest('[role="note"]')).toHaveTextContent(server.tracking.node));

    // One gap, not one per request: the page follows the new node from here.
    server.tracking.appendLog({ message: "after the restart" });
    expect(await screen.findByText("after the restart")).toBeInTheDocument();
    expect(screen.getAllByText("Lines are missing here.")).toHaveLength(1);
    expect(lastLogRequest(requests).get("since")).toBeTruthy();
  });

  it("follows again from Try again on an error, even while paused", async () => {
    let fail = true;
    const { user, server } = renderApp({
      signedInAs: ADMIN,
      path: "/logs",
      intercept: (url) => (fail && url.includes("/api/admin/logs") ? problem(500, "server.error") : null),
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The server had a problem. Try again later.");
    await user.click(headerButton("Pause"));
    fail = false;
    server.tracking.appendLog({ message: "after the error" });
    await user.click(within(screen.getByRole("alert")).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("after the error")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Following: new lines appear by themselves.");
  });

  it("keeps trying after a failed request and shows the error meanwhile", async () => {
    let fail = false;
    const { server } = renderApp({
      signedInAs: ADMIN,
      path: "/logs",
      intercept: (url) => (fail && url.includes("/api/admin/logs") ? problem(500, "server.error") : null),
    });
    await waitFor(() => expect(lines().length).toBeGreaterThan(100));
    fail = true;
    await waitFor(() => expect(screen.getByText("The server had a problem. Try again later.")).toBeInTheDocument());
    server.tracking.appendLog({ message: "logged during the outage" });
    fail = false;
    expect(await screen.findByText("logged during the outage")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("The server had a problem. Try again later.")).not.toBeInTheDocument());
  });
});

describe("logs when the session refuses", () => {
  it("doesn't ask who is signed in while the log follows normally", async () => {
    const { requests } = renderApp({ signedInAs: ADMIN, path: "/logs" });
    await waitFor(() => expect(lines().length).toBeGreaterThan(100));
    const asked = requests().filter((request) => request === "GET /api/admin/me").length;
    const polls = logRequests(requests).length;
    await waitFor(() => expect(logRequests(requests).length).toBeGreaterThan(polls + 3));
    expect(requests().filter((request) => request === "GET /api/admin/me")).toHaveLength(asked);
  });

  const STOPPED = "The server refused the request for the log, so the lines shown so far were cleared. Try again to start over from the newest lines.";
  const adminQuestions = (requests: () => string[]) => requests().filter((request) => request === "GET /api/admin/me").length;

  /** The page after a refusal that left the console open: stopped, and saying so. */
  async function expectStopped(requests: () => string[]) {
    expect(await screen.findByRole("alert")).toHaveTextContent(STOPPED);
    expect(screen.getByRole("status")).toHaveTextContent("Stopped: the server refused the last request.");
    expect(headerButton("Resume")).toBeInTheDocument();
    expect(lines()).toHaveLength(0);
    expect(within(screen.getByRole("log", { name: "Server log" })).getByText("Stopped")).toBeInTheDocument();
    // Neither the role nor the session is blamed: the gate kept the console.
    expect(screen.queryByText("Your admin role doesn't allow this.")).not.toBeInTheDocument();
    const sent = logRequests(requests).length;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(logRequests(requests)).toHaveLength(sent);
    return sent;
  }

  it("stops after a proxy's 403 while the server still calls the admin an admin, and starts over on Try again", async () => {
    const state = { refuse: false };
    const { user, server, requests } = renderApp({
      signedInAs: ADMIN,
      path: "/logs",
      intercept: (url) => (state.refuse && url.includes("/api/admin/logs") ? new Response("blocked", { status: 403 }) : null),
    });
    await waitFor(() => expect(lines().length).toBeGreaterThan(100));
    state.refuse = true;
    const sent = await expectStopped(requests);
    // The gate asked and kept the console of the same admin.
    expect(screen.getByRole("navigation", { name: "Admin sections" })).toBeInTheDocument();

    state.refuse = false;
    server.tracking.appendLog({ message: "after the refusal" });
    const asked = adminQuestions(requests);
    await user.click(within(screen.getByRole("alert")).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("after the refusal")).toBeInTheDocument();
    // The stream starts over, without the cursor of the run that was refused...
    expect(logRequests(requests)[sent]!.get("since")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Following: new lines appear by themselves.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // ...the first answer makes the gate ask whose session it is, once.
    await waitFor(() => expect(adminQuestions(requests)).toBe(asked + 1));
    const polls = logRequests(requests).length;
    await waitFor(() => expect(logRequests(requests).length).toBeGreaterThan(polls + 3));
    expect(adminQuestions(requests)).toBe(asked + 1);
  });

  it("stops after a 401 while the gate can't reach the server, and follows the account signed in by then", async () => {
    const state = { offline: false, refuse: false };
    const { user, server, requests } = renderApp({
      signedInAs: ADMIN,
      path: "/logs",
      intercept: (url) => {
        if (state.offline && url.endsWith("/api/admin/me")) return Promise.reject(new TypeError("offline")) as unknown as Response;
        return state.refuse && url.includes("/api/admin/logs") ? problem(401, "auth.required") : null;
      },
    });
    await waitFor(() => expect(lines().length).toBeGreaterThan(100));
    state.offline = true;
    state.refuse = true;
    const sent = await expectStopped(requests);
    expect(screen.queryByText("Your session has ended. Sign in again.")).not.toBeInTheDocument();

    // Meanwhile another server administrator signed in with the same browser.
    server.signInAs("priya@rustpost.test");
    state.refuse = false;
    state.offline = false;
    // Resume in the header starts over too.
    await user.click(headerButton("Resume"));
    await waitFor(() => expect(logRequests(requests).length).toBeGreaterThan(sent));
    expect(logRequests(requests)[sent]!.get("since")).toBeNull();
    expect(await screen.findByRole("button", { name: "Account: Priya Natarajan" })).toBeInTheDocument();
  });

  it("follows again when the user goes back to refused filters after other filters got an answer", async () => {
    const state = { refuse: false };
    const { user, server, requests } = renderApp({
      signedInAs: ADMIN,
      path: "/logs",
      intercept: (url) =>
        state.refuse && url.includes("/api/admin/logs") && !url.includes("level=") ? new Response("blocked", { status: 403 }) : null,
    });
    const pick = async (name: string) => {
      await user.click(screen.getByRole("combobox", { name: "Level" }));
      await user.click(await screen.findByRole("option", { name }));
    };
    await waitFor(() => expect(lines().length).toBeGreaterThan(100));
    // All levels (A) is refused; Errors only (B) is not.
    state.refuse = true;
    await expectStopped(requests);
    await pick("Errors only");
    expect(await screen.findByText("Following: new lines appear by themselves.")).toBeInTheDocument();
    await waitFor(() => expect(logRequests(requests).at(-1)!.get("level")).toBe("error"));
    state.refuse = false;
    await pick("All levels");
    server.tracking.appendLog({ message: "back on all levels" });
    expect(await screen.findByText("back on all levels")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Following: new lines appear by themselves.");
    expect(headerButton("Pause")).toBeInTheDocument();
    expect(screen.queryByText(STOPPED)).not.toBeInTheDocument();
  });

  it("starts over on other filters without the refusal, and asks again when the user goes back to the refused ones", async () => {
    const state = { refuse: false, hold: false };
    const { user, requests } = renderApp({
      signedInAs: ADMIN,
      path: "/logs",
      intercept: (url) => {
        if (!url.includes("/api/admin/logs")) return null;
        // Errors only (B) never gets an answer.
        if (state.hold && url.includes("level=error")) return new Promise<Response>(() => {}) as unknown as Response;
        return state.refuse && !url.includes("level=") ? new Response("blocked", { status: 403 }) : null;
      },
    });
    const pick = async (name: string) => {
      await user.click(screen.getByRole("combobox", { name: "Level" }));
      await user.click(await screen.findByRole("option", { name }));
    };
    await waitFor(() => expect(lines().length).toBeGreaterThan(100));
    state.refuse = true;
    state.hold = true;
    await expectStopped(requests);
    await pick("Errors only");
    await waitFor(() => expect(logRequests(requests).at(-1)!.get("level")).toBe("error"));
    // Other filters, no answer yet: following, without the earlier refusal or any other error.
    expect(screen.getByRole("status")).toHaveTextContent("Following: new lines appear by themselves.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(headerButton("Pause")).toBeInTheDocument();
    // Back on the refused filters: a new run asks again, and stops again when refused.
    const before = logRequests(requests).length;
    await pick("All levels");
    await waitFor(() => expect(logRequests(requests).length).toBe(before + 1));
    expect(logRequests(requests).at(-1)!.get("level")).toBeNull();
    await expectStopped(requests);
    expect(logRequests(requests)).toHaveLength(before + 1);
  });

  it("ignores a refusal that arrives after the user paused", async () => {
    let hold = false;
    let refuse: (() => void) | null = null;
    const { user, requests } = renderApp({
      signedInAs: ADMIN,
      path: "/logs",
      intercept: (url) => {
        if (!hold || !url.includes("/api/admin/logs")) return null;
        hold = false;
        return new Promise<Response>((resolve) => {
          refuse = () => resolve(new Response("blocked", { status: 403 }));
        }) as unknown as Response;
      },
    });
    await waitFor(() => expect(lines().length).toBeGreaterThan(100));
    hold = true;
    await waitFor(() => expect(refuse).not.toBeNull());
    await user.click(headerButton("Pause"));
    const shown = lines().length;
    const sent = logRequests(requests).length;
    refuse!();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(screen.getByRole("status")).toHaveTextContent("Paused: new lines aren't fetched.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(lines()).toHaveLength(shown);
    expect(logRequests(requests)).toHaveLength(sent);
  });

  it("starts nothing when an answer arrives after the user paused", async () => {
    let hold = false;
    let release: (() => void) | null = null;
    const { user, server, requests } = renderApp({
      signedInAs: ADMIN,
      path: "/logs",
      intercept: (url, init) => {
        if (!hold || !url.includes("/api/admin/logs")) return null;
        hold = false;
        // The server answers; the answer reaches the page only when released, whatever the signal says.
        const answer = server.handle(url, { ...init, signal: undefined });
        return new Promise<Response>((resolve) => {
          release = () => void answer.then((response) => resolve(response!));
        }) as unknown as Response;
      },
    });
    await waitFor(() => expect(lines().length).toBeGreaterThan(100));
    hold = true;
    await waitFor(() => expect(release).not.toBeNull());
    await user.click(headerButton("Pause"));
    const sent = logRequests(requests).length;
    release!();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(logRequests(requests)).toHaveLength(sent);
  });
});

describe("mock log", () => {
  it("answers with the newest lines, then only what is new, and resets on a foreign cursor", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    const first = await logs(server, "?limit=10");
    expect(first).toMatchObject({ node: server.tracking.node, capacity: 2000, reset: false });
    expect(first.items).toHaveLength(10);
    expect(first.items.map((line) => line.seq)).toEqual([...first.items.map((line) => line.seq)].sort((a, b) => a - b));
    expect(Object.keys(first.items[0]!).sort()).toEqual(["fields", "level", "message", "seq", "target", "time"]);
    for (const value of Object.values(first.items[0]!.fields)) expect(typeof value).toBe("string");

    const idle = await logs(server, `?since=${first.nextCursor}`);
    expect(idle).toMatchObject({ reset: false, items: [] });
    expect(idle.nextCursor).toBe(first.nextCursor);

    for (let index = 0; index < 5; index += 1) server.tracking.appendLog({ message: `line ${index}`, level: index === 2 ? "error" : "info", target: index === 3 ? "rp_smtp::session" : "rp_imap" });
    const next = await logs(server, `?since=${first.nextCursor}&limit=3`);
    expect(next.items.map((line) => line.message)).toEqual(["line 0", "line 1", "line 2"]);
    const rest = await logs(server, `?since=${next.nextCursor}`);
    expect(rest.items.map((line) => line.message)).toEqual(["line 3", "line 4"]);

    // level is the least severe wanted; target matches a module and what is below it.
    expect((await logs(server, `?since=${first.nextCursor}&level=warn`)).items.map((line) => line.message)).toEqual(["line 2"]);
    expect((await logs(server, `?since=${first.nextCursor}&target=rp_smtp`)).items.map((line) => line.message)).toEqual(["line 3"]);
    expect((await logs(server, `?since=${first.nextCursor}&target=rp_sm`)).items).toEqual([]);
    expect((await logs(server, "?q=LINE%204")).items.map((line) => line.message)).toEqual(["line 4"]);
    for (const line of (await logs(server, "?level=error")).items) expect(line.level).toBe("error");
    expect((await logs(server, "?q=%5Bredacted%5D")).items.length).toBeGreaterThan(0);

    // An unreadable cursor is a reset, not an error; so is another node's.
    const garbage = await logs(server, "?since=not-a-cursor&limit=4");
    expect(garbage.reset).toBe(true);
    expect(garbage.items.map((line) => line.message).slice(-2)).toEqual(["line 3", "line 4"]);
    server.tracking.restartNode();
    const restarted = await logs(server, `?since=${rest.nextCursor}`);
    expect(restarted.reset).toBe(true);
    expect(restarted.node).not.toBe(first.node);
    expect(restarted.items.length).toBeGreaterThan(0);
    expect((await logs(server, `?since=${restarted.nextCursor}`)).reset).toBe(false);

    expect((await server.handle("/api/admin/logs?level=loud"))!.status).toBe(422);
    expect((await server.handle("/api/admin/logs?limit=0"))!.status).toBe(422);
    expect((await logs(server, "?limit=5000")).items.length).toBeLessThanOrEqual(1000);
  });

  it("resets when the lines after the cursor were overwritten", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    const first = await logs(server, "?limit=1");
    for (let index = 0; index < 1990; index += 1) server.tracking.appendLog();
    expect((await logs(server, `?since=${first.nextCursor}&limit=1`)).reset).toBe(false);
    for (let index = 0; index < 20; index += 1) server.tracking.appendLog();
    const late = await logs(server, `?since=${first.nextCursor}&limit=5`);
    expect(late.reset).toBe(true);
    expect(late.items).toHaveLength(5);
  });

  it("keeps logging as time passes in the dev mock", async () => {
    let now = Date.parse("2026-11-27T10:00:00Z");
    const server = new MockAdminServer({ now: () => now, liveLog: true });
    server.signInAs(ADMIN);
    const first = await logs(server);
    expect((await logs(server, `?since=${first.nextCursor}`)).items).toEqual([]);
    now += 30_000;
    const later = await logs(server, `?since=${first.nextCursor}`);
    expect(later.reset).toBe(false);
    expect(later.items.length).toBeGreaterThan(5);
    expect(later.items.length).toBeLessThan(60);
    for (const line of later.items) expect(Date.parse(line.time)).toBeGreaterThan(now - 30_000);
  });
});
