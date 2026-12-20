import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockAdminServer } from "../../mock/server.ts";
import { problem, renderApp } from "../../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

const ADMIN = "admin@rustpost.test";
const DOMAIN_ADMIN = "lucia@example.org";
const API = "/api/admin/antispam/engine";

type Fetch = ReturnType<typeof renderApp>["fetchMock"];
const calls = (fetchMock: Fetch, method: string, path: string) =>
  fetchMock.mock.calls.filter(([input, init]) => (init?.method ?? "GET") === method && new URL(String(input), "http://x").pathname === path);

describe("quarantine", () => {
  it("lets a server admin view, release and delete held messages after confirming", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN });
    const nav = await screen.findByRole("navigation", { name: "Admin sections" });
    await user.click(within(nav).getByRole("link", { name: "Quarantine" }));
    const table = await screen.findByRole("table", { name: "Held messages" });
    expect(within(table).getAllByRole("row")).toHaveLength(4);

    await user.click(within(table).getByRole("button", { name: "View Your account is limited" }));
    const view = await screen.findByRole("dialog", { name: "Held message" });
    expect(await within(view).findByText(/Confirm your password urgently/)).toBeInTheDocument();
    expect(within(view).queryByRole("link")).not.toBeInTheDocument();
    await user.click(within(view).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(within(table).getByRole("button", { name: "Release Your account is limited" }));
    const release = await screen.findByRole("dialog", { name: "Release this message?" });
    expect(release).toHaveTextContent("ana@rustpost.test");
    await user.click(within(release).getByRole("button", { name: "Release" }));
    expect(await screen.findByText("Released to the inbox of ana@rustpost.test.")).toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByRole("table", { name: "Held messages" })).getAllByRole("row")).toHaveLength(3));

    await user.click(within(screen.getByRole("table", { name: "Held messages" })).getByRole("button", { name: "Delete Invoice 2026-118 overdue" }));
    const remove = await screen.findByRole("dialog", { name: "Delete this message?" });
    await user.click(within(remove).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Held message deleted.")).toBeInTheDocument();
    expect(calls(fetchMock, "POST", `${API}/quarantine/0193q0001/release`)).toHaveLength(1);
    expect(calls(fetchMock, "DELETE", `${API}/quarantine/0193q0002`)).toHaveLength(1);
  });

  it("shows a domain admin only their domains, and explains a release that failed", async () => {
    const { user } = renderApp({
      signedInAs: DOMAIN_ADMIN,
      path: "/quarantine",
      intercept: (url, init) => (url.endsWith("/release") && init.method === "POST" ? problem(409, "quarantine.busy") : null),
    });
    const table = await screen.findByRole("table", { name: "Held messages" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("bo@example.org");
    await user.click(within(rows[0]!).getByRole("button", { name: /^Release/ }));
    const dialog = await screen.findByRole("dialog", { name: "Release this message?" });
    await user.click(within(dialog).getByRole("button", { name: "Release" }));
    expect(await within(dialog).findByText("The message is being released right now. Reload the list in a moment.")).toBeInTheDocument();
  });

  it("filters by domain from the address", async () => {
    const { fetchMock } = renderApp({ signedInAs: ADMIN, path: "/quarantine?domain=example.org" });
    const table = await screen.findByRole("table", { name: "Held messages" });
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(calls(fetchMock, "GET", `${API}/quarantine`).map(([input]) => String(input))).toContain(`${API}/quarantine?domain=example.org&limit=50`);
  });
});

describe("domain spam policy", () => {
  it("lets a domain admin set thresholds, shows the server's errors, and goes back to the server's settings", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: DOMAIN_ADMIN, path: "/domains/example.org" });
    const section = (await screen.findByRole("heading", { name: "Spam filter" })).closest<HTMLElement>("section")!;
    // The heading shows while the policy loads; wait for the form.
    const junk = await within(section).findByRole("textbox", { name: "Deliver to Junk at a score of" });
    const reject = within(section).getByRole("textbox", { name: "Refuse at a score of" });
    await user.type(junk, "8");
    await user.type(reject, "6");
    await user.click(within(section).getByRole("button", { name: "Save" }));
    expect(await within(section).findByText("The score for refusing must be above the score for Junk.")).toBeInTheDocument();
    expect(reject).toBeInvalid();

    await user.clear(reject);
    await user.type(reject, "15");
    await user.click(within(section).getByRole("combobox", { name: "Quarantine" }));
    await user.click(await screen.findByRole("option", { name: "No quarantine: to Junk instead" }));
    await user.click(within(section).getByRole("combobox", { name: "Users' own spam sensitivity" }));
    await user.click(await screen.findByRole("option", { name: "Not allowed" }));
    await user.click(within(section).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Spam settings of example.org saved.")).toBeInTheDocument();
    const puts = calls(fetchMock, "PUT", `${API}/domains/example.org`).map(([, init]) => JSON.parse(String(init?.body)) as unknown);
    expect(puts.at(-1)).toEqual({ junkThreshold: 8, rejectThreshold: 15, quarantineThreshold: null, allowUserPreferences: false });

    await user.click(within(section).getByRole("button", { name: "Use the server's settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Use the server's spam settings for example.org?" });
    await user.click(within(dialog).getByRole("button", { name: "Use the server's" }));
    expect(await screen.findByText("example.org follows the server's spam settings again.")).toBeInTheDocument();
    expect(calls(fetchMock, "DELETE", `${API}/domains/example.org`)).toHaveLength(1);
    // Confirming the dialog does not submit the form it was opened from.
    expect(calls(fetchMock, "PUT", `${API}/domains/example.org`)).toHaveLength(2);
    await waitFor(() => expect(within(section).getByRole("textbox", { name: "Deliver to Junk at a score of" })).toHaveValue(""));
  });

  it("is not shown when the server runs without the content filter", async () => {
    renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url) => (url.includes("/engine/domains/") ? problem(409, "engine.unavailable") : null),
    });
    await screen.findByRole("heading", { name: "Mail filters" });
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Spam filter" })).not.toBeInTheDocument());
  });
});

describe("message trace: content filter", () => {
  it("shows each recipient's decision, the signals and the quarantine", async () => {
    // Trace ids are the same in every mock server.
    const trace = new MockAdminServer().tracking.traces.find((candidate) =>
      candidate.deliveries.some((delivery) => delivery.status === "quarantined"),
    )!;
    renderApp({ signedInAs: ADMIN, path: `/tracking?trace=${trace.id}` });
    const drawer = await screen.findByRole("dialog", { name: "Message details" });
    const recipients = await within(drawer).findByRole("list", { name: "Recipients" });
    expect(within(recipients).getByText("Quarantined")).toBeInTheDocument();
    const content = within(drawer).getByRole("heading", { name: "Content filter" }).closest<HTMLElement>("section")!;
    expect(within(content).getByRole("region", { name: `Decision for ${trace.recipients[0]}` })).toHaveTextContent("Quarantine");
    const signals = within(content).getByRole("table", { name: "Signals" });
    expect(within(signals).getByText("URL_LOOKALIKE")).toBeInTheDocument();
    expect(within(signals).getByText("Not counted: a stronger signal of the same kind counts instead.")).toBeInTheDocument();
    expect(within(content).getByRole("table", { name: "Analyzers" })).toHaveTextContent("Ran out of time");
    const timeline = within(drawer).getByRole("list", { name: "What happened" });
    expect(within(timeline).getByText(/Held in quarantine for/)).toBeInTheDocument();
    expect(within(timeline).getByText("The spam filter held the message in quarantine (score 11.1).")).toBeInTheDocument();
  });

  it("explains a tempfail and a refusal because of content", async () => {
    const trace = new MockAdminServer().tracking.traces.find((candidate) =>
      candidate.deliveries.some((delivery) => delivery.status === "quarantined"),
    )!;
    const changed = {
      ...trace,
      status: "rejected",
      events: [
        { time: trace.time, kind: "filtered", recipient: null, action: "tempfail", score: 0 },
        { time: trace.time, kind: "rejected", recipient: null, stage: "data", reason: "content", reply: "550 5.7.1 message refused" },
      ],
    };
    renderApp({
      signedInAs: ADMIN,
      path: `/tracking?trace=${trace.id}`,
      intercept: (url) =>
        url.endsWith(`/tracking/messages/${trace.id}`)
          ? new Response(JSON.stringify(changed), { headers: { "Content-Type": "application/json" } })
          : null,
    });
    const drawer = await screen.findByRole("dialog", { name: "Message details" });
    const timeline = await within(drawer).findByRole("list", { name: "What happened" });
    expect(within(timeline).getByText(/asked the sending server to try again later/)).toBeInTheDocument();
    expect(within(timeline).getByText(/refusing because of content is on/)).toBeInTheDocument();
  });
});
