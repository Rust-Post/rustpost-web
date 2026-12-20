import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TRACE_STATUSES, type Trace, type TracePage, type TraceSummary } from "../api/tracking.ts";
import { MockAdminServer } from "../mock/server.ts";
import { PSEUDO_RTL_LOCALE } from "../i18n/i18n.tsx";
import { bodyRows, problem, renderApp } from "../test/renderApp.tsx";
import { apiQuery, buildSearch, parseSearch } from "./query.ts";
import { SIGNALS } from "./status.tsx";

afterEach(() => vi.unstubAllGlobals());

const ADMIN = "admin@rustpost.test";
const DOMAIN_ADMIN = "lucia@example.org";

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

/** The query of the last search request the page sent. */
function lastSearch(requests: () => string[]): URLSearchParams {
  const sent = requests().filter((request) => request.startsWith("GET /api/admin/tracking/messages?"));
  return new URLSearchParams(sent[sent.length - 1]!.split("?")[1]);
}

const urlParams = () => new URLSearchParams(window.location.search);

async function choose(user: ReturnType<typeof renderApp>["user"], select: string, option: string) {
  await user.click(screen.getByRole("combobox", { name: select }));
  await user.click(await screen.findByRole("option", { name: option }));
}

async function search(server: MockAdminServer, query = ""): Promise<TracePage> {
  const response = await server.handle(`/api/admin/tracking/messages${query}`);
  return (await response!.json()) as TracePage;
}

describe("tracking search", () => {
  it("starts with the last 24 hours and lists each message with direction and outcome", async () => {
    const { requests, server } = renderApp({ signedInAs: ADMIN, path: "/tracking" });
    await waitFor(() => expect(bodyRows("Messages").length).toBeGreaterThan(10));
    const sent = lastSearch(requests);
    expect(sent.get("limit")).toBe("50");
    expect(sent.has("until")).toBe(false);
    const from = Date.parse(sent.get("from")!);
    expect(Date.now() - from).toBeGreaterThan(86_400_000 - 5000);
    expect(Date.now() - from).toBeLessThan(86_400_000 + 60_000);
    expect(screen.getByRole("combobox", { name: "Time range" })).toHaveTextContent("Last 24 hours");

    // Newest first: the queued message of two minutes ago.
    const [queued, delivered] = bodyRows("Messages");
    const first = server.tracking.traces[0]!;
    expect(queued).toHaveTextContent(first.sender);
    expect(queued).toHaveTextContent(first.recipients[0]!);
    expect(queued).toHaveTextContent(first.subject!);
    expect(within(queued!).getByText("Queued")).toBeInTheDocument();
    expect(within(queued!).getAllByText("Outbound").length).toBeGreaterThan(0);
    expect(within(delivered!).getByText("Delivered")).toBeInTheDocument();

    // Inbound mail shows its spam score; a refusal before DATA has no message.
    const junk = bodyRows("Messages").find((row) => within(row).queryByText("Junk"))!;
    expect(within(junk).getAllByText("Inbound").length).toBeGreaterThan(0);
    expect(junk).toHaveTextContent(/6\.[05]/);
    const refused = bodyRows("Messages").find((row) => within(row).queryAllByText("Refused before any message was sent").length > 0)!;
    expect(within(refused).getByText("Rejected")).toBeInTheDocument();
    expect(screen.getByText(/keeps these records for a limited time/)).toBeInTheDocument();
  });

  it("sends every filter to the API and keeps it in the URL", async () => {
    const { user, requests } = renderApp({ signedInAs: ADMIN, path: "/tracking" });
    await waitFor(() => expect(bodyRows("Messages").length).toBeGreaterThan(10));

    await choose(user, "Time range", "Last 30 days");
    await waitFor(() => expect(urlParams().get("range")).toBe("30d"));
    await waitFor(() => expect(Date.now() - Date.parse(lastSearch(requests).get("from")!)).toBeGreaterThan(29 * 86_400_000));

    await choose(user, "Direction", "Inbound");
    await waitFor(() => expect(lastSearch(requests).get("direction")).toBe("inbound"));
    await choose(user, "Outcome", "Rejected");
    await waitFor(() => expect(lastSearch(requests).get("status")).toBe("rejected"));

    // Text applies with Enter or the Search button, not on every key.
    const before = requests().length;
    await user.type(screen.getByLabelText("Sender"), "win-prizes");
    await user.type(screen.getByLabelText("Recipient"), "@example.org");
    expect(requests()).toHaveLength(before);
    await user.type(screen.getByLabelText("Subject contains"), "prize{Enter}");
    await waitFor(() => expect(lastSearch(requests).get("q")).toBe("prize"));
    const sent = lastSearch(requests);
    expect(sent.get("sender")).toBe("win-prizes");
    expect(sent.get("recipient")).toBe("@example.org");
    expect(sent.get("direction")).toBe("inbound");
    expect(sent.get("status")).toBe("rejected");
    expect(Object.fromEntries(urlParams())).toEqual({
      range: "30d",
      sender: "win-prizes",
      recipient: "@example.org",
      q: "prize",
      direction: "inbound",
      status: "rejected",
    });
    await waitFor(() => expect(bodyRows("Messages").length).toBeGreaterThan(0));
    await waitFor(() => {
      for (const row of bodyRows("Messages")) {
        expect(row).toHaveTextContent("win-prizes.example");
        expect(within(row).getByText("Rejected")).toBeInTheDocument();
      }
    });

    await user.click(screen.getByRole("button", { name: "More filters" }));
    await user.type(screen.getByLabelText("Message-ID"), "<nobody@nowhere.example>");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(lastSearch(requests).get("messageId")).toBe("<nobody@nowhere.example>"));
    expect(urlParams().get("messageId")).toBe("<nobody@nowhere.example>");
    expect(await screen.findByText("No messages match")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(window.location.search).toBe(""));
    await waitFor(() => expect(bodyRows("Messages").length).toBeGreaterThan(10));
    expect(screen.getByLabelText("Sender")).toHaveValue("");
    expect(lastSearch(requests).has("sender")).toBe(false);
  });

  it("opens a shared search from the URL, with a custom range and a Message-ID", async () => {
    const server = new MockAdminServer();
    const wanted = server.tracking.traces.find((trace) => trace.messageId && trace.status === "bounced")!;
    const from = new Date(Date.parse(wanted.time) - 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const until = new Date(Date.parse(wanted.time) + 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const query = new URLSearchParams({ from, until, messageId: wanted.messageId!, direction: "outbound", status: "bounced" });
    const { requests } = renderApp({ signedInAs: ADMIN, path: `/tracking?${query.toString()}` });

    await waitFor(() => expect(bodyRows("Messages")).toHaveLength(1));
    expect(bodyRows("Messages")[0]).toHaveTextContent(wanted.recipients[0]!);
    const sent = lastSearch(requests);
    expect(sent.get("from")).toBe(from);
    expect(sent.get("until")).toBe(until);
    expect(sent.get("messageId")).toBe(wanted.messageId);
    expect(screen.getByRole("combobox", { name: "Time range" })).toHaveTextContent("Custom range");
    expect(screen.getByLabelText("From time")).not.toHaveValue("");
    expect(screen.getByLabelText("Until time")).not.toHaveValue("");
    expect(screen.getByLabelText("Message-ID")).toHaveValue(wanted.messageId);
    expect(screen.getByRole("combobox", { name: "Direction" })).toHaveTextContent("Outbound");
    expect(screen.getByRole("combobox", { name: "Outcome" })).toHaveTextContent("Bounced");
  });

  it("looks through everything the server keeps for a Message-ID alone", async () => {
    const server = new MockAdminServer();
    const old = [...server.tracking.traces].reverse().find((trace) => trace.messageId)!;
    const { requests } = renderApp({ signedInAs: ADMIN, path: `/tracking?messageId=${encodeURIComponent(`<${old.messageId}>`)}` });
    await waitFor(() => expect(bodyRows("Messages")).toHaveLength(1));
    expect(Date.now() - Date.parse(lastSearch(requests).get("from")!)).toBeGreaterThan(29 * 86_400_000);
    expect(screen.getByRole("combobox", { name: "Time range" })).toHaveTextContent("Last 30 days");
  });

  it("loads more pages with the cursor until there are none", async () => {
    const { user, requests, server } = renderApp({ signedInAs: ADMIN, path: "/tracking?range=30d" });
    const total = server.tracking.traces.length;
    expect(total).toBeGreaterThan(100);
    await waitFor(() => expect(bodyRows("Messages")).toHaveLength(50));
    expect(screen.getByText("Showing the 50 newest messages. There are more.")).toBeInTheDocument();
    const firstFrom = lastSearch(requests).get("from");

    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(bodyRows("Messages")).toHaveLength(100));
    const second = lastSearch(requests);
    expect(second.get("cursor")).toBeTruthy();
    // The same time range as the first page, not a new "now".
    expect(second.get("from")).toBe(firstFrom);

    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(bodyRows("Messages")).toHaveLength(total));
    expect(screen.getByText(`Showing all ${total} messages that match.`)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
    const ids = bodyRows("Messages").map((row) => within(row).getByRole("link").getAttribute("href"));
    expect(new Set(ids).size).toBe(total);
  });

  it("shows an empty state, and an error with a retry", async () => {
    let fail = true;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/tracking?sender=nobody-at-all",
      intercept: (url) => (fail && url.includes("/tracking/messages") ? problem(500, "server.error") : null),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("The server had a problem. Try again later.");
    expect(screen.queryByText("No messages match")).not.toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No messages match")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the rows and offers a retry when loading more fails", async () => {
    let fail = false;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/tracking?range=30d",
      intercept: (url) => (fail && url.includes("cursor=") ? problem(500, "server.error") : null),
    });
    await waitFor(() => expect(bodyRows("Messages")).toHaveLength(50));
    fail = true;
    await user.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The server had a problem.");
    expect(bodyRows("Messages")).toHaveLength(50);
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(bodyRows("Messages")).toHaveLength(100));
  });

  it("maps the filters to the URL and back", () => {
    const { filters, trace } = parseSearch("range=7d&sender=Eva&status=junk&direction=sideways&trace=abc");
    expect(filters).toMatchObject({ range: "7d", sender: "Eva", status: "junk", direction: "" });
    expect(trace).toBe("abc");
    expect(buildSearch(filters, trace)).toBe("range=7d&sender=Eva&status=junk&trace=abc");
    expect(buildSearch(parseSearch("").filters)).toBe("");
    expect(parseSearch("").filters.range).toBe("24h");
    // Either end of a custom range wins over a preset.
    const custom = parseSearch("range=1h&until=2026-11-27T10:00:00%2B01:00").filters;
    expect(custom).toMatchObject({ range: "custom", from: "", until: "2026-11-27T09:00:00Z" });
    expect(apiQuery(custom, 0)).toEqual({ until: "2026-11-27T09:00:00Z" });
    expect(apiQuery(parseSearch("range=1h&q=hi").filters, Date.parse("2026-11-27T10:00:00Z"))).toEqual({ from: "2026-11-27T09:00:00Z", q: "hi" });
    // A Message-ID search defaults to the whole retention, and says so only when it differs.
    expect(parseSearch("messageId=a@b").filters.range).toBe("30d");
    expect(buildSearch({ ...parseSearch("messageId=a@b").filters, range: "24h" })).toBe("range=24h&messageId=a%40b");
  });
});

describe("trace details", () => {
  it("opens from a row, puts the trace in the URL and gives focus back when closed", async () => {
    const { user, server, requests } = renderApp({ signedInAs: ADMIN, path: "/tracking" });
    await waitFor(() => expect(bodyRows("Messages").length).toBeGreaterThan(10));
    const trace = server.tracking.traces[1]!;
    const link = within(bodyRows("Messages")[1]!).getByRole("link");
    expect(link).toHaveAccessibleName(/^Details of the message of .* from /);

    // With the keyboard: the link in the row takes focus and Enter opens it.
    link.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Message details" });
    expect(urlParams().get("trace")).toBe(trace.id);
    expect(requests()).toContain(`GET /api/admin/tracking/messages/${trace.id}`);
    expect(await within(dialog).findByRole("list", { name: "What happened" })).toBeInTheDocument();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(link).toHaveAttribute("aria-current", "true");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(urlParams().has("trace")).toBe(false);
    await waitFor(() => expect(link).toHaveFocus());

    // With the mouse: anywhere on the row.
    await user.click(within(bodyRows("Messages")[2]!).getAllByText("Inbound")[0]!);
    expect(await screen.findByRole("dialog", { name: "Message details" })).toBeInTheDocument();
    expect(urlParams().get("trace")).toBe(server.tracking.traces[2]!.id);
    await user.click(screen.getByRole("button", { name: "Close details" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("opens the trace named in a shared link, and says when it is gone", async () => {
    const server = new MockAdminServer();
    const trace = server.tracking.traces.find((candidate) => candidate.status === "junk")!;
    const first = renderApp({ signedInAs: ADMIN, path: `/tracking?trace=${trace.id}` });
    const dialog = await screen.findByRole("dialog", { name: "Message details" });
    expect(await within(dialog).findByText("The message was delivered to the Junk folder.")).toBeInTheDocument();
    first.unmount();

    renderApp({ signedInAs: ADMIN, path: "/tracking?trace=00000000000000000000000000000000" });
    expect(await within(await screen.findByRole("dialog")).findByRole("alert")).toHaveTextContent("It no longer exists.");
  });

  const summary: TraceSummary = {
    id: "0193a1b2c3d4e5f60718293a4b5c6d7e",
    time: "2026-11-27T10:00:00Z",
    direction: "inbound",
    status: "junk",
    sender: "eva@remote.test",
    recipients: ["ana@example.org", "bruno@example.org", "carla@example.org", "dora@example.org"],
    subject: "Hello",
    messageId: "abc@remote.test",
    size: 2048,
    spamScore: 6.5,
    queueId: null,
  };

  function renderTrace(trace: Trace) {
    return renderApp({
      signedInAs: ADMIN,
      path: `/tracking?trace=${trace.id}`,
      intercept: (url) =>
        url.includes(`/tracking/messages/${trace.id}`) ? json(trace) : url.includes("/tracking/messages") ? json({ items: [trace], nextCursor: null }) : null,
    });
  }

  /** The step of the timeline that contains this text. */
  function step(timeline: HTMLElement, text: string | RegExp): HTMLElement {
    return within(timeline).getByText(text).closest<HTMLElement>("ol > li")!;
  }

  it("tells every inbound event in plain language, with the filter's reasons", async () => {
    const inbound: Trace = {
      ...summary,
      source: "smtp",
      client: { ip: "192.0.2.7", helo: "mx.remote.test", tls: true },
      account: null,
      verdict: {
        action: "junk",
        reason: "score",
        score: 6.5,
        tests: [...Object.keys(SIGNALS).map((name) => ({ name, score: 0.5 })), { name: "BRAND_NEW_TEST", score: 1 }],
        spf: { result: "softfail", domain: "remote.test" },
        dkim: [{ result: "pass", domain: "remote.test", selector: "s1" }, { result: "weird", domain: "other.test", selector: "s2" }],
        dmarc: { result: "fail", domain: "remote.test", policy: "quarantine" },
        dnsbl: "zen.blocklist.test",
      },
      deliveries: [
        { recipient: "ana@example.org", status: "delivered", reply: "250 2.0.0 message accepted", nextAttemptAt: null },
        { recipient: "bruno@example.org", status: "junk", reply: "250 2.0.0 message accepted", nextAttemptAt: null },
        { recipient: "carla@example.org", status: "rejected", reply: "550 5.1.1 no such user here", nextAttemptAt: null },
        { recipient: "dora@example.org", status: "deferred", reply: "451 4.3.0 try again later", nextAttemptAt: null },
      ],
      events: [
        { time: "2026-11-27T10:00:00Z", kind: "received", recipient: null, clientIp: "192.0.2.7", helo: "mx.remote.test", tls: true },
        { time: "2026-11-27T10:00:00Z", kind: "rejected", recipient: "carla@example.org", stage: "rcpt", reason: "unknown_recipient", reply: "550 5.1.1 no such user here" },
        { time: "2026-11-27T10:00:01Z", kind: "filtered", recipient: null, action: "junk", score: 6.5 },
        { time: "2026-11-27T10:00:02Z", kind: "delivered", recipient: "ana@example.org", mailbox: "inbox" },
        { time: "2026-11-27T10:00:02Z", kind: "delivered", recipient: "bruno@example.org", mailbox: "junk" },
        { time: "2026-11-27T10:00:03Z", kind: "deferred", recipient: "dora@example.org", reply: "451 4.3.0 try again later" },
        { time: "2026-11-27T10:00:04Z", kind: "rejected", recipient: null, stage: "data", reason: "dmarc", reply: "550 5.7.1 rejected by policy" },
        { time: "2026-11-27T10:00:05Z", kind: "teleported", recipient: null } as unknown as Trace["events"][number],
      ],
    };
    renderTrace(inbound);
    const dialog = await screen.findByRole("dialog", { name: "Message details" });
    const timeline = await within(dialog).findByRole("list", { name: "What happened" });
    const steps = within(timeline).getAllByRole("listitem").filter((item) => item.parentElement === timeline);
    // The unknown kind is ignored.
    expect(steps.map((item) => item.dataset.kind)).toEqual(["received", "rejected", "filtered", "delivered", "delivered", "deferred", "rejected"]);

    expect(steps[0]).toHaveTextContent("Received from mx.remote.test (192.0.2.7) over an encrypted connection (TLS).");

    expect(steps[1]).toHaveTextContent("Refused mail for carla@example.org.");
    expect(steps[1]).toHaveTextContent("This address doesn't exist on this server.");
    expect(steps[1]).toHaveTextContent("Refused when the sending server named the recipient, before any message was sent.");
    expect(steps[1]).toHaveTextContent("This server answered550 5.1.1 no such user here");

    const filtered = steps[2]!;
    expect(filtered).toHaveTextContent("The spam filter marked the message as junk (score 6.5).");
    expect(filtered).toHaveTextContent("The tests below added up to a score over the limit.");
    const checks = within(filtered).getByRole("list", { name: "Sender checks" });
    const [spf, dkim1, dkim2, dmarc, dnsbl] = within(checks).getAllByRole("listitem");
    expect(spf).toHaveTextContent("SPFSoft failfor remote.test");
    expect(dkim1).toHaveTextContent("DKIMPasssignature of remote.test, selector s1");
    expect(dkim2).toHaveTextContent("DKIMweirdsignature of other.test, selector s2");
    expect(dmarc).toHaveTextContent("DMARCFailfor remote.test");
    expect(dmarc).toHaveTextContent('The domain asks receivers to treat mail that fails DMARC as junk (policy "quarantine").');
    expect(dnsbl).toHaveTextContent("The sending server is listed by zen.blocklist.test.");
    const tests = within(within(filtered).getByRole("list", { name: "Tests that fired" })).getAllByRole("listitem");
    expect(tests).toHaveLength(12);
    // All eleven signals of the contract have an explanation of their own.
    expect(Object.keys(SIGNALS).sort()).toEqual(
      ["DMARC_FAIL", "DNSBL_LISTED", "HELO_IP", "HELO_UNRESOLVED", "MISSING_DATE", "MISSING_FROM", "MISSING_MESSAGE_ID", "NO_DKIM", "NO_RDNS", "SPF_FAIL", "SPF_SOFTFAIL"],
    );
    const explanations = tests.slice(0, 11).map((test) => test.querySelector("p")!.textContent);
    expect(new Set(explanations).size).toBe(11);
    expect(tests[0]).toHaveTextContent("DMARC_FAIL");
    expect(tests[0]).toHaveTextContent("The message fails DMARC");
    expect(tests[0]).toHaveTextContent("+0.5");
    // An unknown test shows as it is, without an explanation.
    expect(tests[11]).toHaveTextContent("BRAND_NEW_TEST");
    expect(tests[11]!.querySelector("p")).toBeNull();

    expect(steps[3]).toHaveTextContent("Delivered to the Inbox of ana@example.org.");
    expect(steps[4]).toHaveTextContent("Delivered to the Junk folder of bruno@example.org.");
    expect(steps[5]).toHaveTextContent("Couldn't store the message for dora@example.org, and asked the sending server to try again later.");
    expect(steps[5]).toHaveTextContent("451 4.3.0 try again later");
    expect(steps[6]).toHaveTextContent("Refused the message.");
    expect(steps[6]).toHaveTextContent("The message fails the DMARC policy of the sender's domain.");
    expect(steps[6]).toHaveTextContent("Refused after the whole message had been received.");
    expect(steps[6]).toHaveTextContent("550 5.7.1 rejected by policy");

    // The facts of the message and one entry per recipient.
    expect(dialog).toHaveTextContent("Fromeva@remote.test");
    expect(dialog).toHaveTextContent("SubjectHello");
    expect(dialog).toHaveTextContent("Message-IDabc@remote.test");
    expect(dialog).toHaveTextContent("Size2 kB");
    expect(dialog).toHaveTextContent("Spam score6.5");
    expect(dialog).toHaveTextContent("Arrived throughSMTP");
    expect(dialog).toHaveTextContent("Sending hostmx.remote.test (192.0.2.7), encrypted with TLS");
    const recipients = within(within(dialog).getByRole("list", { name: "Recipients" })).getAllByRole("listitem");
    expect(recipients.map((item) => item.textContent)).toEqual([
      "ana@example.orgDeliveredThis server's last reply250 2.0.0 message accepted",
      "bruno@example.orgJunkThis server's last reply250 2.0.0 message accepted",
      "carla@example.orgRejectedThis server's last reply550 5.1.1 no such user here",
      "dora@example.orgDeferredThis server's last reply451 4.3.0 try again later",
    ]);
    // Addresses, hosts and replies read left to right in any language.
    expect(within(steps[0]!).getByText("192.0.2.7")).toHaveAttribute("dir", "ltr");
    expect(within(steps[1]!).getByText("550 5.1.1 no such user here")).toHaveAttribute("dir", "ltr");
  });

  it("tells every outbound event: submission, queue, attempts and notices", async () => {
    const next = new Date(Date.now() + 15 * 60_000).toISOString();
    const outbound: Trace = {
      ...summary,
      direction: "outbound",
      status: "deferred",
      sender: "ana@example.org",
      recipients: ["eva@remote.test", "bruno@example.org", "slow@remote.test", "gone@remote.test", "waiting@remote.test"],
      spamScore: null,
      queueId: "4f2a9c1e",
      source: "smtp",
      client: { ip: "192.0.2.31", helo: "[192.0.2.31]", tls: false },
      account: "ana@example.org",
      verdict: null,
      deliveries: [
        { recipient: "eva@remote.test", status: "delivered", reply: "250 2.0.0 OK", nextAttemptAt: null },
        { recipient: "bruno@example.org", status: "delivered", reply: "250 2.0.0 delivered", nextAttemptAt: null },
        { recipient: "slow@remote.test", status: "deferred", reply: "451 4.7.1 greylisted", nextAttemptAt: next },
        { recipient: "gone@remote.test", status: "bounced", reply: "550 5.1.1 user unknown", nextAttemptAt: null },
        { recipient: "waiting@remote.test", status: "queued", reply: null, nextAttemptAt: null },
      ],
      events: [
        { time: "2026-11-27T10:00:00Z", kind: "submitted", recipient: null, account: "ana@example.org", source: "smtp", clientIp: "192.0.2.31", tls: false },
        { time: "2026-11-27T10:00:00Z", kind: "submitted", recipient: null, account: "ana@example.org", source: "web", clientIp: null, tls: true },
        { time: "2026-11-27T10:00:00Z", kind: "submitted", recipient: null, account: "ana@example.org", source: "smtp", clientIp: "2001:db8::1", tls: true },
        { time: "2026-11-27T10:00:01Z", kind: "queued", recipient: null, queueId: "4f2a9c1e" },
        {
          time: "2026-11-27T10:00:02Z", kind: "attempt", recipient: "eva@remote.test", result: "delivered", local: false,
          remoteHost: "mx.remote.test", remoteIp: "198.51.100.24", tls: { version: "TLSv1.3", verified: true }, tlsPolicy: "dane", reply: "250 2.0.0 OK", nextAttemptAt: null,
        },
        {
          time: "2026-11-27T10:00:03Z", kind: "attempt", recipient: "bruno@example.org", result: "delivered", local: true,
          remoteHost: null, remoteIp: null, tls: null, tlsPolicy: null, reply: "250 2.0.0 delivered", nextAttemptAt: null,
        },
        {
          time: "2026-11-27T10:00:04Z", kind: "attempt", recipient: "slow@remote.test", result: "deferred", local: false,
          remoteHost: null, remoteIp: null, tls: null, reply: null, nextAttemptAt: next,
        },
        {
          time: "2026-11-27T10:00:05Z", kind: "attempt", recipient: "slow@remote.test", result: "deferred", local: false,
          remoteHost: "mx2.remote.test", remoteIp: "198.51.100.25", tls: { version: "TLSv1.2", verified: false }, tlsPolicy: "opportunistic", reply: "451 4.7.1 greylisted", nextAttemptAt: next,
        },
        {
          time: "2026-11-27T10:00:06Z", kind: "attempt", recipient: "gone@remote.test", result: "bounced", local: false,
          remoteHost: "mx.remote.test", remoteIp: "198.51.100.24", tls: false, tlsPolicy: "carrier-pigeon", reply: "550 5.1.1 user unknown", nextAttemptAt: null,
        },
        {
          time: "2026-11-27T10:00:07Z", kind: "attempt", recipient: "eva@remote.test", result: "delivered", local: false,
          remoteHost: "mx.remote.test", remoteIp: "198.51.100.24", tls: { version: "TLSv1.3", verified: null }, tlsPolicy: "dane-encrypt-only", reply: "250 2.0.0 OK", nextAttemptAt: null,
        },
        { time: "2026-11-27T10:00:08Z", kind: "dsn", recipient: "gone@remote.test", notice: "failure", to: "ana@example.org" },
        { time: "2026-11-27T10:00:09Z", kind: "dsn", recipient: "slow@remote.test", notice: "delay", to: "ana@example.org" },
      ],
    };
    renderTrace(outbound);
    const dialog = await screen.findByRole("dialog", { name: "Message details" });
    const timeline = await within(dialog).findByRole("list", { name: "What happened" });
    const steps = within(timeline).getAllByRole("listitem").filter((item) => item.parentElement === timeline);
    expect(steps).toHaveLength(12);

    expect(steps[0]).toHaveTextContent("Submitted by ana@example.org from 192.0.2.31 over an unencrypted connection.");
    expect(steps[1]).toHaveTextContent("Submitted by ana@example.org through the webmail.");
    expect(steps[2]).toHaveTextContent("Submitted by ana@example.org from 2001:db8::1 over an encrypted connection (TLS).");
    expect(steps[3]).toHaveTextContent("Placed in the outbound queue as 4f2a9c1e.");

    expect(steps[4]).toHaveTextContent("Delivered to eva@remote.test.");
    expect(steps[4]).toHaveTextContent("Receiving server: mx.remote.test (198.51.100.24).");
    expect(steps[4]).toHaveTextContent("Encrypted with TLSv1.3; the server's certificate was verified.");
    expect(steps[4]).toHaveTextContent("TLS policy: DANE. The recipient's domain publishes its mail server's certificate in DNS, signed with DNSSEC");
    expect(steps[4]).toHaveTextContent("The receiving server answered250 2.0.0 OK");

    expect(steps[5]).toHaveTextContent("Delivered to bruno@example.org.");
    expect(steps[5]).toHaveTextContent("The recipient's mailbox is on this server.");
    expect(steps[5]).not.toHaveTextContent("Encrypted");
    expect(steps[5]).not.toHaveTextContent("TLS policy");

    expect(steps[6]).toHaveTextContent("Delivery to slow@remote.test failed for now; the queue will try again.");
    expect(steps[6]).toHaveTextContent("No mail server of the recipient's domain could be reached.");
    expect(steps[6]).toHaveTextContent(/Next attempt: .*\(in 1[45] minutes\)/);
    expect(within(steps[6]!).getByText(/in 1[45] minutes/).closest("time")).toHaveAttribute("datetime", next);
    // Traces written before DANE have no policy.
    expect(steps[6]).not.toHaveTextContent("TLS policy");

    expect(steps[7]).toHaveTextContent("Receiving server: mx2.remote.test (198.51.100.25).");
    expect(steps[7]).toHaveTextContent("Encrypted with TLSv1.2, but the server's certificate could not be verified.");
    expect(steps[7]).toHaveTextContent("The receiving server answered451 4.7.1 greylisted");
    expect(steps[7]).toHaveTextContent("TLS policy: Opportunistic. Neither DANE nor an MTA-STS policy covers the recipient's domain");

    expect(steps[8]).toHaveTextContent("Delivery to gone@remote.test failed for good.");
    expect(steps[8]).toHaveTextContent("The connection was not encrypted.");
    expect(steps[8]).toHaveTextContent("550 5.1.1 user unknown");
    expect(steps[8]).toHaveTextContent("TLS policy: carrier-pigeon");
    expect(steps[9]).toHaveTextContent("Encrypted with TLSv1.3; the server's certificate was not checked.");
    expect(steps[9]).toHaveTextContent("TLS policy: DANE, encryption only.");

    expect(steps[10]).toHaveTextContent("Sent a failure notice about gone@remote.test to ana@example.org.");
    expect(steps[11]).toHaveTextContent("Sent a delay notice about slow@remote.test to ana@example.org: the message is still being retried.");
    expect(step(timeline, "4f2a9c1e")).toBe(steps[3]);

    expect(dialog).toHaveTextContent("At least one recipient waits for another delivery attempt.");
    expect(dialog).toHaveTextContent("Queue ID4f2a9c1e");
    expect(dialog).toHaveTextContent("Submitted byana@example.org");
    expect(dialog).toHaveTextContent("Sending host[192.0.2.31] (192.0.2.31), not encrypted");
    const recipients = within(within(dialog).getByRole("list", { name: "Recipients" })).getAllByRole("listitem");
    expect(recipients[0]).toHaveTextContent("eva@remote.testDeliveredThe receiving server's last reply250 2.0.0 OK");
    expect(recipients[2]).toHaveTextContent(/slow@remote\.testDeferred.*451 4\.7\.1 greylisted.*Next attempt: .*\(in 1[45] minutes\)/);
    expect(recipients[3]).toHaveTextContent("gone@remote.testBounced");
    expect(recipients[4]).toHaveTextContent(/^waiting@remote\.testQueued$/);
  });

  it("says why DANE ruled a server out", async () => {
    const server = new MockAdminServer();
    const trace = server.tracking.traces.find((candidate) =>
      candidate.events.some((event) => event.kind === "attempt" && event.tlsPolicy?.startsWith("dane-fail: ")),
    )!;
    renderTrace(trace);
    const dialog = await screen.findByRole("dialog", { name: "Message details" });
    const timeline = await within(dialog).findByRole("list", { name: "What happened" });
    const attempts = within(timeline)
      .getAllByRole("listitem")
      .filter((item) => item.parentElement === timeline && item.textContent!.includes("TLS policy"));
    expect(attempts.length).toBeGreaterThan(0);
    // The reason, unless the reply already says it.
    const [first, last] = [attempts[0]!, attempts.at(-1)!];
    expect(first).toHaveTextContent("Why DANE ruled the server outTLSA lookup for _25._tcp.mx.notary.example failed: SERVFAIL");
    expect(last).toHaveTextContent("Receiving server: mx.notary.example (203.0.113.25).");
    expect(last).toHaveTextContent("Delivery to escrow@notary.example failed for now; the queue will try again.");
    expect(last).toHaveTextContent("TLS policy: DANE failed.");
    expect(last).toHaveTextContent("The receiving server answered451 4.7.5 TLS handshake with mx.notary.example failed: the certificate matches no TLSA record");
    expect(last).not.toHaveTextContent("Why DANE ruled the server out");
  });

  it("says what an MTA-STS policy decided", async () => {
    const next = new Date(Date.now() + 15 * 60_000).toISOString();
    const notNamed = "mx.rogue.test is not an MX host the MTA-STS policy of remote.test names";
    const attempt = { kind: "attempt" as const, local: false, remoteIp: "198.51.100.24", nextAttemptAt: null };
    const trace: Trace = {
      ...summary,
      direction: "outbound",
      status: "deferred",
      sender: "ana@example.org",
      recipients: ["eva@remote.test", "slow@remote.test"],
      spamScore: null,
      queueId: "5b3c0d2f",
      source: "web",
      client: null,
      account: "ana@example.org",
      verdict: null,
      deliveries: [
        { recipient: "eva@remote.test", status: "delivered", reply: "250 2.0.0 OK", nextAttemptAt: null },
        { recipient: "slow@remote.test", status: "deferred", reply: "451 4.7.5 TLS handshake failed", nextAttemptAt: next },
      ],
      events: [
        {
          ...attempt, time: "2026-11-27T10:00:01Z", recipient: "eva@remote.test", result: "delivered",
          remoteHost: "mx.remote.test", tls: { version: "TLSv1.3", verified: true }, tlsPolicy: "required", reply: "250 2.0.0 OK",
        },
        {
          ...attempt, time: "2026-11-27T10:00:02Z", recipient: "eva@remote.test", result: "delivered",
          remoteHost: "mx.remote.test", tls: { version: "TLSv1.3", verified: false }, tlsPolicy: "mta-sts-testing", reply: "250 2.0.0 OK",
        },
        {
          ...attempt, time: "2026-11-27T10:00:03Z", recipient: "slow@remote.test", result: "deferred", nextAttemptAt: next,
          remoteHost: null, remoteIp: null, tls: null, tlsPolicy: `mta-sts-fail: ${notNamed}`, reply: null,
        },
        {
          ...attempt, time: "2026-11-27T10:00:04Z", recipient: "slow@remote.test", result: "deferred", nextAttemptAt: next,
          remoteHost: "mx.remote.test", tls: false, tlsPolicy: "mta-sts-fail: 451 4.7.5 TLS handshake failed", reply: "451 4.7.5 TLS handshake failed",
        },
      ],
    };
    renderTrace(trace);
    const dialog = await screen.findByRole("dialog", { name: "Message details" });
    const timeline = await within(dialog).findByRole("list", { name: "What happened" });
    const steps = within(timeline).getAllByRole("listitem").filter((item) => item.parentElement === timeline);
    expect(steps).toHaveLength(4);
    expect(steps[0]).toHaveTextContent("TLS policy: Encryption required (MTA-STS).");
    expect(steps[1]).toHaveTextContent("TLS policy: MTA-STS, testing. The recipient's domain publishes an MTA-STS policy in testing mode");
    expect(steps[2]).toHaveTextContent("TLS policy: MTA-STS failed.");
    expect(steps[2]).toHaveTextContent(`Why MTA-STS ruled the server out${notNamed}`);
    expect(within(steps[2]!).getByText(notNamed)).toHaveAttribute("dir", "ltr");
    // The reason, unless the reply already says it.
    expect(steps[3]).toHaveTextContent("TLS policy: MTA-STS failed.");
    expect(steps[3]).not.toHaveTextContent("Why MTA-STS ruled the server out");
    for (const item of steps) expect(item).not.toHaveTextContent(/TLS policy: <?mta-sts/);
  });

  it("shows a refusal without a message, a bounce's empty sender and a verdict without its step", async () => {
    const refused: Trace = {
      ...summary,
      status: "rejected",
      sender: "",
      recipients: ["nobody@example.org"],
      subject: null,
      messageId: null,
      size: null,
      spamScore: null,
      source: "smtp",
      client: { ip: "192.0.2.7", helo: "mx.remote.test", tls: false },
      account: null,
      verdict: { action: "reject", reason: "brand-new-reason", score: 9, tests: [], spf: { result: "none", domain: "" }, dkim: [], dmarc: null, dnsbl: null },
      deliveries: [{ recipient: "nobody@example.org", status: "rejected", reply: "550 5.7.1 relaying denied", nextAttemptAt: null }],
      events: [
        { time: "2026-11-27T10:00:00Z", kind: "received", recipient: null, clientIp: "192.0.2.7", helo: "mx.remote.test", tls: false },
        { time: "2026-11-27T10:00:00Z", kind: "rejected", recipient: "nobody@example.org", stage: "rcpt", reason: "relay_denied", reply: "550 5.7.1 relaying denied" },
        { time: "2026-11-27T10:00:01Z", kind: "rejected", recipient: "full@example.org", stage: "rcpt", reason: "mailbox_full", reply: "452 4.2.2 mailbox full" },
      ],
    };
    renderTrace(refused);
    const dialog = await screen.findByRole("dialog", { name: "Message details" });
    const timeline = await within(dialog).findByRole("list", { name: "What happened" });
    expect(timeline).toHaveTextContent("Received from mx.remote.test (192.0.2.7) over an unencrypted connection.");
    expect(timeline).toHaveTextContent("it doesn't pass on mail for strangers (relaying denied)");
    expect(timeline).toHaveTextContent("The recipient's mailbox is full: the sending server will try again later.");
    expect(dialog).toHaveTextContent("Empty sender (a bounce or another automatic notice)");
    expect(dialog).toHaveTextContent("No message was received: the recipient was refused first.");
    expect(dialog).not.toHaveTextContent("Message-ID");
    expect(dialog).toHaveTextContent("This server refused the message; the sender's server tells the sender.");
    const filter = within(dialog).getByRole("region", { name: "Spam filter" });
    expect(filter).toHaveTextContent("brand-new-reason");
    expect(filter).toHaveTextContent("The message has no DKIM signature.");
    expect(filter).toHaveTextContent("No test of the spam filter fired.");
    // In the list too (behind the open panel).
    expect(screen.getAllByText("Empty sender (bounce)").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Refused before any message was sent").length).toBeGreaterThan(0);
  });
});

describe("translations", () => {
  it("shows the tracking center right to left, with addresses left to right", async () => {
    const server = new MockAdminServer();
    const trace = server.tracking.traces[1]!;
    renderApp({ signedInAs: ADMIN, locale: PSEUDO_RTL_LOCALE, path: `/tracking?trace=${trace.id}` });
    const dialog = await screen.findByRole("dialog", { name: "Message details" });
    expect(document.documentElement.dir).toBe("rtl");
    const timeline = await within(dialog).findByRole("list", { name: "What happened" });
    expect(timeline).toHaveTextContent(`Delivered to ${trace.recipients[0]}.`);
    expect(within(timeline).getByText(trace.recipients[0]!)).toHaveAttribute("dir", "ltr");
  });

  it("shows the log page in Spanish", async () => {
    renderApp({ signedInAs: ADMIN, locale: "es", path: "/logs" });
    expect(await screen.findByRole("heading", { level: 1, name: "Registros" })).toBeInTheDocument();
    expect(await screen.findByRole("log", { name: "Registro del servidor" })).toBeInTheDocument();
    expect(await screen.findByText(/Solo guarda sus 2\.?000 líneas más recientes, en memoria/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pausar" })).toBeInTheDocument();
  });
});

describe("mock traces", () => {
  it("has a trace of every kind the contract describes, within the last 30 days", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    const traces = server.tracking.traces;
    const has = (test: (trace: Trace) => boolean) => expect(traces.some(test)).toBe(true);
    const event = (trace: Trace, kind: string) => trace.events.find((candidate) => candidate.kind === kind) as Record<string, unknown> | undefined;

    for (const trace of traces) {
      expect(trace.id).toMatch(/^[0-9a-f]{32}$/);
      expect(TRACE_STATUSES).toContain(trace.status);
      expect(trace.deliveries.map((delivery) => delivery.recipient)).toEqual(trace.recipients);
      expect(Date.now() - Date.parse(trace.time)).toBeLessThan(30 * 86_400_000);
      expect(trace.verdict === null || trace.direction === "inbound").toBe(true);
      expect(trace.events.map((entry) => entry.time)).toEqual(trace.events.map((entry) => entry.time).sort());
    }
    expect(new Set(traces.map((trace) => trace.id)).size).toBe(traces.length);
    expect(traces.map((trace) => trace.time)).toEqual(traces.map((trace) => trace.time).sort().reverse());

    has((trace) => trace.direction === "inbound" && trace.status === "delivered" && event(trace, "delivered")?.mailbox === "inbox");
    has((trace) => trace.status === "junk" && trace.verdict?.reason === "score" && trace.verdict.tests.length > 2);
    has((trace) => trace.status === "junk" && trace.verdict?.reason === "dmarc-quarantine");
    has((trace) => trace.status === "rejected" && trace.verdict?.reason === "dmarc-reject" && event(trace, "rejected")?.reason === "dmarc");
    has((trace) => trace.status === "rejected" && event(trace, "rejected")?.reason === "spam" && trace.verdict?.dnsbl !== null);
    for (const reason of ["unknown_recipient", "relay_denied", "dnsbl"]) {
      has((trace) => event(trace, "rejected")?.stage === "rcpt" && event(trace, "rejected")?.reason === reason && trace.size === null && trace.subject === null && trace.messageId === null);
    }
    has((trace) => trace.direction === "inbound" && trace.status === "deferred" && Boolean(event(trace, "deferred")));
    // The content filter: a recipient held in quarantine, with the engine's part of the verdict.
    has((trace) => trace.deliveries.some((delivery) => delivery.status === "quarantined") && Boolean(event(trace, "quarantined")) && Boolean(trace.verdict?.engine));
    has((trace) => trace.direction === "inbound" && trace.sender === "");
    has((trace) => trace.direction === "outbound" && trace.status === "delivered" && event(trace, "attempt")?.local === false && (event(trace, "attempt")?.tls as { verified: boolean }).verified);
    has((trace) => trace.direction === "outbound" && event(trace, "attempt")?.local === true && trace.source === "web" && trace.client === null);
    has((trace) => trace.direction === "outbound" && trace.status === "deferred" && Date.parse(trace.deliveries[0]!.nextAttemptAt!) > Date.now());
    has((trace) => trace.status === "bounced" && event(trace, "dsn")?.notice === "failure");
    has((trace) => trace.status === "bounced" && event(trace, "dsn")?.notice === "delay");
    has((trace) => trace.status === "queued" && trace.deliveries.every((delivery) => delivery.reply === null) && Boolean(trace.queueId));
    has((trace) => trace.direction === "outbound" && new Set(trace.deliveries.map((delivery) => delivery.status)).size > 1);
    // Every TLS policy of docs/dane.md the mock can have: none for local delivery.
    const policies = new Set(traces.flatMap((trace) => trace.events.flatMap((entry) => (entry.kind === "attempt" ? [entry.local ? `local:${entry.tlsPolicy}` : (entry.tlsPolicy ?? "none").replace(/^dane-fail: .*/, "dane-fail")] : []))));
    expect([...policies].sort()).toEqual(["dane", "dane-encrypt-only", "dane-fail", "local:null", "opportunistic"]);
    // Spread over the whole month, with something in the last hour.
    expect(Date.now() - Date.parse(traces[0]!.time)).toBeLessThan(3_600_000);
    expect(Date.now() - Date.parse(traces[traces.length - 1]!.time)).toBeGreaterThan(29 * 86_400_000);
  });

  it("searches as the contract says and answers without a total", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    const all = await search(server, "?limit=500");
    expect(all).not.toHaveProperty("total");
    expect(all.nextCursor).toBeNull();
    expect(all.items).toHaveLength(server.tracking.traces.length);
    expect(Object.keys(all.items[0]!).sort()).toEqual(["direction", "id", "messageId", "queueId", "recipients", "sender", "size", "spamScore", "status", "subject", "time"]);

    const first = await search(server);
    expect(first.items).toHaveLength(50);
    const second = await search(server, `?cursor=${first.nextCursor}`);
    expect(second.items[0]!.id).toBe(all.items[50]!.id);

    const day = new Date(Date.now() - 86_400_000).toISOString();
    const hour = new Date(Date.now() - 3_600_000).toISOString();
    const window = await search(server, `?from=${day}&until=${hour}&limit=500`);
    expect(window.items.length).toBeGreaterThan(5);
    for (const item of window.items) {
      expect(item.time >= day.slice(0, 19)).toBe(true);
      expect(Date.parse(item.time)).toBeLessThan(Date.parse(hour));
    }

    for (const item of (await search(server, "?sender=PARTNER.example&limit=500")).items) expect(item.sender).toContain("partner.example");
    for (const item of (await search(server, "?recipient=Kenji&limit=500")).items) expect(item.recipients.join()).toContain("kenji");
    for (const item of (await search(server, "?direction=outbound&status=bounced&limit=500")).items) {
      expect([item.direction, item.status]).toEqual(["outbound", "bounced"]);
    }
    for (const item of (await search(server, "?q=INVOICE&limit=500")).items) expect(item.subject!.toLowerCase()).toContain("invoice");
    const known = all.items.find((item) => item.messageId)!;
    expect((await search(server, `?messageId=${encodeURIComponent(`<${known.messageId}>`)}`)).items.map((item) => item.id)).toEqual([known.id]);
    expect((await search(server, `?messageId=${encodeURIComponent(known.messageId!)}`)).items).toHaveLength(1);
    expect((await search(server, `?messageId=${encodeURIComponent(known.messageId!.toUpperCase())}`)).items).toHaveLength(0);

    const invalid = async (query: string) => {
      const response = await server.handle(`/api/admin/tracking/messages?${query}`);
      return response!.status === 422 ? ((await response!.json()) as { errors: { field: string; code: string }[] }).errors[0] : null;
    };
    expect(await invalid("from=yesterday")).toEqual({ field: "from", code: "value.invalid" });
    expect(await invalid("until=2026-11-27")).toEqual({ field: "until", code: "value.invalid" });
    expect(await invalid("direction=sideways")).toEqual({ field: "direction", code: "value.invalid" });
    expect(await invalid("status=lost")).toEqual({ field: "status", code: "value.invalid" });
    expect(await invalid("limit=0")).toEqual({ field: "limit", code: "value.invalid" });
    expect(await invalid("cursor=%21%21")).toEqual({ field: "cursor", code: "value.invalid" });
    expect(await invalid(`sender=${"a".repeat(257)}`)).toEqual({ field: "sender", code: "value.invalid" });
    expect((await server.handle("/api/admin/tracking/messages/nope"))!.status).toBe(404);
  });
});

describe("tracking for a domain admin", () => {
  it("offers Tracking but not Logs, and lists only mail of their domain", async () => {
    const { server } = renderApp({ signedInAs: DOMAIN_ADMIN, path: "/tracking?range=30d" });
    await waitFor(() => expect(bodyRows("Messages").length).toBeGreaterThan(10));
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    expect(within(nav).getByRole("link", { name: "Tracking" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).queryByRole("link", { name: "Logs" })).not.toBeInTheDocument();
    expect(screen.getByText(/Find a message of the domains you manage/)).toBeInTheDocument();
    for (const row of bodyRows("Messages")) expect(row).toHaveTextContent("@example.org");

    // Scoping in the mock, as the contract says.
    const mine = await search(server, "?limit=500");
    expect(mine.items.length).toBeGreaterThan(20);
    expect(mine.items.length).toBeLessThan(server.tracking.traces.length);
    for (const item of mine.items) {
      const senderMine = item.sender.endsWith("@example.org");
      expect(senderMine || item.recipients.some((recipient) => recipient.endsWith("@example.org"))).toBe(true);
      // Other domains' recipients are left out unless the sender is theirs.
      if (!senderMine) for (const recipient of item.recipients) expect(recipient).toMatch(/@example\.org$/);
    }
    // Their own sender: every recipient stays, whatever its domain.
    expect(mine.items.some((item) => item.sender === "lucia@example.org" && item.recipients.includes("kenji@acme.example"))).toBe(true);
    // A hidden recipient can't be found by searching for it.
    const shared = server.tracking.traces.find((trace) => trace.recipients.length === 2 && trace.recipients.includes("kenji@acme.example") && trace.direction === "inbound")!;
    const found = await search(server, `?recipient=kenji&direction=inbound&limit=500`);
    expect(found.items.map((item) => item.id)).not.toContain(shared.id);

    const detail = (await (await server.handle(`/api/admin/tracking/messages/${shared.id}`))!.json()) as Trace;
    expect(detail.recipients).toEqual(["ana@example.org"]);
    expect(detail.deliveries.map((delivery) => delivery.recipient)).toEqual(["ana@example.org"]);
    expect(detail.events.map((entry) => [entry.kind, entry.recipient])).toEqual([["received", null], ["filtered", null], ["delivered", "ana@example.org"]]);

    const foreign = server.tracking.traces.find((trace) => ![trace.sender, ...trace.recipients].some((address) => address.endsWith("@example.org")))!;
    expect((await server.handle(`/api/admin/tracking/messages/${foreign.id}`))!.status).toBe(403);
    expect(mine.items.map((item) => item.id)).not.toContain(foreign.id);
    expect((await server.handle("/api/admin/tracking/messages/nope"))!.status).toBe(404);
    const logs = await server.handle("/api/admin/logs");
    expect(logs!.status).toBe(403);
    expect(((await logs!.json()) as { code: string }).code).toBe("admin.forbidden");
  });

  it("shows no access instead of the log when a domain admin opens its address", async () => {
    const { requests } = renderApp({ signedInAs: DOMAIN_ADMIN, path: "/logs" });
    expect(await screen.findByText("Only server administrators can see the server log")).toBeInTheDocument();
    expect(screen.getByText("Your admin role doesn't allow this.")).toBeInTheDocument();
    expect(screen.queryByRole("log")).not.toBeInTheDocument();
    expect(requests().some((request) => request.includes("/api/admin/logs"))).toBe(false);
  });

  it("says so when the server refuses a trace of another domain", async () => {
    const server = new MockAdminServer();
    const foreign = server.tracking.traces.find((trace) => ![trace.sender, ...trace.recipients].some((address) => address.endsWith("@example.org")))!;
    renderApp({ signedInAs: DOMAIN_ADMIN, path: `/tracking?trace=${foreign.id}` });
    expect(await within(await screen.findByRole("dialog")).findByRole("alert")).toHaveTextContent("Your admin role doesn't allow this.");
  });
});
