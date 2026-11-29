import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockAdminServer } from "../mock/server.ts";
import { problem, renderApp } from "../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

const ADMIN = "admin@rustpost.test";
const DOMAIN_ADMIN = "lucia@example.org";

/** The JSON bodies sent to `path` with `method`, in order. */
function sent(fetchMock: ReturnType<typeof renderApp>["fetchMock"], method: string, path: string): unknown[] {
  return fetchMock.mock.calls
    .filter(([input, init]) => (init?.method ?? "GET") === method && new URL(String(input), "http://x").pathname === path)
    .map(([, init]) => (init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined));
}

function userId(address: string): string {
  return new MockAdminServer().users.find((user) => user.address === address)!.id;
}

/** The "Mail filters" card of a page. */
async function filtersCard(): Promise<HTMLElement> {
  return (await screen.findByRole("heading", { name: "Mail filters", level: 2 })).closest<HTMLElement>("section")!;
}

describe("mail filters: server settings", () => {
  it("shows the defaults and this node's listener, and saves only what changed", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/mail-filters" });
    expect(await screen.findByRole("heading", { name: "Mail filters", level: 1 })).toBeInTheDocument();
    // Next to Antispam in the navigation.
    const nav = within(screen.getByRole("navigation", { name: "Admin sections" }));
    const names = nav.getAllByRole("link").map((link) => link.textContent);
    expect(names.indexOf("Mail filters")).toBe(names.indexOf("Antispam") + 1);
    expect(nav.getByRole("link", { name: "Mail filters" })).toHaveAttribute("aria-current", "page");

    expect(await screen.findByRole("switch", { name: "Run users' filters when mail arrives" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Allow automatic replies (out of office)" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Let users manage their filters from Sieve apps" })).toBeChecked();
    expect(screen.getByText("0.0.0.0:4190")).toHaveAttribute("dir", "ltr");
    expect(screen.getByText(/\[managesieve\] section of rustpost.toml/)).toBeInTheDocument();
    expect(screen.getByLabelText("Largest script")).toHaveValue("64");
    expect(screen.getByLabelText("Scripts per user")).toHaveValue("20");
    expect(screen.getByLabelText("Copies per message")).toHaveValue("4");
    expect(screen.getByLabelText("Copies per user per day")).toHaveValue("100");
    expect(screen.getByRole("combobox", { name: "Filters may forward to" })).toHaveTextContent("Any address");
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();

    // Off explains what happens; a value out of range is caught before sending.
    await user.click(screen.getByRole("switch", { name: "Run users' filters when mail arrives" }));
    expect(screen.getByText(/With filters off, all mail goes to the inbox/)).toBeInTheDocument();
    const daily = screen.getByLabelText("Copies per user per day");
    await user.clear(daily);
    await user.type(daily, "20000");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(screen.getByText("Enter a whole number from 0 to 10000.")).toBeInTheDocument();
    expect(daily).toHaveFocus();
    expect(sent(fetchMock, "PATCH", "/api/admin/sieve/settings")).toEqual([]);

    await user.clear(daily);
    await user.type(daily, "250");
    await user.clear(screen.getByLabelText("Largest script"));
    await user.type(screen.getByLabelText("Largest script"), "128");
    await user.click(screen.getByRole("combobox", { name: "Filters may forward to" }));
    await user.click(await screen.findByRole("option", { name: "Only addresses on this server" }));
    // Enter in a field submits the form.
    await user.type(daily, "{Enter}");
    expect(await screen.findByText("Mail filter settings saved. Every server uses them within a minute.")).toBeInTheDocument();
    expect(sent(fetchMock, "PATCH", "/api/admin/sieve/settings")).toEqual([
      { enabled: false, redirect: "local", maxScriptBytes: 131_072, maxRedirectsPerDay: 250 },
    ]);
    await waitFor(() => expect(screen.getByLabelText("Largest script")).toHaveValue("128"));
  });

  it("puts the server's range errors under the field", async () => {
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/mail-filters",
      intercept: (url, init) =>
        init.method === "PATCH" && url.endsWith("/sieve/settings") ? problem(422, "request.invalid", { errors: [{ field: "maxScripts", code: "value.range" }] }) : null,
    });
    const scripts = await screen.findByLabelText("Scripts per user");
    await user.clear(scripts);
    await user.type(scripts, "50");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter a whole number from 1 to 100.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not exist for domain admins, and the API refuses them", async () => {
    const { server } = renderApp({ signedInAs: DOMAIN_ADMIN, path: "/mail-filters" });
    expect(await screen.findByText("Page not found")).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Admin sections" })).queryByRole("link", { name: "Mail filters" })).not.toBeInTheDocument();
    const answer = await server.handle("/api/admin/sieve/settings", {});
    expect(answer?.status).toBe(403);
  });
});

describe("mail filters: the mock contract", () => {
  async function call(server: MockAdminServer, method: string, path: string, body?: unknown) {
    const answer = (await server.handle(path, {
      method,
      headers: { "X-RustPost-Request": "1", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }))!;
    return { status: answer.status, body: (await answer.json().catch(() => null)) as Record<string, unknown> | null };
  }

  it("validates settings and overrides with field codes, and scopes roles", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    const bad = await call(server, "PATCH", "/api/admin/sieve/settings", { maxScriptBytes: 512, redirect: "nowhere", maxScripts: 2.5, listener: "x" });
    expect(bad.status).toBe(422);
    expect(bad.body?.errors).toEqual([
      { field: "maxScriptBytes", code: "value.range" },
      { field: "redirect", code: "value.invalid" },
      { field: "maxScripts", code: "value.invalid" },
      { field: "listener", code: "value.invalid" },
    ]);
    const domain = await call(server, "PATCH", "/api/admin/domains/acme.example/sieve", { vacation: false, maxRedirectsPerDay: 7 });
    expect(domain.body).toMatchObject({ vacation: false, maxRedirectsPerDay: 7, effective: { vacation: false, maxRedirectsPerDay: 7, redirect: "any" } });
    const reset = await call(server, "PATCH", "/api/admin/domains/acme.example/sieve", { maxRedirectsPerDay: null });
    expect(reset.body).toMatchObject({ maxRedirectsPerDay: null, effective: { maxRedirectsPerDay: 100 } });

    server.signInAs(DOMAIN_ADMIN);
    expect((await call(server, "GET", "/api/admin/domains/example.org/sieve")).body).toMatchObject({ redirect: "local", effective: { redirect: "local" } });
    expect((await call(server, "PATCH", "/api/admin/domains/example.org/sieve", { redirect: null })).status).toBe(403);
    expect((await call(server, "GET", "/api/admin/domains/acme.example/sieve")).status).toBe(403);
    const bruno = userId("bruno@example.org");
    const long = await call(server, "PUT", `/api/admin/users/${bruno}/sieve/suspension`, { reason: "x".repeat(201) });
    expect(long.body?.errors).toEqual([{ field: "reason", code: "value.invalid" }]);
    const paused = await call(server, "PUT", `/api/admin/users/${bruno}/sieve/suspension`, { reason: "Loop" });
    expect(paused.body).toMatchObject({ suspended: true, suspendedBy: DOMAIN_ADMIN, suspendReason: "Loop" });
    expect((await call(server, "DELETE", `/api/admin/users/${bruno}/sieve/suspension`)).body).toMatchObject({ suspended: false, suspendedBy: null });
    expect((await call(server, "GET", `/api/admin/users/${userId("kenji@acme.example")}/sieve`)).status).toBe(403);
  });
});

describe("mail filters: domain page", () => {
  it("lets a server admin override the server defaults, or follow them again", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/example.org" });
    const card = within(await filtersCard());
    const redirect = await card.findByRole("combobox", { name: "Filters may forward to" });
    expect(redirect).toHaveTextContent("Only addresses on this server");
    expect(card.getByRole("combobox", { name: "Filters" })).toHaveTextContent("Server default (On)");
    expect(card.getByRole("checkbox", { name: "Use server default (100)" })).toBeChecked();
    expect(card.getByLabelText("Copies per user per day")).toBeDisabled();

    await user.click(redirect);
    await user.click(await screen.findByRole("option", { name: "Server default (Any address)" }));
    await user.click(card.getByRole("combobox", { name: "Automatic replies" }));
    await user.click(await screen.findByRole("option", { name: "Off" }));
    await user.click(card.getByRole("checkbox", { name: "Use server default (100)" }));
    const daily = card.getByLabelText("Copies per user per day");
    await user.clear(daily);
    await user.type(daily, "30");
    await user.click(card.getByRole("button", { name: "Save mail filter settings" }));
    expect(await screen.findByText("Mail filter settings of example.org saved.")).toBeInTheDocument();
    expect(sent(fetchMock, "PATCH", "/api/admin/domains/example.org/sieve")).toEqual([{ vacation: false, redirect: null, maxRedirectsPerDay: 30 }]);
  });

  it("shows a domain admin what applies, read-only", async () => {
    renderApp({ signedInAs: DOMAIN_ADMIN, path: "/domains/example.org" });
    const card = within(await filtersCard());
    expect(await card.findByText("Only addresses on this server")).toBeInTheDocument();
    expect(card.getByText("(set for this domain)")).toBeInTheDocument();
    expect(card.getAllByText("(server default)")).toHaveLength(3);
    expect(card.getByText("Only a server administrator can change these.")).toBeInTheDocument();
    expect(card.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("mail filters: user page", () => {
  it("shows rules made in the webmail and out of office", async () => {
    renderApp({ signedInAs: ADMIN, path: `/users/${userId("kenji@acme.example")}` });
    const card = within(await filtersCard());
    expect(await card.findByText("rustpost-rules")).toHaveAttribute("dir", "ltr");
    expect(card.getByText("Created with the webmail rules")).toBeInTheDocument();
    expect(card.getByText(/^On from .* until /)).toBeInTheDocument();
    expect(card.getByText("Out of office until 5 December")).toBeInTheDocument();
    expect(card.getByRole("button", { name: "Pause filters" })).toBeEnabled();
  });

  it("shows a hand-written script's errors and the script itself, read-only and left to right", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: `/users/${userId("bruno@example.org")}` });
    const card = within(await filtersCard());
    expect(await card.findByText("Written by hand")).toBeInTheDocument();
    expect(card.getByText(/^The script failed on 3 messages, last /)).toBeInTheDocument();
    expect(card.getByText('line 6, column 5: folder "Lists/" does not exist')).toHaveAttribute("dir", "ltr");
    expect(card.getByText("1 stored, not active")).toBeInTheDocument();

    await user.click(card.getByRole("button", { name: "View script" }));
    const dialog = await screen.findByRole("dialog", { name: "Script roundcube" });
    const content = within(dialog).getByLabelText("Content of roundcube");
    expect(content).toHaveAttribute("dir", "ltr");
    expect(content.textContent).toContain('fileinto "Lists/${list}";');
    expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Copy script" }));
    expect(await within(dialog).findByRole("button", { name: "Copied" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("pauses with a reason and resumes", async () => {
    const id = userId("ana@example.org");
    const { user, fetchMock, server } = renderApp({ signedInAs: ADMIN, path: `/users/${id}` });
    const card = within(await filtersCard());
    await user.click(await card.findByRole("button", { name: "Pause filters" }));
    const dialog = await screen.findByRole("dialog", { name: "Pause the filters of ana@example.org?" });
    const reason = within(dialog).getByLabelText("Reason, shown to the user");
    expect(reason).toHaveFocus();
    await user.type(reason, "x".repeat(201));
    await user.keyboard("{Enter}");
    expect(within(dialog).getByText("Use at most 200 characters, on one line.")).toBeInTheDocument();
    expect(sent(fetchMock, "PUT", `/api/admin/users/${id}/sieve/suspension`)).toEqual([]);
    await user.clear(reason);
    await user.type(reason, "Forwarding loop{Enter}");
    expect(await screen.findByText("Filters of ana@example.org paused. Mail goes to the inbox until you resume them.")).toBeInTheDocument();
    expect(sent(fetchMock, "PUT", `/api/admin/users/${id}/sieve/suspension`)).toEqual([{ reason: "Forwarding loop" }]);
    expect(await card.findByText("Forwarding loop")).toBeInTheDocument();
    expect(await filtersCard()).toHaveTextContent(/Paused by admin@rustpost.test on /);
    expect(server.sieve.stateOf("ana@example.org").suspended).toBe(true);

    await user.click(card.getByRole("button", { name: "Resume filters" }));
    expect(await screen.findByText("Filters of ana@example.org run again.")).toBeInTheDocument();
    expect(card.getByRole("button", { name: "Pause filters" })).toBeInTheDocument();
    expect(server.sieve.stateOf("ana@example.org").suspended).toBe(false);
  });

  it("says when a user has no filters, and shows a pause made by someone else", async () => {
    const first = renderApp({ signedInAs: DOMAIN_ADMIN, path: `/users/${userId("chloe@example.org")}` });
    let card = within(await filtersCard());
    expect(await card.findByText("Forwarding loop with an outside address; paused while we look into it.")).toBeInTheDocument();
    expect(card.getByRole("button", { name: "Resume filters" })).toBeInTheDocument();
    first.unmount();
    renderApp({ signedInAs: ADMIN, path: `/users/${userId("jonas@rustpost.test")}` });
    card = within(await filtersCard());
    expect(await card.findByText("None. Mail goes to the inbox (or Junk).")).toBeInTheDocument();
    expect(card.getByRole("button", { name: "View script" })).toBeDisabled();
    expect(card.getByText("Off")).toBeInTheDocument();
  });
});

describe("mail filters: tracking", () => {
  const server = new MockAdminServer();
  const discarded = server.tracking.traces.find((trace) => trace.status === "discarded")!;
  const forwarded = server.tracking.traces.find((trace) => trace.events.some((event) => event.kind === "redirected"))!;
  const failed = server.tracking.traces.find((trace) => trace.events.some((event) => event.kind === "sieve" && event.result === "error"))!;
  const filed = server.tracking.traces.find((trace) => trace.events.some((event) => event.kind === "sieve" && event.result === "filed"))!;

  async function timeline(id: string) {
    renderApp({ signedInAs: ADMIN, path: `/tracking?trace=${id}` });
    const dialog = await screen.findByRole("dialog", { name: "Message details" });
    return { dialog, steps: await within(dialog).findByRole("list", { name: "What happened" }) };
  }

  it("tells what a filter did, a forward and an out-of-office reply", async () => {
    const { steps } = await timeline(forwarded.id);
    expect(steps).toHaveTextContent("The mail filter rustpost-rules of kenji@acme.example kept the message.");
    expect(steps).toHaveTextContent("The mail filter of kenji@acme.example forwarded a copy to accounting@acme.example.");
    expect(steps).toHaveTextContent("The copy has its own outbound trace.");
    expect(steps).toHaveTextContent("Sent the out-of-office reply of kenji@acme.example to purchasing@partner.example.");
    expect(steps).toHaveTextContent("Steps the filter took: 9");
    expect(within(steps).getByText("accounting@acme.example")).toHaveAttribute("dir", "ltr");
  });

  it("shows a message the filter discarded with its own outcome, and why no reply went out", async () => {
    const { dialog, steps } = await timeline(discarded.id);
    expect(within(dialog).getAllByText("Discarded by filter").length).toBeGreaterThan(0);
    expect(dialog).toHaveTextContent("The recipients' own mail filters discarded or refused the message, so nothing was stored.");
    expect(steps).toHaveTextContent("The mail filter roundcube of bruno@example.org discarded the message.");
    expect(steps).toHaveTextContent("Didn't send the automatic reply of the mail filter of bruno@example.org.");
    expect(steps).toHaveTextContent("The message wasn't stored (it was discarded or refused).");
    expect(steps.querySelector('[data-kind="delivered"]')).toBeNull();
  });

  it("shows a filter error with its line", async () => {
    const { steps } = await timeline(failed.id);
    expect(steps).toHaveTextContent("The mail filter roundcube of bruno@example.org failed, so the message was kept.");
    expect(steps).toHaveTextContent("A folder the filter names doesn't exist, so the message went to the default folder.");
    expect(within(steps).getByText('line 6, column 5: folder "Lists/" does not exist')).toHaveAttribute("dir", "ltr");
  });

  it("shows the folder a rule filed into", async () => {
    const { steps } = await timeline(filed.id);
    expect(steps).toHaveTextContent("The mail filter rustpost-rules of ana@example.org filed the message in Newsletters.");
    expect(steps).toHaveTextContent("Delivered to the folder Newsletters of ana@example.org.");
  });

  it("offers the discarded outcome as a search filter", async () => {
    const { user, requests } = renderApp({ signedInAs: ADMIN, path: "/tracking" });
    await user.click(await screen.findByRole("combobox", { name: "Outcome" }));
    await user.click(await screen.findByRole("option", { name: "Discarded by filter" }));
    await waitFor(() => expect(requests().some((request) => request.includes("status=discarded"))).toBe(true));
  });
});
