import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp } from "../../test/renderApp.tsx";
import { POLLING } from "./poller.ts";

const ADMIN = "admin@rustpost.test";
const API = "/api/admin/antispam/engine";
const saved = { ...POLLING };

beforeEach(() => {
  POLLING.jobsMs = 30;
  POLLING.modelMs = 30;
  POLLING.statsMs = 60_000;
});
afterEach(() => {
  Object.assign(POLLING, saved);
  vi.unstubAllGlobals();
});

type Fetch = ReturnType<typeof renderApp>["fetchMock"];

function calls(fetchMock: Fetch, method: string, path: string) {
  return fetchMock.mock.calls.filter(([input, init]) => (init?.method ?? "GET") === method && new URL(String(input), "http://x").pathname === path);
}
const bodies = (fetchMock: Fetch, method: string, path: string) =>
  calls(fetchMock, method, path).map(([, init]) => JSON.parse(String(init?.body)) as unknown);

describe("classifiers", () => {
  it("shows what Bayes learned and forgets a scope only after typing RESET", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/classifiers" });
    const table = await screen.findByRole("table", { name: "Learned messages by scope" });
    expect(within(table).getByRole("row", { name: /Whole server/ })).toHaveTextContent("420");
    await user.click(screen.getByRole("combobox", { name: "Forget" }));
    await user.click(await screen.findByRole("option", { name: "One user" }));
    await user.type(screen.getByRole("textbox", { name: "User's address" }), "nobody@example.org");
    await user.click(screen.getByRole("button", { name: "Forget…" }));
    const dialog = await screen.findByRole("dialog", { name: "Forget what the classifier learned?" });
    const confirm = within(dialog).getByRole("button", { name: "Forget" });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByRole("textbox", { name: "Type RESET to confirm" }), "RESET");
    await user.click(confirm);
    expect(await within(dialog).findByText("There is no user with this address.")).toBeInTheDocument();
    expect(bodies(fetchMock, "POST", `${API}/bayes/reset`)).toEqual([{ scope: "user:nobody@example.org", confirm: "RESET" }]);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("combobox", { name: "Forget" }));
    await user.click(await screen.findByRole("option", { name: "The whole server's scope" }));
    await user.click(screen.getByRole("button", { name: "Forget…" }));
    const again = await screen.findByRole("dialog", { name: "Forget what the classifier learned?" });
    await user.type(within(again).getByRole("textbox", { name: "Type RESET to confirm" }), "RESET");
    await user.click(within(again).getByRole("button", { name: "Forget" }));
    expect(await screen.findByText("The classifier forgot what it learned for this scope.")).toBeInTheDocument();
    await waitFor(() =>
      expect(within(screen.getByRole("table", { name: "Learned messages by scope" })).getByRole("row", { name: /Whole server/ })).toHaveTextContent(
        "Never",
      ),
    );
  });

  it("trains a model version, follows the job, and rolls back after confirming", async () => {
    const { user, fetchMock, server } = renderApp({ signedInAs: ADMIN, path: "/antispam/classifiers" });
    const versions = await screen.findByRole("table", { name: "Model versions" });
    expect(within(versions).getAllByRole("row")).toHaveLength(3);
    expect(screen.getByText(/This server uses version 7\./)).toBeInTheDocument();
    // The samples are below the minimum: lower it, so the job can succeed.
    server.engine.saveAsSomeoneElse((document) => ({ ...document, ml: { ...document.ml, minSamples: 100 } }));
    await user.click(screen.getByRole("button", { name: "Train now" }));
    expect(await screen.findByText("Training started. The new version appears here when it is done.")).toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByRole("table", { name: "Model versions" })).getAllByRole("row")).toHaveLength(4), { timeout: 5000 });
    expect(calls(fetchMock, "POST", `${API}/models/train`)).toHaveLength(1);

    const six = within(screen.getByRole("table", { name: "Model versions" })).getByRole("row", { name: /Version 6/ });
    await user.click(within(six).getByRole("button", { name: "Use this version" }));
    const dialog = await screen.findByRole("dialog", { name: "Roll back to version 6?" });
    await user.click(within(dialog).getByRole("button", { name: "Roll back" }));
    expect(await screen.findByText("Version 6 is now in use.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/This server uses version 6\./)).toBeInTheDocument());
  });

  it("explains a version trained with other feature bits", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/antispam/classifiers" });
    await screen.findByRole("table", { name: "Model versions" });
    server.engine.saveAsSomeoneElse((document) => ({ ...document, ml: { ...document.ml, dimensionBits: 20 } }));
    const six = within(screen.getByRole("table", { name: "Model versions" })).getByRole("row", { name: /Version 6/ });
    await user.click(within(six).getByRole("button", { name: "Use this version" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Roll back" }));
    expect(await within(dialog).findByText(/This version was trained with a different number of features/)).toBeInTheDocument();
  });
});

describe("feedback to the other learners", () => {
  /** Bayes numbers with these learner fields (left out when undefined, as an older server does). */
  const withLearners = (learners: unknown[] | null | undefined, learnersUnavailable?: boolean) => (url: string) => {
    if (new URL(url, "http://x").pathname !== `${API}/bayes`) return null;
    const stats = { kinds: [{ kind: "global", scopes: 1, spam: 420, ham: 980, lastTrained: null }], top: [], tokens: 31200, pendingFeedback: 0 };
    return new Response(JSON.stringify({ ...stats, learners, learnersUnavailable }), { headers: { "Content-Type": "application/json" } });
  };
  /** The Bayes section, once its numbers are shown. */
  const bayesSection = async () => (await screen.findByRole("table", { name: "Learned messages by scope" })).closest<HTMLElement>("section")!;
  const UNREADABLE = /could not read how users' moves into and out of Junk reached the other learners/;

  it("shows nothing when every learner took every move", async () => {
    renderApp({ signedInAs: ADMIN, path: "/antispam/classifiers", intercept: withLearners([], false) });
    const section = await bayesSection();
    expect(within(section).queryByRole("region", { name: "Feedback to the other learners" })).not.toBeInTheDocument();
    expect(within(section).queryByText(/Some user feedback never reached/)).not.toBeInTheDocument();
    expect(within(section).queryByText(UNREADABLE)).not.toBeInTheDocument();
  });

  it("shows nothing for an older server that does not report the learners", async () => {
    renderApp({ signedInAs: ADMIN, path: "/antispam/classifiers", intercept: withLearners(undefined) });
    const section = await bayesSection();
    expect(within(section).queryByRole("region", { name: "Feedback to the other learners" })).not.toBeInTheDocument();
    expect(within(section).queryByText(UNREADABLE)).not.toBeInTheDocument();
  });

  // Either signal alone is enough: the flag, or a null list.
  it.each([
    ["the flag and a null list", null, true],
    ["a null list only", null, undefined],
    ["the flag only", [], true],
  ] as const)("says when the server could not read the learners' counts (%s), which is not the same as all well", async (_, list, flag) => {
    renderApp({ signedInAs: ADMIN, path: "/antispam/classifiers", intercept: withLearners(list === null ? null : [], flag) });
    const section = await bayesSection();
    const learners = within(section).getByRole("region", { name: "Feedback to the other learners" });
    expect(within(learners).getByText(UNREADABLE)).toHaveTextContent("Check the server log.");
    expect(within(learners).queryByRole("table")).not.toBeInTheDocument();
    // The Bayes numbers still show.
    expect(within(section).getByRole("table", { name: "Learned messages by scope" })).toHaveTextContent("420");
  });

  it("lists the learners that needed telling again, by name, with their counts", async () => {
    renderApp({
      signedInAs: ADMIN,
      path: "/antispam/classifiers",
      intercept: withLearners([{ learner: "ml-corpus", retrying: 4, stalled: 1, retold: 17, givenUp: 0 }]),
    });
    const table = await screen.findByRole("table", { name: "Feedback to the other learners" });
    const row = within(table).getByRole("row", { name: /Model training corpus/ });
    expect(
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["Model training corpus", "4", "1", "17", "0"]);
    expect(within(table).getByRole("columnheader", { name: "Message unreadable" })).toBeInTheDocument();
    const section = table.closest<HTMLElement>("section")!;
    expect(within(section).queryByText(/Some user feedback never reached/)).not.toBeInTheDocument();
  });

  it("warns when some feedback never reached a learner", async () => {
    renderApp({
      signedInAs: ADMIN,
      path: "/antispam/classifiers",
      intercept: withLearners([
        { learner: "rspamd", retrying: 0, stalled: 0, retold: 3, givenUp: 2 },
        { learner: "campaign", retrying: 1, stalled: 0, retold: 0, givenUp: 0 },
      ]),
    });
    const section = (await screen.findByRole("table", { name: "Feedback to the other learners" })).closest<HTMLElement>("section")!;
    const warning = within(section).getByText(/Some user feedback never reached/);
    expect(warning).toHaveTextContent("Some user feedback never reached Rspamd:");
    expect(warning).not.toHaveTextContent("Campaigns");
    expect(within(section).getByRole("row", { name: /Campaigns/ })).toBeInTheDocument();
  });

  it("names every learner that lost feedback as a list of the reader's language", async () => {
    renderApp({
      signedInAs: ADMIN,
      path: "/antispam/classifiers",
      intercept: withLearners([
        { learner: "rspamd", retrying: 0, stalled: 0, retold: 3, givenUp: 2 },
        { learner: "campaign", retrying: 0, stalled: 0, retold: 0, givenUp: 1 },
      ]),
    });
    const section = (await screen.findByRole("table", { name: "Feedback to the other learners" })).closest<HTMLElement>("section")!;
    expect(within(section).getByText(/Some user feedback never reached/)).toHaveTextContent("Some user feedback never reached Rspamd and Campaigns:");
  });
});

describe("training", () => {
  it("learns from an uploaded file and follows the job until it is done", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/training" });
    const jobs = await screen.findByRole("list", { name: "Training jobs" });
    expect(within(jobs).getAllByRole("listitem")).toHaveLength(1);
    const file = new File(["From: a@b.example\r\nSubject: win\r\n\r\nwinner"], "spam.mbox", { type: "application/mbox" });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await user.upload(input, file);
    expect(screen.getByText("spam.mbox")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "File format" })).toHaveTextContent("Many messages (MBOX)");
    await user.click(screen.getByRole("button", { name: "Learn from the file" }));
    expect(await screen.findByText("Learning from spam.mbox started.")).toBeInTheDocument();
    const [upload] = calls(fetchMock, "POST", `${API}/train`);
    expect(new URL(String(upload![0]), "http://x").search).toBe("?label=spam&format=mbox");
    expect(upload![1]!.body).toBe(file);
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Training jobs" })).getAllByRole("listitem")[0]).toHaveTextContent("Done"), {
      timeout: 5000,
    });
    expect(within(screen.getByRole("list", { name: "Training jobs" })).getAllByRole("listitem")[0]).toHaveTextContent("100 read");
  });

  it("starts from a mailbox, shows the server's field errors, and cancels a running job", async () => {
    POLLING.jobsMs = 60_000;
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/training" });
    const account = await screen.findByRole("textbox", { name: "Account" });
    await user.click(screen.getByRole("button", { name: "Learn from the folder" }));
    expect(screen.getByText("This field is required.")).toBeInTheDocument();
    await user.type(account, "ghost@example.org");
    await user.click(screen.getByRole("button", { name: "Learn from the folder" }));
    expect(await screen.findByText("There is no account with this address.")).toBeInTheDocument();
    await user.clear(account);
    await user.type(account, "lucia@example.org");
    await user.click(screen.getByRole("button", { name: "Learn from the folder" }));
    await screen.findByText("Learning from Junk of lucia@example.org started.");
    const jobs = screen.getByRole("list", { name: "Training jobs" });
    const job = within(jobs).getAllByRole("listitem")[0]!;
    await user.click(within(job).getByRole("button", { name: /^Cancel/ }));
    await waitFor(() =>
      expect(within(screen.getByRole("list", { name: "Training jobs" })).getAllByRole("listitem")[0]).toHaveTextContent("Cancelled"),
    );
    expect(calls(fetchMock, "POST", `${API}/jobs/0193j0002/cancel`)).toHaveLength(1);
  });
});

describe("reputation and campaigns", () => {
  it("lists campaigns, looks a sender up and resets it after confirming", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/reputation" });
    const campaigns = await screen.findByRole("table", { name: "Repeated messages" });
    expect(within(campaigns).getAllByRole("row")[1]).toHaveTextContent("3f1c0a77d2e45b10");
    await user.click(screen.getByRole("combobox", { name: "Order by" }));
    await user.click(await screen.findByRole("option", { name: "Reports" }));
    await waitFor(() =>
      expect(calls(fetchMock, "GET", `${API}/campaigns`).map(([input]) => String(input))).toContain(`${API}/campaigns?limit=20&order=reports`),
    );

    await user.type(screen.getByRole("textbox", { name: "Sender" }), "nonsense");
    await user.click(screen.getByRole("button", { name: "Look up" }));
    expect(await screen.findByText("This value isn't valid.")).toBeInTheDocument();
    await user.clear(screen.getByRole("textbox", { name: "Sender" }));
    await user.type(screen.getByRole("textbox", { name: "Sender" }), "bo@partner.test");
    await user.click(screen.getByRole("button", { name: "Look up" }));
    const result = await screen.findByRole("region", { name: "Reputation of bo@partner.test" });
    expect(within(result).getByRole("table", { name: "Reputation by organization" })).toHaveTextContent("Bad");
    await user.click(within(result).getByRole("button", { name: "Reset reputation" }));
    const dialog = await screen.findByRole("dialog", { name: "Reset this sender's reputation?" });
    await user.click(within(dialog).getByRole("button", { name: "Reset" }));
    expect(await screen.findByText("Reputation of bo@partner.test reset (2 counters removed).")).toBeInTheDocument();
    expect(bodies(fetchMock, "DELETE", `${API}/reputation`)).toEqual([{ kind: "address", key: "bo@partner.test" }]);
    expect(await screen.findByText(/The filter knows nothing about this sender/)).toBeInTheDocument();
  });
});

describe("rspamd", () => {
  it("tests the values as typed, before they are saved", async () => {
    const { user, fetchMock, server } = renderApp({ signedInAs: ADMIN, path: "/antispam/rspamd" });
    const password = await screen.findByLabelText("Password");
    expect(password).toHaveValue("");

    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText("Rspamd 3.13.2 answered in 3 ms.")).toBeInTheDocument();
    const url = screen.getByRole("textbox", { name: "Worker address" });
    await user.clear(url);
    await user.type(url, "http://rspamd.elsewhere.example:11333");
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText(/did not answer in time/)).toBeInTheDocument();
    const tested = bodies(fetchMock, "POST", `${API}/rspamd/test`) as { rspamd: { url: string } }[];
    expect(tested.at(-1)!.rspamd.url).toBe("http://rspamd.elsewhere.example:11333");
    expect(server.engine.document.rspamd.url).toBe("http://127.0.0.1:11333");
  });

  it("shows a saved password as stars, keeps it on save, and lists shadow disagreements with their traces", async () => {
    const { user, fetchMock, server } = renderApp({ signedInAs: ADMIN, path: "/antispam/rspamd" });
    await screen.findByRole("textbox", { name: "Worker address" });
    server.engine.saveAsSomeoneElse((document) => ({ ...document, rspamd: { ...document.rspamd, password: "s3cret" } }));
    // Someone saved: the next save reports it, and the reload shows the stars.
    await user.click(screen.getByRole("switch", { name: "Accept a certificate that doesn't verify" }));
    await user.click(
      within(await screen.findByRole("region", { name: "Unsaved content filter settings" })).getByRole("button", { name: "Save changes" }),
    );
    await user.click(await screen.findByRole("button", { name: "Reload and keep my changes" }));
    await waitFor(() => expect(screen.getByLabelText("Password")).toHaveValue("********"));
    expect(screen.getByText(/A password is saved. It is never shown/)).toBeInTheDocument();
    await user.click(
      within(await screen.findByRole("region", { name: "Unsaved content filter settings" })).getByRole("button", { name: "Save changes" }),
    );
    await screen.findByText(/Content filter settings saved/);
    const last = bodies(fetchMock, "PUT", `${API}/settings`).at(-1) as { settings: { rspamd: { password: string } } };
    expect(last.settings.rspamd.password).toBe("********");
    expect(server.engine.document.rspamd.password).toBe("s3cret");

    // A new host: the password must be typed again.
    const url = screen.getByRole("textbox", { name: "Worker address" });
    await user.clear(url);
    await user.type(url, "http://localhost:11333");
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText(/Type the password again\./)).toBeInTheDocument();

    const disagreements = screen.getByRole("table", { name: "Disagreements" });
    expect(within(disagreements).getAllByRole("row")).toHaveLength(3);
    const link = within(disagreements).getAllByRole("link", { name: "Message trace" })[0]!;
    expect(link.getAttribute("href")).toMatch(/\/tracking\?trace=[0-9a-f]{32}$/);
  });
});

describe("statistics", () => {
  it("shows this node's numbers and links the metrics", async () => {
    renderApp({ signedInAs: ADMIN, path: "/antispam/stats" });
    const times = await screen.findByRole("table", { name: "Analyzer times" });
    expect(within(times).getByRole("row", { name: /Link blocklists/ })).toHaveTextContent("3");
    expect(within(screen.getByRole("list", { name: "Messages by destination" })).getByText("Quarantine")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Prometheus metrics (opens in a new tab)" })).toHaveAttribute("href", `${API}/metrics`);
    expect(screen.getByText(/mail\.rustpost\.test/)).toBeInTheDocument();
  });

  it("reads again on a timer while the page is visible, and not while it is hidden", async () => {
    POLLING.statsMs = 40;
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const { fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/stats" });
    await waitFor(() => expect(calls(fetchMock, "GET", `${API}/stats`).length).toBeGreaterThanOrEqual(3));
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    const hidden = calls(fetchMock, "GET", `${API}/stats`).length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(calls(fetchMock, "GET", `${API}/stats`).length).toBeLessThanOrEqual(hidden + 1);
    visibility.mockRestore();
  });
});

describe("test a message", () => {
  it("shows the whole breakdown and says nothing is delivered", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/test" });
    expect(await screen.findByText(/nothing is delivered, nothing is learned, no reputation changes and the statistics/)).toBeInTheDocument();
    const raw = screen.getByRole("textbox", { name: "Raw message" });
    await user.click(screen.getByRole("button", { name: "Analyze" }));
    expect(screen.getByText("Paste a message or choose a file.")).toBeInTheDocument();
    // Pasting, not typing: each keystroke renders the page again, which
    // takes seconds on a CI runner.
    await user.click(raw);
    await user.paste('Subject: Verify\nContent-Type: text/html\n\n<a href="https://paypa1-secure.example/x">https://www.paypal.com</a> your password');
    await user.click(screen.getByRole("textbox", { name: "Recipients on this server" }));
    await user.paste("ghost@example.org");
    await user.click(screen.getByRole("button", { name: "Analyze" }));
    expect(await screen.findByText("This server has no mailbox with this address.")).toBeInTheDocument();
    await user.clear(screen.getByRole("textbox", { name: "Recipients on this server" }));
    await user.paste("lucia@example.org");
    await user.click(screen.getByRole("switch", { name: "Compare with Rspamd" }));
    await user.click(screen.getByRole("button", { name: "Analyze" }));
    const analysis = await screen.findByRole("region", { name: "Analysis" });
    const signals = within(analysis).getByRole("table", { name: "Signals" });
    expect(within(signals).getByText("URL_LOOKALIKE")).toBeInTheDocument();
    expect(within(signals).getByText("URL_HREF_MISMATCH")).toBeInTheDocument();
    expect(within(signals).getByText("https://paypa1-secure.example/…")).toBeInTheDocument();
    const decision = within(analysis).getByRole("region", { name: "Decision for lucia@example.org" });
    expect(within(decision).getByText(/Rspamd, for comparison only/)).toBeInTheDocument();
    expect(within(analysis).getByRole("table", { name: "Analyzers" })).toHaveTextContent("Skipped");
    expect(bodies(fetchMock, "POST", `${API}/analyze`).at(-1)).toMatchObject({
      verifySender: false,
      compare: true,
      envelope: { rcpt: ["lucia@example.org"] },
    });
  });
});

describe("export and import", () => {
  it("downloads the configuration and imports one after confirming, then offers its senders", async () => {
    const created: Blob[] = [];
    // jsdom has no object URLs.
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: (blob: Blob) => (created.push(blob), "blob:x") });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => {} });
    const { user, fetchMock, server } = renderApp({ signedInAs: ADMIN, path: "/antispam/backup" });
    await user.click(await screen.findByRole("button", { name: "Download the configuration" }));
    await waitFor(() => expect(created).toHaveLength(1));
    const exported = JSON.parse(await created[0]!.text()) as { format: string; settings: { rspamd: { password: string } } };
    expect(exported.format).toBe("rustpost-spam-config");
    expect(exported.settings.rspamd.password).toBe("");

    const document_ = {
      ...exported,
      settings: { ...exported.settings, observe: true },
      domainPolicies: [
        { domain: "example.org", policy: { junkThreshold: 4 } },
        { domain: "elsewhere.example", policy: {} },
      ],
      senders: [
        { list: "allow", kind: "domain", value: "partner.example", action: "accept", note: "" },
        { list: "block", kind: "domain", value: "spam.example", action: "reject", note: "" },
      ],
    };
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await user.upload(input, new File([JSON.stringify(document_)], "config.json", { type: "application/json" }));
    const dialog = await screen.findByRole("dialog", { name: "Import this configuration?" });
    await user.click(within(dialog).getByRole("button", { name: "Import" }));
    const result = await screen.findByRole("region", { name: "Import result" });
    expect(within(result).getByText("Imported: the settings and 1 domain policies.")).toBeInTheDocument();
    expect(within(result).getByText("elsewhere.example")).toBeInTheDocument();
    expect(server.engine.document.observe).toBe(true);
    expect(bodies(fetchMock, "POST", `${API}/import`)[0]).toMatchObject({ expectedVersion: 0 });

    const senders = within(result).getByRole("table", { name: "Senders in the file" });
    await user.click(within(senders).getByRole("button", { name: "Add spam.example" }));
    await waitFor(() => expect(within(senders).getByRole("row", { name: /spam\.example/ })).toHaveTextContent("Added"));
    await user.click(within(senders).getByRole("button", { name: "Add partner.example" }));
    expect(await within(senders).findByText("This sender is already on the allowed or the blocked list.")).toBeInTheDocument();
  });

  it("refuses a file that is not a configuration", async () => {
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/antispam/backup",
      intercept: (url, init) =>
        url.endsWith("/import") && init.method === "POST"
          ? problem(422, "request.invalid", { errors: [{ field: "format", code: "format.unknown" }] })
          : null,
    });
    await screen.findByRole("button", { name: "Download the configuration" });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await user.upload(input, new File(["{}"], "other.json", { type: "application/json" }));
    const dialog = await screen.findByRole("dialog", { name: "Import this configuration?" });
    await user.click(within(dialog).getByRole("button", { name: "Import" }));
    expect(await within(dialog).findByText("This isn't a configuration exported by RustPost.")).toBeInTheDocument();
  });
});
