import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineDocument } from "../../api/engine.ts";
import { problem, renderApp } from "../../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

const ADMIN = "admin@rustpost.test";
const API = "/api/admin/antispam/engine";

type Fetch = ReturnType<typeof renderApp>["fetchMock"];

/** The JSON bodies sent to `path` with `method`, in order. */
function sent(fetchMock: Fetch, method: string, path: string): Record<string, unknown>[] {
  return fetchMock.mock.calls
    .filter(([input, init]) => (init?.method ?? "GET") === method && new URL(String(input), "http://x").pathname === path)
    .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
}

const saveBar = () => screen.findByRole("region", { name: "Unsaved content filter settings" });

describe("content filter: general settings", () => {
  it("saves the whole document with its version, keeping sections the console does not edit", async () => {
    const { user, fetchMock, server } = renderApp({ signedInAs: ADMIN, path: "/antispam/content" });
    const engine = await screen.findByRole("combobox", { name: "Engine" });
    expect(screen.getByText(/The content filter runs with its built-in defaults/)).toBeInTheDocument();
    // Refusing because of content is off by default; turning it on warns.
    const refuse = screen.getByRole("switch", { name: "Let the content score refuse mail" });
    expect(refuse).not.toBeChecked();
    await user.click(refuse);
    expect(screen.getByText(/With this on, mail is refused because of what it says/)).toBeInTheDocument();

    await user.click(engine);
    await user.click(await screen.findByRole("option", { name: "Shadow: one decides, the other is only compared" }));
    expect(screen.getByRole("combobox", { name: "In shadow mode, deliver by" })).toBeInTheDocument();
    const quarantine = screen.getByRole("textbox", { name: "Hold in quarantine at a score of" });
    await user.type(quarantine, "9,5");

    const bar = await saveBar();
    expect(within(bar).getByText("3 unsaved changes in the content filter")).toBeInTheDocument();
    await user.click(within(bar).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText(/Content filter settings saved/)).toBeInTheDocument();
    const [body] = sent(fetchMock, "PUT", `${API}/settings`);
    expect(body!.expectedVersion).toBe(0);
    const settings = body!.settings as EngineDocument;
    expect(settings).toMatchObject({ mode: "shadow", contentReject: true, quarantineThreshold: 9.5 });
    expect(settings.classify).toEqual(server.engine.document.classify);
    expect(server.engine.version).toBe(1);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Unsaved content filter settings" })).not.toBeInTheDocument());
  });

  it("keeps the administrator's edits when someone else saved first, and shows the fields both changed", async () => {
    const { user, fetchMock, server } = renderApp({ signedInAs: ADMIN, path: "/antispam/content" });
    const parts = await screen.findByRole("textbox", { name: "MIME parts" });
    await user.clear(parts);
    await user.type(parts, "300");
    await user.click(screen.getByRole("switch", { name: "Observe only" }));
    // Another console saves meanwhile.
    server.engine.saveAsSomeoneElse((document) => ({ ...document, limits: { ...document.limits, maxMimeParts: 50 }, quarantineDays: 7 }));

    await user.click(within(await saveBar()).getByRole("button", { name: "Save changes" }));
    const conflict = await screen.findByText("Someone else saved these settings meanwhile");
    const alert = conflict.closest<HTMLElement>("[role=alert]")!;
    expect(within(await saveBar()).getByRole("button", { name: "Save changes" })).toBeDisabled();
    expect(server.engine.version).toBe(1);

    await user.click(within(alert).getByRole("button", { name: "Reload and keep my changes" }));
    const overlap = await screen.findByText(/You and the other administrator both changed these settings/);
    expect(overlap.closest<HTMLElement>("[role=status]")).toHaveTextContent("limits.maxMimeParts");
    // Their change shows, and so do ours on top.
    expect(screen.getByRole("textbox", { name: "Keep held messages for (days)" })).toHaveValue("7");
    expect(screen.getByRole("textbox", { name: "MIME parts" })).toHaveValue("300");
    expect(screen.getByRole("switch", { name: "Observe only" })).toBeChecked();

    await user.click(within(await saveBar()).getByRole("button", { name: "Save changes" }));
    await screen.findByText(/Content filter settings saved/);
    const bodies = sent(fetchMock, "PUT", `${API}/settings`);
    expect(bodies.map((body) => body.expectedVersion)).toEqual([0, 1]);
    expect(server.engine.document).toMatchObject({ observe: true, quarantineDays: 7, limits: { maxMimeParts: 300 } });
  });

  it("shows the server's field errors at their fields and blocks text that is not a number", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/content" });
    const links = await screen.findByRole("textbox", { name: "Links" });
    await user.clear(links);
    await user.type(links, "abc");
    expect(screen.getByText("Enter a whole number, such as 20.")).toBeInTheDocument();
    const bar = await saveBar();
    expect(within(bar).getByRole("button", { name: "Save changes" })).toBeDisabled();
    expect(within(bar).getByText("Some fields don't hold a number yet. Fix them to save.")).toBeInTheDocument();

    await user.clear(links);
    await user.type(links, "0");
    await user.click(within(bar).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("This value is outside the allowed range.")).toBeInTheDocument();
    expect(links).toBeInvalid();
    expect(within(await saveBar()).getByText(/The server refused some values/)).toBeInTheDocument();
    // Editing the field clears its error.
    await user.clear(links);
    await user.type(links, "100");
    expect(links).toBeValid();
    await user.click(within(await saveBar()).getByRole("button", { name: "Save changes" }));
    await screen.findByText(/Content filter settings saved/);
    expect(sent(fetchMock, "PUT", `${API}/settings`)).toHaveLength(2);
  });

  it("keeps edits across sections and saves them together", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/antispam/content" });
    await user.click(await screen.findByRole("switch", { name: "Run Bayesian classifier" }));
    expect(screen.getByRole("switch", { name: "Run Bayesian classifier" })).not.toBeChecked();
    const multiplier = screen.getByRole("textbox", { name: "Multiplier of Heuristics" });
    await user.clear(multiplier);
    await user.type(multiplier, "1.5");
    const cap = screen.getByRole("textbox", { name: "Most Phishing can add" });
    await user.clear(cap);
    await user.type(cap, "6");

    await user.click(screen.getByRole("tab", { name: "Rspamd" }));
    const url = await screen.findByRole("textbox", { name: "Worker address" });
    await user.clear(url);
    await user.paste("http://localhost:11333");
    await user.click(screen.getByRole("tab", { name: "Content filter" }));
    expect(await screen.findByRole("switch", { name: "Run Bayesian classifier" })).not.toBeChecked();
    expect(within(await saveBar()).getByText("4 unsaved changes in the content filter")).toBeInTheDocument();
    await user.click(within(await saveBar()).getByRole("button", { name: "Save changes" }));
    await screen.findByText(/Content filter settings saved/);
    expect(server.engine.document.analyzers).toMatchObject({ bayes: { enabled: false }, heuristics: { multiplier: 1.5 } });
    expect(server.engine.document.categories).toEqual({ phishing: { maxPositive: 6, maxNegative: 0 } });
    expect(server.engine.document.rspamd.url).toBe("http://localhost:11333");
  });

  it("discards every edit", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/antispam/content" });
    await user.click(await screen.findByRole("switch", { name: "Observe only" }));
    await user.click(within(await saveBar()).getByRole("button", { name: "Discard changes" }));
    expect(screen.getByRole("switch", { name: "Observe only" })).not.toBeChecked();
    expect(screen.queryByRole("region", { name: "Unsaved content filter settings" })).not.toBeInTheDocument();
  });

  it("says so when the server runs without the content filter", async () => {
    renderApp({
      signedInAs: ADMIN,
      path: "/antispam/content",
      intercept: (url) => (url.includes("/engine/settings") ? problem(409, "engine.unavailable") : null),
    });
    expect(await screen.findByText(/This server runs without the content filter, so there is nothing to set here/)).toBeInTheDocument();
  });
});

describe("content filter: rules", () => {
  it("filters, edits, restores one rule and restores every weight after confirming", async () => {
    const { user, fetchMock, server } = renderApp({ signedInAs: ADMIN, path: "/antispam/rules" });
    const table = await screen.findByRole("table", { name: "Rules" });
    await user.type(screen.getByRole("textbox", { name: "Search rules" }), "lookalike");
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(2));
    const row = within(table).getAllByRole("row")[1]!;
    expect(row).toHaveTextContent("URL_LOOKALIKE");
    const weight = within(row).getByRole("textbox", { name: "Weight of URL_LOOKALIKE" });
    expect(weight).toHaveValue("3");
    await user.clear(weight);
    await user.type(weight, "-0,5");
    expect(within(row).getByText("Customized")).toBeInTheDocument();
    await user.click(within(row).getByRole("switch", { name: "Use URL_LOOKALIKE" }));

    // Filters by analyzer.
    await user.clear(screen.getByRole("textbox", { name: "Search rules" }));
    await user.click(screen.getByRole("combobox", { name: "Analyzer" }));
    await user.click(await screen.findByRole("option", { name: "Bayesian classifier" }));
    await waitFor(() =>
      expect(
        within(table)
          .getAllByRole("row")
          .slice(1)
          .map((tr) => within(tr).getAllByRole("cell")[0]!.textContent),
      ).toEqual([expect.stringContaining("BAYES_SPAM"), expect.stringContaining("BAYES_HAM")]),
    );
    const ham = within(table).getByRole("textbox", { name: "Weight of BAYES_HAM" });
    await user.clear(ham);
    await user.type(ham, "-3");
    await user.click(within(table).getByRole("button", { name: "Restore BAYES_HAM to its default, weight -2" }));
    expect(ham).toHaveValue("-2");

    // Restoring every weight needs a clean form.
    const restoreAll = screen.getByRole("button", { name: "Restore default weights" });
    expect(restoreAll).toBeDisabled();
    await user.click(within(await saveBar()).getByRole("button", { name: "Save changes" }));
    await screen.findByText(/Content filter settings saved/);
    expect(server.engine.document.rules).toEqual({ URL_LOOKALIKE: { weight: -0.5, enabled: false } });

    await user.click(screen.getByRole("button", { name: "Restore default weights" }));
    const dialog = await screen.findByRole("dialog", { name: "Restore default weights?" });
    await user.click(within(dialog).getByRole("button", { name: "Restore defaults" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(sent(fetchMock, "POST", `${API}/settings/reset-weights`)).toEqual([{ expectedVersion: 1 }]);
    // The weight is back; the rule stays off.
    expect(server.engine.document.rules).toEqual({ URL_LOOKALIKE: { enabled: false } });
  });
});

describe("content filter: phishing and links", () => {
  it("edits brands, lists and link blocklists, and shows a bad domain at its list", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/antispam/links" });
    const protectedDomains = await screen.findByRole("textbox", { name: "Other protected domains" });
    await user.click(protectedDomains);
    await user.paste("bank.example");
    await user.keyboard("{Enter}");
    await user.paste("not a domain");
    const brands = screen.getByRole("list", { name: "Brands" });
    const count = within(brands).getAllByRole("listitem").length;
    await user.click(screen.getByRole("button", { name: "Add a brand" }));
    const added = within(brands).getAllByRole("listitem")[count]!;
    // Pasting, not typing: each keystroke renders the whole settings form,
    // which takes seconds per field on a CI runner.
    await user.click(within(added).getByRole("textbox", { name: "Brand" }));
    await user.paste("Acme Bank");
    await user.click(within(added).getByRole("textbox", { name: "Its domains" }));
    await user.paste("acmebank.example, acme-bank.example");
    await user.click(screen.getByRole("button", { name: "Add a link blocklist" }));
    const lists = screen.getByRole("list", { name: "Link blocklists" });
    await user.click(within(lists).getByRole("textbox", { name: "DNS zone" }));
    await user.paste("dbl.spamhaus.org");

    await user.click(within(await saveBar()).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter domain names such as example.org.")).toBeInTheDocument();
    expect(protectedDomains).toBeInvalid();
    await user.clear(protectedDomains);
    await user.paste("bank.example");
    await user.click(within(await saveBar()).getByRole("button", { name: "Save changes" }));
    await screen.findByText(/Content filter settings saved/);
    expect(server.engine.document.phishing.protectedDomains).toEqual(["bank.example"]);
    expect(server.engine.document.phishing.brands.at(-1)).toEqual({ name: "Acme Bank", domains: ["acmebank.example", "acme-bank.example"] });
    expect(server.engine.document.urls.dnsbl).toEqual([{ zone: "dbl.spamhaus.org", enabled: true, ips: false }]);
  });

  it("edits downloaded lists and shows an address that is not https at its field", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/antispam/links" });
    const feeds = await screen.findByRole("list", { name: "Downloaded link lists" });
    // CERT Polska comes on by default.
    const cert = within(feeds).getAllByRole("listitem")[0]!;
    expect(within(cert).getByRole("textbox", { name: "Address of the list" })).toHaveValue("https://hole.cert.pl/domains/v2/domains.txt");
    expect(within(cert).getByRole("switch", { name: "Use CERT Polska" })).toBeChecked();

    await user.click(screen.getByRole("button", { name: "Add a downloaded list" }));
    const added = within(feeds).getAllByRole("listitem")[1]!;
    await user.click(within(added).getByRole("textbox", { name: "Name" }));
    await user.paste("Phishing feed");
    const address = within(added).getByRole("textbox", { name: "Address of the list" });
    await user.click(address);
    await user.paste("http://lists.example/phishing.txt");
    const refresh = within(added).getByRole("textbox", { name: "Download every (minutes)" });
    await user.clear(refresh);
    await user.paste("15.5");
    expect(within(added).getByText("Enter a whole number, such as 20.")).toBeInTheDocument();
    // Editing another field, of this list or another, keeps the typed text.
    await user.click(within(cert).getByRole("textbox", { name: "Name" }));
    await user.paste(" ");
    await user.click(within(added).getByRole("textbox", { name: "Name" }));
    await user.paste("!");
    expect(refresh).toHaveValue("15.5");
    expect(within(added).getByText("Enter a whole number, such as 20.")).toBeInTheDocument();
    await user.clear(refresh);
    await user.paste("30");
    await user.click(within(added).getByRole("combobox", { name: "A link on it" }));
    await user.click(await screen.findByRole("option", { name: "Only adds to the score" }));
    await user.click(within(cert).getByRole("switch", { name: "Use CERT Polska" }));

    await user.click(within(await saveBar()).getByRole("button", { name: "Save changes" }));
    expect(await within(added).findByText(/Enter an https address/)).toBeInTheDocument();
    expect(address).toBeInvalid();
    await user.clear(address);
    await user.paste("https://lists.example/phishing.txt");
    await user.click(within(await saveBar()).getByRole("button", { name: "Save changes" }));
    await screen.findByText(/Content filter settings saved/);
    expect(server.engine.document.urls.feeds).toEqual([
      { name: "CERT Polska ", url: "https://hole.cert.pl/domains/v2/domains.txt", enabled: false, action: "junk", refreshMinutes: 60 },
      { name: "Phishing feed!", url: "https://lists.example/phishing.txt", enabled: true, action: "score", refreshMinutes: 30 },
    ]);
  });

  it("keeps a list's typed interval on its own row when another list is added or removed", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/antispam/links" });
    const feeds = await screen.findByRole("list", { name: "Downloaded link lists" });
    const add = screen.getByRole("button", { name: "Add a downloaded list" });
    await user.click(add);
    await user.click(add);
    const rows = () => within(feeds).getAllByRole("listitem");
    const refresh = (row: HTMLElement) => within(row).getByRole("textbox", { name: "Download every (minutes)" });
    await user.clear(refresh(rows()[2]!));
    await user.paste("15.5");
    // Adding a list keeps it.
    await user.click(add);
    expect(refresh(rows()[2]!)).toHaveValue("15.5");
    // Removing a list before it moves it up with its row.
    await user.click(within(rows()[0]!).getByRole("button", { name: "Remove CERT Polska" }));
    expect(rows()).toHaveLength(3);
    expect(refresh(rows()[1]!)).toHaveValue("15.5");
    expect(within(rows()[1]!).getByText("Enter a whole number, such as 20.")).toBeInTheDocument();
    expect(refresh(rows()[0]!)).toHaveValue("60");
    expect(within(await saveBar()).getByText("Some fields don't hold a number yet. Fix them to save.")).toBeInTheDocument();
    // Removing a list after it leaves it where it is.
    await user.click(within(rows()[2]!).getByRole("button", { name: "Remove new list" }));
    expect(refresh(rows()[1]!)).toHaveValue("15.5");
    // Removing its own row drops it.
    await user.click(within(rows()[1]!).getByRole("button", { name: "Remove new list" }));
    expect(within(await saveBar()).queryByText("Some fields don't hold a number yet. Fix them to save.")).not.toBeInTheDocument();
  });
});
