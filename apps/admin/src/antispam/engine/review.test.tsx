import { ProblemError } from "@rustpost/jmap-client";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../../api/bayes.ts";
import { engineApi } from "../../api/engine.ts";
import { MockAdminServer } from "../../mock/server.ts";
import { problem, renderApp } from "../../test/renderApp.tsx";
import { newer } from "./jobsController.ts";
import { POLLING } from "./poller.ts";
import { TimeoutError } from "./settingsController.ts";
import { timed } from "./timed.ts";

/**
 * One test per case a review found (each failed before its fix), and for
 * guards no other test exercised.
 */

const ADMIN = "admin@rustpost.test";
const API = "/api/admin/antispam/engine";
const saved = { ...POLLING };

beforeEach(() => {
  POLLING.modelMs = 30;
  POLLING.jobsMs = 60_000;
  POLLING.statsMs = 60_000;
});
afterEach(() => {
  Object.assign(POLLING, saved);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Fetch = ReturnType<typeof renderApp>["fetchMock"];
const calls = (fetchMock: Fetch, method: string, path: string) =>
  fetchMock.mock.calls.filter(([input, init]) => (init?.method ?? "GET") === method && new URL(String(input), "http://x").pathname === path);
const jsonAnswer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

describe("fetchFile", () => {
  it("fails with the problem of an error answer, and asks only once", async () => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ code: "server.error" }), { status: 503, headers: { "Content-Type": "application/problem+json" } }),
    );
    vi.stubGlobal("fetch", fetch);
    await expect(engineApi.exportDocument()).rejects.toBeInstanceOf(ProblemError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("timed", () => {
  it("gives up after its limit with a TimeoutError, and passes an outer abort on", async () => {
    vi.useFakeTimers();
    const hang = (signal: AbortSignal) =>
      new Promise<never>((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    const late = timed(hang, { limitMs: 100 });
    const caught = late.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(100);
    expect(await caught).toBeInstanceOf(TimeoutError);
    const outer = new AbortController();
    const cancelled = timed(hang, { limitMs: 100, signal: outer.signal }).catch((error: unknown) => error);
    outer.abort();
    expect(await cancelled).toBeInstanceOf(DOMException);
  });
});

describe("import of another server's configuration", () => {
  async function call(server: MockAdminServer, method: string, path: string, body?: unknown) {
    const response = (await server.handle(`http://localhost${path}`, {
      method,
      headers: { "Content-Type": "application/json", "X-RustPost-Request": "1", Accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }))!;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the test reads whatever the mock answered
    return { status: response.status, json: (response.status === 204 ? {} : await response.json()) as Record<string, any> };
  }

  it("imports another Rspamd host without the saved password and says so; the same host keeps it", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    const first = await call(server, "GET", `${API}/settings`);
    const settings = { ...first.json.settings, rspamd: { ...first.json.settings.rspamd, password: "secret" } };
    const savedSettings = await call(server, "PUT", `${API}/settings`, { settings, expectedVersion: first.json.version });
    const exported = await call(server, "GET", `${API}/export`);
    const same = await call(server, "POST", `${API}/import`, { document: exported.json, expectedVersion: savedSettings.json.version });
    expect(same.json).toMatchObject({ rspamdPasswordCleared: false });
    expect(server.engine.document.rspamd.password).toBe("secret");
    const other = {
      ...exported.json,
      settings: { ...exported.json.settings, rspamd: { ...exported.json.settings.rspamd, url: "http://rspamd.other.example:11333" } },
    };
    const imported = await call(server, "POST", `${API}/import`, { document: other, expectedVersion: same.json.version });
    expect(imported.status).toBe(200);
    expect(imported.json).toMatchObject({ rspamdPasswordCleared: true });
    expect(server.engine.document.rspamd.password).toBe("");
  });

  it("tells the administrator to set the Rspamd password again", async () => {
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/antispam/backup",
      intercept: (url, init) =>
        url.endsWith("/import") && init.method === "POST"
          ? jsonAnswer({ version: 2, domainPolicies: 0, skippedDomains: [], senders: [], rspamdPasswordCleared: true })
          : null,
    });
    await screen.findByRole("button", { name: "Download the configuration" });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await user.upload(input, new File([JSON.stringify({ format: "rustpost-spam-config" })], "other.json", { type: "application/json" }));
    const dialog = await screen.findByRole("dialog", { name: "Import this configuration?" });
    await user.click(within(dialog).getByRole("button", { name: "Import" }));
    const result = await screen.findByRole("region", { name: "Import result" });
    expect(within(result).getByText(/Set the Rspamd password again in the Rspamd tab/)).toBeInTheDocument();
  });

  it("is not offered while there are unsaved settings", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/antispam/content" });
    await user.click(await screen.findByRole("switch", { name: "Observe only" }));
    await user.click(screen.getByRole("tab", { name: "Export and import" }));
    expect(await screen.findByText(/Save or discard them before importing/)).toBeInTheDocument();
    expect(document.querySelector<HTMLInputElement>('input[type="file"]')).toBeDisabled();
  });
});

describe("disagreements", () => {
  const page = (id: string, next: string | null) => ({
    items: [
      {
        id,
        traceId: null,
        at: "2026-12-15T10:00:00Z",
        sender: "a@b.example",
        subject: id,
        native: "inbox",
        rspamd: "junk",
        nativeScore: 1,
        rspamdScore: 7,
        primary: "native",
        detail: {},
      },
    ],
    next,
  });

  it("shows a failed page with a retry, which asks for that page again", async () => {
    let more = 0;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/antispam/rspamd",
      intercept: (url) => {
        if (!url.includes("/disagreements")) return null;
        if (!url.includes("after=")) return jsonAnswer(page("d1", "c1"));
        more += 1;
        return more === 1 ? problem(503, "server.error") : jsonAnswer(page("d2", null));
      },
    });
    const table = await screen.findByRole("table", { name: "Disagreements" });
    await user.click(screen.getByRole("button", { name: "Show more" }));
    const alert = await screen.findByText(/More disagreements could not be loaded/);
    await user.click(within(alert.closest<HTMLElement>("[role=alert]")!).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(3));
    expect(more).toBe(2);
  });

  it("shows a failed first page with a retry", async () => {
    let first = 0;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/antispam/rspamd",
      intercept: (url) => (url.includes("/disagreements") ? (++first === 1 ? problem(503, "server.error") : jsonAnswer(page("d1", null))) : null),
    });
    const alert = await screen.findByText(/The disagreements could not be loaded/);
    await user.click(within(alert.closest<HTMLElement>("[role=alert]")!).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("table", { name: "Disagreements" })).toBeInTheDocument();
  });
});

describe("quarantine", () => {
  it("takes away a message someone else released meanwhile", async () => {
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/quarantine",
      intercept: (url, init) => (url.endsWith("/release") && init.method === "POST" ? problem(404, "not_found") : null),
    });
    const table = await screen.findByRole("table", { name: "Held messages" });
    const before = within(table).getAllByRole("row").length;
    await user.click(within(table).getByRole("button", { name: "Release Your account is limited" }));
    const dialog = await screen.findByRole("dialog", { name: "Release this message?" });
    await user.click(within(dialog).getByRole("button", { name: "Release" }));
    expect(await screen.findByText(/This message is not held any more/)).toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByRole("table", { name: "Held messages" })).getAllByRole("row")).toHaveLength(before - 1));
  });

  it("drops a list answer for a filter it has moved past", async () => {
    const slow = deferred<Response>();
    let firstAnswered = false;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/quarantine",
      intercept: (url) => {
        if (!url.includes("/quarantine?")) return null;
        if (url.includes("domain=")) return jsonAnswer({ items: [], next: null });
        if (firstAnswered) return null;
        firstAnswered = true;
        return slow.promise as unknown as Response;
      },
    });
    await user.click(await screen.findByRole("combobox", { name: "Domain" }));
    await user.click(await screen.findByRole("option", { name: "acme.example" }));
    await screen.findByText("Nothing is held");
    slow.resolve(
      jsonAnswer({
        items: [
          {
            id: "old",
            rcpt: "x@rustpost.test",
            sender: "s@x.example",
            subject: "From the old filter",
            score: 9,
            reason: "score",
            traceId: null,
            size: 1,
            createdAt: "2026-12-15T10:00:00Z",
            expiresAt: "2026-12-30T10:00:00Z",
            state: "held",
          },
        ],
        next: null,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText("From the old filter")).not.toBeInTheDocument();
  });

  it("shows each message once across pages, and offers no release unless it is held", async () => {
    const entry = (id: string, state = "held") => ({
      id,
      rcpt: "ana@rustpost.test",
      sender: "s@x.example",
      subject: `Subject ${id}`,
      score: 9,
      reason: "score",
      traceId: null,
      size: 1,
      createdAt: "2026-12-15T10:00:00Z",
      expiresAt: "2026-12-30T10:00:00Z",
      state,
    });
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/quarantine",
      intercept: (url) => {
        if (!url.includes("/quarantine?")) return null;
        return url.includes("after=")
          ? jsonAnswer({ items: [entry("b"), entry("c")], next: null })
          : jsonAnswer({ items: [entry("a", "releasing"), entry("b")], next: "cursor" });
      },
    });
    const table = await screen.findByRole("table", { name: "Held messages" });
    expect(within(table).getByRole("button", { name: "Release Subject a" })).toBeDisabled();
    expect(within(table).getByRole("button", { name: "Release Subject b" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(4));
  });
});

describe("rules", () => {
  it("does not open the restore dialog with an earlier save's error", async () => {
    let fail = true;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/antispam/rules",
      intercept: (url, init) => (fail && url.endsWith("/engine/settings") && init.method === "PUT" ? problem(503, "server.error") : null),
    });
    const weight = await screen.findByRole("textbox", { name: "Weight of HTML_ONLY" });
    await user.clear(weight);
    await user.type(weight, "2");
    const bar = screen.getByRole("region", { name: "Unsaved content filter settings" });
    await user.click(within(bar).getByRole("button", { name: "Save changes" }));
    await within(bar).findByRole("alert");
    fail = false;
    await user.click(screen.getByRole("button", { name: "Restore HTML_ONLY to its default, weight 0.5" }));
    await user.click(screen.getByRole("button", { name: "Restore default weights" }));
    const dialog = await screen.findByRole("dialog", { name: "Restore default weights?" });
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("model training", () => {
  const failedJob = {
    id: "j1",
    kind: "train-model",
    state: "failed",
    params: {},
    progress: {},
    error: "not enough samples",
    createdBy: ADMIN,
    createdAt: "2026-12-15T10:00:00Z",
    updatedAt: "2026-12-15T10:00:01Z",
  };

  it("says when a training it started failed", async () => {
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/antispam/classifiers",
      intercept: (url) => (/\/engine\/jobs\/[^/]+$/.test(new URL(url, "http://x").pathname) ? jsonAnswer(failedJob) : null),
    });
    await user.click(await screen.findByRole("button", { name: "Train now" }));
    expect(await screen.findByText(/The training failed/)).toHaveTextContent("not enough samples");
    await waitFor(() => expect(screen.getByRole("button", { name: "Train now" })).toBeEnabled());
  });

  it("stops following a training it cannot read, and says so", async () => {
    let reads = 0;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/antispam/classifiers",
      intercept: (url) => (/\/engine\/jobs\/[^/]+$/.test(new URL(url, "http://x").pathname) ? (reads++, problem(503, "server.error")) : null),
    });
    await user.click(await screen.findByRole("button", { name: "Train now" }));
    expect(await screen.findByText(/The training could not be followed/)).toBeInTheDocument();
    const after = reads;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(reads).toBe(after);
  });

  it("offers no training below the minimum samples", async () => {
    renderApp({
      signedInAs: ADMIN,
      path: "/antispam/classifiers",
      intercept: (url) =>
        new URL(url, "http://x").pathname === `${API}/models`
          ? jsonAnswer({ items: [], corpus: { spam: 10, ham: 10, newest: null }, minSamples: 500, dimensionBits: 18, installedVersion: null })
          : null,
    });
    expect(await screen.findByText(/There are not enough samples yet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Train now" })).toBeDisabled();
  });
});

describe("jobs", () => {
  it("never shows a running job as queued again (a late 202 answer)", () => {
    const base = {
      id: "j",
      kind: "train-mailbox",
      params: {},
      error: null,
      createdBy: "a",
      createdAt: "2026-12-15T10:00:00Z",
      updatedAt: "2026-12-15T10:00:00Z",
    };
    const running = { ...base, state: "running", progress: { processed: 0 } } as Job;
    const queued = { ...base, state: "queued", progress: null } as Job;
    expect(newer(running, queued)).toBe(false);
    expect(newer(queued, running)).toBe(true);
  });

  it("refuses a file over 100 MB before sending it", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/training" });
    await screen.findByRole("list", { name: "Training jobs" });
    const big = new File(["x"], "huge.mbox");
    Object.defineProperty(big, "size", { value: 101 * 1024 * 1024 });
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, big);
    expect(screen.getByText("The file is too large (at most 100 MB).")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Learn from the file" })).toBeDisabled();
    expect(calls(fetchMock, "POST", `${API}/train`)).toHaveLength(0);
  });
});

describe("reputation", () => {
  it("shows the sender it reset even when an older lookup answers later", async () => {
    const slow = deferred<Response>();
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/antispam/reputation",
      intercept: (url) => (url.includes("/reputation?") && url.includes("partner.example") ? (slow.promise as unknown as Response) : null),
    });
    await user.type(await screen.findByRole("textbox", { name: "Sender" }), "bo@partner.test");
    await user.click(screen.getByRole("button", { name: "Look up" }));
    const result = await screen.findByRole("region", { name: "Reputation of bo@partner.test" });
    // A second lookup is on its way when the shown sender is reset.
    await user.click(screen.getByRole("combobox", { name: "Kind" }));
    await user.click(await screen.findByRole("option", { name: "Domain" }));
    await user.clear(screen.getByRole("textbox", { name: "Sender" }));
    await user.type(screen.getByRole("textbox", { name: "Sender" }), "partner.example");
    await user.click(screen.getByRole("button", { name: "Look up" }));
    await user.click(within(result).getByRole("button", { name: "Reset reputation" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Reset" }));
    expect(await screen.findByText(/The filter knows nothing about this sender/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    slow.resolve(jsonAnswer({ kind: "domain", key: "partner.example", items: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("region", { name: "Reputation of bo@partner.test" })).toBeInTheDocument();
  });
});

describe("reputation reset target", () => {
  it("resets the sender the dialog was opened for when another lookup answers", async () => {
    const slow = deferred<Response>();
    const { user, fetchMock } = renderApp({
      signedInAs: ADMIN,
      path: "/antispam/reputation",
      intercept: (url) => (url.includes("/reputation?") && url.includes("partner.example") ? (slow.promise as unknown as Response) : null),
    });
    await user.type(await screen.findByRole("textbox", { name: "Sender" }), "bo@partner.test");
    await user.click(screen.getByRole("button", { name: "Look up" }));
    const result = await screen.findByRole("region", { name: "Reputation of bo@partner.test" });
    await user.click(screen.getByRole("combobox", { name: "Kind" }));
    await user.click(await screen.findByRole("option", { name: "Domain" }));
    await user.clear(screen.getByRole("textbox", { name: "Sender" }));
    await user.type(screen.getByRole("textbox", { name: "Sender" }), "partner.example");
    await user.click(screen.getByRole("button", { name: "Look up" }));
    await user.click(within(result).getByRole("button", { name: "Reset reputation" }));
    const dialog = await screen.findByRole("dialog");
    // The domain's answer arrives while the dialog is open.
    slow.resolve(
      jsonAnswer({
        kind: "domain",
        key: "partner.example",
        items: [{ org: null, messages: 4, spamReports: 3, hamReports: 0, bad: true, good: false, updatedAt: null }],
      }),
    );
    await screen.findByRole("region", { name: "Reputation of partner.example", hidden: true });
    expect(within(dialog).getByText("bo@partner.test")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(calls(fetchMock, "DELETE", `${API}/reputation`)).toHaveLength(1));
    const [, init] = calls(fetchMock, "DELETE", `${API}/reputation`)[0]!;
    expect(JSON.parse(String(init?.body))).toEqual({ kind: "address", key: "bo@partner.test" });
  });
});

describe("statistics", () => {
  it("says a read took too long", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderApp({
      signedInAs: ADMIN,
      path: "/antispam/stats",
      intercept: (url, init) =>
        url.endsWith("/engine/stats")
          ? (new Promise<Response>((_resolve, reject) =>
              init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))),
            ) as unknown as Response)
          : null,
    });
    await screen.findByText(/Numbers of this server since it started/);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await screen.findByText("The server took too long to answer. Try again.")).toBeInTheDocument();
  });
});

describe("domain spam policy", () => {
  it("retries a failed load and checks that quarantine sits between Junk and refusing", async () => {
    let first = true;
    const { user, fetchMock } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url) => (first && url.endsWith("/engine/domains/example.org") ? ((first = false), problem(503, "server.error")) : null),
    });
    const alert = await screen.findByText("The domain's spam settings can't be loaded.");
    await user.click(within(alert.closest<HTMLElement>("[role=alert]")!).getByRole("button", { name: "Try again" }));
    const section = (await screen.findByRole("heading", { name: "Spam filter" })).closest<HTMLElement>("section")!;
    await user.type(await within(section).findByRole("textbox", { name: "Deliver to Junk at a score of" }), "6");
    await user.type(within(section).getByRole("textbox", { name: "Refuse at a score of" }), "12");
    await user.click(within(section).getByRole("combobox", { name: "Quarantine" }));
    await user.click(await screen.findByRole("option", { name: "Hold from a score of…" }));
    await user.type(within(section).getByRole("textbox", { name: "Hold in quarantine at a score of" }), "15");
    await user.click(within(section).getByRole("button", { name: "Save" }));
    expect(within(section).getByText("Hold from a score between the one for Junk and the one for refusing.")).toBeInTheDocument();
    expect(calls(fetchMock, "PUT", `${API}/domains/example.org`)).toHaveLength(0);
  });
});

describe("leaving with unsaved settings", () => {
  it("asks before signing out, and the browser asks before the page closes", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/content" });
    await user.click(await screen.findByRole("switch", { name: "Observe only" }));
    const unload = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(unload);
    // jsdom keeps returnValue as the old "not cancelled" flag, so only this can be seen here.
    expect(unload.defaultPrevented).toBe(true);
    await user.click(screen.getByRole("button", { name: /^Account:/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    const dialog = await screen.findByRole("dialog", { name: "Sign out and lose your unsaved changes?" });
    await user.click(within(dialog).getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(calls(fetchMock, "POST", "/api/auth/logout")).toHaveLength(0);
    expect(screen.getByRole("switch", { name: "Observe only" })).toBeChecked();
  });

  it("reads the settings again on a visit when nothing is unsaved", async () => {
    const { user, server, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/content" });
    await screen.findByRole("switch", { name: "Observe only" });
    server.engine.saveAsSomeoneElse((document) => ({ ...document, observe: true }));
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    await user.click(within(nav).getByRole("link", { name: "Domains" }));
    await user.click(await within(nav).findByRole("link", { name: "Antispam" }));
    await user.click(await screen.findByRole("tab", { name: "Content filter" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Observe only" })).toBeChecked());
    expect(calls(fetchMock, "GET", `${API}/settings`).length).toBeGreaterThanOrEqual(2);
  });
});

describe("local models", () => {
  it("shows the models and the queue, classifies a message, and turns the detector on observing", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/antispam/classify" });
    const models = await screen.findByRole("table", { name: "Models on this server" });
    expect(within(models).getByRole("row", { name: /Phishing and scam detector/ })).toHaveTextContent("Not in use");
    expect(screen.getByText("Categories are off: delivered mail gets no category keywords.")).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Message to classify" }), "Subject: Your flight booking{enter}{enter}Invoice attached");
    await user.click(screen.getByRole("button", { name: "Classify" }));
    const result = await screen.findByRole("region", { name: "Classification" });
    expect(within(result).getByText(/Keywords it would set/)).toHaveTextContent("rp-travel, rp-invoices");

    await user.click(screen.getByRole("switch", { name: "Use the phishing and scam detector" }));
    expect(screen.getByRole("switch", { name: "Observe only: record what it finds, count nothing" })).toBeChecked();
    await user.click(within(screen.getByRole("region", { name: "Unsaved content filter settings" })).getByRole("button", { name: "Save changes" }));
    await screen.findByText(/Content filter settings saved/);
    // The whole analyzer: a partial one would take the general defaults (observe off).
    expect(server.engine.document.analyzers.llm).toEqual({ enabled: true, multiplier: 1, observe: true });
  });

  it("says when the server runs without them", async () => {
    renderApp({
      signedInAs: ADMIN,
      path: "/antispam/classify",
      intercept: (url) => (url.endsWith("/engine/classify") ? problem(409, "classify.unavailable") : null),
    });
    expect(await screen.findByText("This server runs without the local models.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Message to classify" })).not.toBeInTheDocument();
  });
});

describe("local models and training, third review", () => {
  const job = (state: string) => ({
    id: "j1",
    kind: "train-model",
    state,
    params: {},
    progress: {},
    error: null,
    createdBy: ADMIN,
    createdAt: "2026-12-15T10:00:00Z",
    updatedAt: "2026-12-15T10:00:01Z",
  });
  const jobPath = (url: string) => /\/engine\/jobs\/[^/]+$/.test(new URL(url, "http://x").pathname);

  it("says a cancelled training was cancelled, not that it failed", async () => {
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/antispam/classifiers",
      intercept: (url) => (jobPath(url) ? jsonAnswer(job("cancelled")) : null),
    });
    await user.click(await screen.findByRole("button", { name: "Train now" }));
    expect(await screen.findByText("The training was cancelled.")).toBeInTheDocument();
    expect(screen.queryByText(/The training failed/)).not.toBeInTheDocument();
  });

  it("ends the session when following a training is answered auth.required", async () => {
    let expired = false;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/antispam/classifiers",
      // Only reading the job answers 401, and then the check that confirms the session: nothing else would end it.
      intercept: (url) =>
        (jobPath(url) && (expired = true)) || (expired && new URL(url, "http://x").pathname === "/api/admin/me")
          ? problem(401, "auth.required")
          : null,
    });
    await user.click(await screen.findByRole("button", { name: "Train now" }));
    expect(await screen.findByText("Your session has ended. Sign in again.")).toBeInTheDocument();
  });

  it("explains a model directory the server refuses", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/antispam/classify" });
    const directory = await screen.findByRole("textbox", { name: "Model directory" });
    await user.clear(directory);
    await user.type(directory, "models/../x");
    await user.click(within(screen.getByRole("region", { name: "Unsaved content filter settings" })).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(directory).toBeInvalid());
    expect(directory).toHaveAccessibleDescription(/Enter an absolute path without "\.\."/);
  });

  it("reads the models' state again after their switches are saved", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/antispam/classify" });
    const models = await screen.findByRole("table", { name: "Models on this server" });
    expect(within(models).getByRole("row", { name: /Phishing and scam detector/ })).toHaveTextContent("Not in use");
    await user.click(screen.getByRole("switch", { name: "Use the phishing and scam detector" }));
    await user.click(within(screen.getByRole("region", { name: "Unsaved content filter settings" })).getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("table", { name: "Models on this server" })).getByRole("row", { name: /Phishing and scam detector/ }),
      ).toHaveTextContent("Loaded"),
    );
  });

  it("fills a saved classify section's missing fields, as the server does", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    const headers = { "Content-Type": "application/json", "X-RustPost-Request": "1" };
    const first = (await (await server.handle(`http://x${API}/settings`, {}))!.json()) as { settings: Record<string, unknown>; version: number };
    const saved = await server.handle(`http://x${API}/settings`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ settings: { ...first.settings, classify: { enabled: true } }, expectedVersion: first.version }),
    });
    expect(saved!.status).toBe(200);
    expect(server.engine.document.classify).toMatchObject({ enabled: true, modelDir: "/var/lib/rustpost/models", maxPerMessage: 3 });
  });
});
