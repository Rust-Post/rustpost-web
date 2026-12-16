import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PSEUDO_RTL_LOCALE } from "../i18n/i18n.tsx";
import { bodyRows, problem, renderApp } from "../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

const ADMIN = "admin@rustpost.test";
const DOMAIN_ADMIN = "lucia@example.org";
const API = "/api/admin/antispam";

/** The JSON bodies sent to `path` with `method`, in order. */
function sent(fetchMock: ReturnType<typeof renderApp>["fetchMock"], method: string, path: string): unknown[] {
  return fetchMock.mock.calls
    .filter(([input, init]) => (init?.method ?? "GET") === method && new URL(String(input), "http://x").pathname === path)
    .map(([, init]) => JSON.parse(String(init?.body)) as unknown);
}

/** The list item of the blocklist with this name. */
async function blocklist(name: string): Promise<HTMLElement> {
  const list = await screen.findByRole("list", { name: "Blocklists" });
  return within(list).getByRole("heading", { name }).closest<HTMLElement>("li")!;
}

describe("antispam: general settings", () => {
  it("explains the thresholds and signals and saves what changed", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam" });
    const junk = await screen.findByLabelText("Deliver to Junk at a score of");
    expect(junk).toHaveValue("5");
    expect(screen.getByLabelText("Refuse at a score of")).toHaveValue("12");
    expect(screen.getByRole("switch", { name: "Verify and filter the mail this server receives" })).toBeChecked();
    // Plain words for what happens at each threshold.
    expect(screen.getByText(/delivered to the recipient's Junk folder instead of the inbox/)).toBeInTheDocument();
    expect(screen.getByText(/nothing is delivered and the sending server is told so/)).toBeInTheDocument();
    // Until something is saved, the values are the configuration file's.
    expect(screen.getByText(/These values come from the server's configuration file/)).toBeInTheDocument();

    const rows = bodyRows("Signals");
    expect(rows).toHaveLength(11);
    const noDkim = rows.find((row) => row.textContent?.includes("NO_DKIM"))!;
    expect(noDkim).toHaveTextContent("The message has no DKIM signature that verifies.");
    expect(within(noDkim).getByRole("textbox", { name: "Weight of NO_DKIM" })).toHaveValue("1");

    const save = screen.getByRole("button", { name: "Save changes" });
    expect(save).toBeDisabled();
    await user.clear(junk);
    await user.type(junk, "6,5");
    await user.clear(within(noDkim).getByRole("textbox"));
    await user.type(within(noDkim).getByRole("textbox"), "0");
    await user.click(save);
    expect(await screen.findByText("Antispam settings saved. They apply from now on.")).toBeInTheDocument();
    expect(sent(fetchMock, "PATCH", `${API}/settings`)).toEqual([{ junkThreshold: 6.5, weights: { NO_DKIM: 0 } }]);
    await waitFor(() => expect(screen.queryByText(/These values come from the server's configuration file/)).not.toBeInTheDocument());
    expect(screen.getByLabelText("Deliver to Junk at a score of")).toHaveValue("6.5");
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  });

  it("resets a signal to its default and warns when the filter is off", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam" });
    const weight = await screen.findByRole("textbox", { name: "Weight of HELO_IP" });
    const reset = screen.getByRole("button", { name: "Reset HELO_IP to its default, 2" });
    expect(reset).toBeDisabled();
    await user.clear(weight);
    await user.type(weight, "4.5");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Antispam settings saved. They apply from now on.");

    await user.click(await screen.findByRole("button", { name: "Reset HELO_IP to its default, 2" }));
    expect(screen.getByRole("textbox", { name: "Weight of HELO_IP" })).toHaveValue("2");
    await user.click(screen.getByRole("switch", { name: "Verify and filter the mail this server receives" }));
    expect(screen.getByText(/With the filter off, all mail for your users is delivered to their inbox/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    // null asks the server for the built-in default.
    await waitFor(() => expect(sent(fetchMock, "PATCH", `${API}/settings`)).toHaveLength(2));
    expect(sent(fetchMock, "PATCH", `${API}/settings`)[1]).toEqual({ enabled: false, weights: { HELO_IP: null } });

    // "Reset all" puts every weight back, and "Discard" undoes that.
    const all = await screen.findByRole("button", { name: "Reset all to default" });
    expect(all).toBeDisabled();
    const dmarc = screen.getByRole("textbox", { name: "Weight of DMARC_FAIL" });
    await user.clear(dmarc);
    await user.type(dmarc, "9");
    await user.click(screen.getByRole("button", { name: "Reset all to default" }));
    expect(screen.getByRole("textbox", { name: "Weight of DMARC_FAIL" })).toHaveValue("3");
    await user.clear(screen.getByRole("textbox", { name: "Weight of DMARC_FAIL" }));
    await user.type(screen.getByRole("textbox", { name: "Weight of DMARC_FAIL" }), "9");
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(screen.getByRole("textbox", { name: "Weight of DMARC_FAIL" })).toHaveValue("3");
  });

  it("shows the server's validation errors at the fields", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/antispam" });
    const junk = await screen.findByLabelText("Deliver to Junk at a score of");
    const reject = screen.getByLabelText("Refuse at a score of");
    const weight = screen.getByRole("textbox", { name: "Weight of SPF_FAIL" });

    // Not a number: caught before anything is sent.
    await user.clear(junk);
    await user.type(junk, "five");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(junk).toBeInvalid();
    expect(screen.getByText("Enter a number, such as 5 or 2.5.")).toBeInTheDocument();

    // Junk above Refuse, and a weight out of range: the server says so.
    await user.clear(junk);
    await user.type(junk, "20");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("The score for refusing can't be lower than the score for Junk.")).toBeInTheDocument();
    expect(reject).toBeInvalid();
    expect(junk).toBeValid();

    await user.clear(junk);
    await user.type(junk, "5");
    await user.clear(weight);
    await user.type(weight, "500");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter a number from 0 to 100.")).toBeInTheDocument();
    expect(weight).toBeInvalid();
    expect(reject).toBeValid();

    await user.clear(reject);
    await user.type(reject, "0");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter a number above 0, up to 1000.")).toBeInTheDocument();
    expect(screen.queryByText("Antispam settings saved. They apply from now on.")).not.toBeInTheDocument();
  });

  it("shows a failure that belongs to no field above the buttons", async () => {
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/antispam",
      intercept: (url, init) => (init.method === "PATCH" && url.endsWith("/antispam/settings") ? problem(500, "server.error") : null),
    });
    await user.click(await screen.findByRole("switch", { name: "Verify and filter the mail this server receives" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The server had a problem. Try again later.");
  });
});

describe("antispam: blocklists", () => {
  it("lists blocklists with their state and health in words", async () => {
    renderApp({ signedInAs: ADMIN, path: "/antispam/blocklists" });
    const zen = await blocklist("Spamhaus ZEN");
    expect(within(zen).getByText("Enabled")).toBeInTheDocument();
    expect(within(zen).getByText("Refuses this server")).toBeInTheDocument();
    expect(within(zen).getByText("zen.spamhaus.org")).toBeInTheDocument();
    expect(zen).toHaveTextContent("Refuses mail from listed servers.");
    expect(zen).toHaveTextContent("while filtering mail");
    // The refusal is explained, with what to do about it.
    const note = within(zen).getByRole("note");
    expect(note).toHaveTextContent("it came through a public DNS resolver");
    expect(note).toHaveTextContent("It is not a listing");
    expect(note).toHaveTextContent("Data Query Service key");
    expect(note).toHaveTextContent("run your own recursive resolver");
    expect(within(zen).getByRole("switch", { name: "Enable Spamhaus ZEN" })).toBeChecked();

    const office = await blocklist("Office blocklist");
    expect(within(office).getByText("Works")).toBeInTheDocument();
    expect(office).toHaveTextContent("Adds 2.5 to the score of mail from listed servers.");
    expect(within(office).queryByRole("note")).not.toBeInTheDocument();
  });

  it("tests a blocklist, explains a refused resolver, and fixes it with a DQS key", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/blocklists" });
    let zen = await blocklist("Spamhaus ZEN");
    await user.click(within(zen).getByRole("button", { name: "Test Spamhaus ZEN" }));
    const result = await within(zen).findByRole("status", { name: "Test result of Spamhaus ZEN" });
    expect(result).toHaveTextContent("Test result: Refuses this server");
    expect(result).toHaveTextContent("it came through a public DNS resolver");
    expect(result).toHaveTextContent("get a Data Query Service key from Spamhaus");
    const probes = within(result).getAllByRole("listitem");
    expect(probes).toHaveLength(3);
    expect(probes[0]).toHaveTextContent("127.0.0.2");
    expect(probes[0]).toHaveTextContent("Query refused");
    expect(probes[0]).toHaveTextContent("Answer: 127.255.255.254");
    expect(probes[2]).toHaveTextContent("::FFFF:7F00:2");
    expect(within(zen).getByText("Refuses this server")).toBeInTheDocument();

    // Enter a key: the zone that is asked changes, so the old result goes.
    await user.click(within(zen).getByRole("button", { name: "Edit Spamhaus ZEN" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit Spamhaus ZEN" });
    expect(within(dialog).getByLabelText("DNS zone")).toHaveValue("zen.spamhaus.org");
    expect(within(dialog).getByText(/work through any DNS resolver, also a public one/)).toBeInTheDocument();
    expect(within(dialog).getByRole("textbox", { name: "Rule 3: first address" })).toHaveValue("127.0.0.4");
    expect(within(dialog).getByRole("textbox", { name: "Rule 3: last address" })).toHaveValue("127.0.0.7");
    expect(within(dialog).getByRole("textbox", { name: "Rule 3: meaning" })).toHaveValue("XBL");
    await user.type(within(dialog).getByLabelText("Data Query Service key"), "bad key");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(await within(dialog).findByText("A key is 10 to 63 letters and digits, without dots or spaces.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Data Query Service key")).toBeInvalid();
    await user.clear(within(dialog).getByLabelText("Data Query Service key"));
    await user.type(within(dialog).getByLabelText("Data Query Service key"), "abcdefghij0123456789");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Spamhaus ZEN saved.")).toBeInTheDocument();
    const patches = sent(fetchMock, "PATCH", new URL(String(fetchMock.mock.calls.findLast(([, init]) => init?.method === "PATCH")![0]), "http://x").pathname);
    expect(patches.at(-1)).toMatchObject({ dqsKey: "abcdefghij0123456789", zone: "zen.spamhaus.org", action: "reject" });

    zen = await blocklist("Spamhaus ZEN");
    expect(within(zen).getByText("Not tested")).toBeInTheDocument();
    expect(zen).toHaveTextContent("Uses a Data Query Service key.");
    expect(within(zen).queryByRole("status")).not.toBeInTheDocument();
    await user.click(within(zen).getByRole("button", { name: "Test Spamhaus ZEN" }));
    const passed = await within(zen).findByRole("status", { name: "Test result of Spamhaus ZEN" });
    expect(passed).toHaveTextContent("Test result: Works");
    expect(passed).toHaveTextContent("The blocklist answered its test entries as expected.");
    expect(within(passed).getAllByRole("listitem")[1]).toHaveTextContent("No blocklist may list this entry.");
    expect(within(zen).getByText("Works")).toBeInTheDocument();
  });

  it("adds a preset with one click, switched off, then enables it", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/blocklists" });
    await blocklist("Office blocklist");
    await user.click(screen.getByRole("button", { name: "Add blocklist" }));
    const menu = await screen.findByRole("menu");
    // Presets that are not added yet, as plain names, and a custom entry.
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Spamhaus DBL",
      "SpamCop",
      "Barracuda Reputation Block List",
      "Custom blocklist…",
    ]);
    await user.click(within(menu).getByRole("menuitem", { name: "SpamCop" }));
    expect(await screen.findByText("SpamCop added. It is off: test it, then enable it.")).toBeInTheDocument();
    expect(sent(fetchMock, "POST", `${API}/blocklists`)).toEqual([{ preset: "spamcop" }]);

    const spamcop = await blocklist("SpamCop");
    expect(within(spamcop).getByText("Disabled")).toBeInTheDocument();
    expect(within(spamcop).getByText("Not tested")).toBeInTheDocument();
    expect(within(spamcop).getByRole("note")).toHaveTextContent("Test it before you enable it.");
    const toggle = within(spamcop).getByRole("switch", { name: "Enable SpamCop" });
    expect(toggle).not.toBeChecked();
    // The whole row works from the keyboard.
    toggle.focus();
    await user.keyboard(" ");
    expect(await screen.findByText("SpamCop is on. It is used from now on.")).toBeInTheDocument();
    expect(within(await blocklist("SpamCop")).getByText("Enabled")).toBeInTheDocument();

    // Barracuda does not answer servers it doesn't know: explained too.
    await user.click(screen.getByRole("button", { name: "Add blocklist" }));
    await user.click(await screen.findByRole("menuitem", { name: "Barracuda Reputation Block List" }));
    const barracuda = await blocklist("Barracuda Reputation Block List");
    await user.click(within(barracuda).getByRole("button", { name: "Test Barracuda Reputation Block List" }));
    const result = await within(barracuda).findByRole("status", { name: /Test result/ });
    expect(result).toHaveTextContent("Test result: No answer");
    expect(result).toHaveTextContent("mail is never refused because of that");
  });

  it("adds a custom blocklist, with the server's errors at the fields", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/blocklists" });
    await blocklist("Office blocklist");
    await user.click(screen.getByRole("button", { name: "Add blocklist" }));
    await user.click(await screen.findByRole("menuitem", { name: "Custom blocklist…" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a custom blocklist" });
    const submit = within(dialog).getByRole("button", { name: "Add blocklist" });

    await user.click(submit);
    expect(within(dialog).getByText("Give the blocklist a name.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("DNS zone")).toBeInvalid();

    await user.type(within(dialog).getByLabelText("Name"), "Wild list");
    await user.type(within(dialog).getByLabelText("DNS zone"), "not a zone");
    await user.click(within(dialog).getByRole("radio", { name: "Add to the score" }));
    await user.clear(within(dialog).getByLabelText("Weight"));
    await user.type(within(dialog).getByLabelText("Weight"), "250");
    await user.click(within(dialog).getByRole("button", { name: "Add a return code" }));
    await user.type(within(dialog).getByRole("textbox", { name: "Rule 1: first address" }), "127.0.0.9");
    await user.type(within(dialog).getByRole("textbox", { name: "Rule 1: last address" }), "127.0.0.4");
    await user.click(within(dialog).getByRole("button", { name: "Add a return code" }));
    await user.type(within(dialog).getByRole("textbox", { name: "Rule 2: first address" }), "10.0.0.1");
    await user.click(submit);
    expect(await within(dialog).findByText("Enter the blocklist's DNS zone, such as bl.example.org.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("DNS zone")).toBeInvalid();
    expect(within(dialog).getByLabelText("Weight")).toBeInvalid();
    expect(within(dialog).getByText("Enter a number from 0 to 100.")).toBeInTheDocument();
    expect(within(dialog).getByText("The end of the range can't be below its start.")).toBeInTheDocument();
    expect(within(dialog).getByRole("textbox", { name: "Rule 1: last address" })).toBeInvalid();
    expect(within(dialog).getByText("Enter an address between 127.0.0.1 and 127.255.254.255.")).toBeInTheDocument();
    expect(within(dialog).getByRole("textbox", { name: "Rule 2: first address" })).toBeInvalid();
    expect(within(dialog).getByLabelText("Name")).toBeValid();

    // A zone another blocklist has.
    await user.clear(within(dialog).getByLabelText("DNS zone"));
    await user.type(within(dialog).getByLabelText("DNS zone"), "BL.rustpost.test.");
    await user.clear(within(dialog).getByLabelText("Weight"));
    await user.type(within(dialog).getByLabelText("Weight"), "3");
    await user.click(within(dialog).getByRole("button", { name: "Remove rule 2" }));
    await user.clear(within(dialog).getByRole("textbox", { name: "Rule 1: last address" }));
    await user.type(within(dialog).getByRole("textbox", { name: "Rule 1: meaning" }), "bad hosts");
    await user.click(submit);
    expect(await within(dialog).findByText("There is already a blocklist with this zone.")).toBeInTheDocument();

    await user.clear(within(dialog).getByLabelText("DNS zone"));
    await user.type(within(dialog).getByLabelText("DNS zone"), "wild.example.net");
    await user.click(submit);
    expect(await screen.findByText("Wild list added. It is off: test it, then enable it.")).toBeInTheDocument();
    expect(sent(fetchMock, "POST", `${API}/blocklists`).at(-1)).toEqual({
      name: "Wild list",
      zone: "wild.example.net",
      kind: "ip",
      action: "score",
      weight: 3,
      ipv6: false,
      codes: [{ first: "127.0.0.9", meaning: "bad hosts" }],
    });

    // Its test finds a zone that lists everything; enabling it asks first.
    const wild = await blocklist("Wild list");
    expect(wild).toHaveTextContent("Adds 3 to the score of mail from listed servers.");
    await user.click(within(wild).getByRole("button", { name: "Test Wild list" }));
    const result = await within(wild).findByRole("status", { name: "Test result of Wild list" });
    expect(result).toHaveTextContent("Test result: Lists everything");
    expect(result).toHaveTextContent("Keep it disabled.");
    await user.click(within(wild).getByRole("switch", { name: "Enable Wild list" }));
    const confirm = await screen.findByRole("dialog", { name: "Enable Wild list anyway?" });
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(within(await blocklist("Wild list")).getByText("Disabled")).toBeInTheDocument();

    await user.click(within(await blocklist("Wild list")).getByRole("button", { name: "Remove Wild list" }));
    const remove = await screen.findByRole("dialog", { name: "Remove Wild list?" });
    await user.click(within(remove).getByRole("button", { name: "Remove blocklist" }));
    expect(await screen.findByText("Wild list removed.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(within(screen.getByRole("list", { name: "Blocklists" })).queryByRole("heading", { name: "Wild list" })).not.toBeInTheDocument();
  });

  it("looks an address up in every enabled blocklist", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/blocklists" });
    await blocklist("Office blocklist");
    const field = screen.getByLabelText("IP address, domain or e-mail address");
    const button = screen.getByRole("button", { name: "Look up" });
    expect(button).toBeDisabled();

    await user.type(field, "not an address");
    await user.click(button);
    expect(await screen.findByText("Enter an IP address, a domain or an e-mail address.")).toBeInTheDocument();
    expect(field).toBeInvalid();

    await user.clear(field);
    await user.type(field, "198.51.100.66{Enter}");
    const results = await screen.findByRole("list", { name: "Lookup results" });
    expect(sent(fetchMock, "POST", `${API}/lookup`).at(-1)).toEqual({ value: "198.51.100.66" });
    expect(screen.getByRole("heading", { name: "Results for 198.51.100.66" })).toBeInTheDocument();
    const [office, zen] = within(results).getAllByRole("listitem");
    expect(office).toHaveTextContent("Office blocklist");
    expect(within(office!).getByText("Listed")).toBeInTheDocument();
    expect(office).toHaveTextContent("This blocklist lists it (it answered 127.0.0.2). It raises the score of mail from it.");
    // A refusal is not a listing, and the tool says what it is.
    expect(zen).toHaveTextContent("Spamhaus ZEN");
    expect(within(zen!).getByText("Query refused")).toBeInTheDocument();
    expect(zen).toHaveTextContent("It is not a listing");
    expect(zen).toHaveTextContent("it came through a public DNS resolver");
    // The address is also inside a blocked network of the sender lists.
    expect(screen.getByText("Your blocked senders include 198.51.100.0/24: its mail goes to Junk.")).toBeInTheDocument();

    await user.clear(field);
    await user.type(field, "192.0.2.1{Enter}");
    await waitFor(() => expect(screen.getByRole("heading", { name: "Results for 192.0.2.1" })).toBeInTheDocument());
    expect(within(within(screen.getByRole("list", { name: "Lookup results" })).getAllByRole("listitem")[0]!).getByText("Not listed")).toBeInTheDocument();

    // No domain blocklist is enabled; an allowed domain still shows.
    await user.clear(field);
    await user.type(field, "news.partner.example{Enter}");
    expect(await screen.findByText(/None of your enabled blocklists checks domains/)).toBeInTheDocument();
    expect(screen.getByText(/Your allowed senders include partner.example: its mail skips the blocklists and the score when SPF or DKIM proves/)).toBeInTheDocument();
  });

  it("shows the meaning of a listing's return code", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/antispam/blocklists" });
    // With a key, the mock's Spamhaus answers, and lists addresses ending in .66 as XBL.
    const zen = await blocklist("Spamhaus ZEN");
    await user.click(within(zen).getByRole("button", { name: "Edit Spamhaus ZEN" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit Spamhaus ZEN" });
    await user.type(within(dialog).getByLabelText("Data Query Service key"), "abcdefghij0123456789");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await screen.findByText("Spamhaus ZEN saved.");
    await user.type(screen.getByLabelText("IP address, domain or e-mail address"), "203.0.113.66{Enter}");
    const results = await screen.findByRole("list", { name: "Lookup results" });
    expect(within(results).getAllByRole("listitem")[1]).toHaveTextContent(
      "This blocklist lists it as XBL (it answered 127.0.0.4). Mail from it is refused.",
    );
  });
});

describe("antispam: allowed and blocked senders", () => {
  it("lists both kinds and explains the SPF and DKIM condition", async () => {
    renderApp({ signedInAs: ADMIN, path: "/antispam/senders" });
    await waitFor(() => expect(bodyRows("Allowed senders")).toHaveLength(2));
    expect(bodyRows("Allowed senders")[0]).toHaveTextContent("partner.example");
    expect(bodyRows("Allowed senders")[0]).toHaveTextContent("Domain");
    expect(bodyRows("Allowed senders")[1]).toHaveTextContent("203.0.113.10");
    expect(bodyRows("Allowed senders")[1]).toHaveTextContent("IP address or network");
    const blocked = bodyRows("Blocked senders");
    expect(blocked).toHaveLength(2);
    expect(blocked[0]).toHaveTextContent("offers@loud-marketing.example");
    expect(blocked[0]).toHaveTextContent("Refused");
    expect(blocked[1]).toHaveTextContent("198.51.100.0/24");
    expect(blocked[1]).toHaveTextContent("Sent to Junk");
    expect(screen.getByText(/only counts when the message proves it really comes from that domain: SPF passes/)).toBeInTheDocument();
    expect(screen.getByText(/forging an allowed sender would be a way around the filter/)).toBeInTheDocument();
    expect(screen.getByText(/allowed IP addresses, blocked IP addresses, allowed addresses and domains, blocked addresses and domains/)).toBeInTheDocument();
  });

  it("allows a domain, showing the server's errors at the field", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/senders" });
    await waitFor(() => expect(bodyRows("Allowed senders")).toHaveLength(2));
    await user.click(screen.getAllByRole("button", { name: "Allow a sender" })[0]!);
    const dialog = await screen.findByRole("dialog", { name: "Allow a sender" });
    // Allowing an address or a domain comes with the condition, right there.
    expect(within(dialog).getByRole("note")).toHaveTextContent("a DKIM signature of the domain in the From line verifies");
    expect(within(dialog).queryByText("What happens to its mail")).not.toBeInTheDocument();
    const submit = within(dialog).getByRole("button", { name: "Allow sender" });

    await user.click(submit);
    expect(within(dialog).getByText("Enter the sender.")).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText("Sender"), "not-an-address");
    await user.click(submit);
    expect(await within(dialog).findByText("Enter a valid address, such as name@example.org.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Sender")).toBeInvalid();

    await user.click(within(dialog).getByRole("radio", { name: "Domain" }));
    const domain = within(dialog).getByLabelText("Sender");
    await user.clear(domain);
    await user.type(domain, "Partner.Example");
    await user.click(submit);
    expect(await within(dialog).findByText("This sender is already on the allowed or the blocked list.")).toBeInTheDocument();

    await user.clear(domain);
    await user.type(domain, "Supplier.Example.");
    await user.type(within(dialog).getByLabelText("Note (optional)"), "Invoices");
    await user.click(submit);
    expect(await screen.findByText("supplier.example is now allowed.")).toBeInTheDocument();
    expect(sent(fetchMock, "POST", `${API}/senders`).at(-1)).toEqual({ list: "allow", kind: "domain", value: "Supplier.Example.", note: "Invoices" });
    await waitFor(() => expect(bodyRows("Allowed senders")).toHaveLength(3));
    expect(bodyRows("Allowed senders")[0]).toHaveTextContent("supplier.example");
    expect(bodyRows("Allowed senders")[0]).toHaveTextContent("Invoices");
  });

  it("blocks a network into Junk and removes an entry", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/antispam/senders" });
    await waitFor(() => expect(bodyRows("Blocked senders")).toHaveLength(2));
    await user.click(screen.getByRole("button", { name: "Block a sender" }));
    const dialog = await screen.findByRole("dialog", { name: "Block a sender" });
    // Blocking needs no proof, so the condition isn't shown here.
    expect(within(dialog).queryByRole("note")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("radio", { name: "IP address or network" }));
    const network = within(dialog).getByLabelText("Sender");
    await user.type(network, "192.0.2.300/24");
    await user.click(within(dialog).getByRole("button", { name: "Block sender" }));
    expect(await within(dialog).findByText("Enter an IP address or a network, such as 192.0.2.7 or 192.0.2.0/24.")).toBeInTheDocument();
    expect(network).toBeInvalid();
    await user.clear(network);
    await user.type(network, "192.0.2.77/24");
    await user.click(within(dialog).getByRole("radio", { name: "Deliver it to the Junk folder" }));
    await user.click(within(dialog).getByRole("button", { name: "Block sender" }));
    expect(await screen.findByText("192.0.2.0/24 is now blocked.")).toBeInTheDocument();
    expect(sent(fetchMock, "POST", `${API}/senders`).at(-1)).toEqual({ list: "block", kind: "ip", value: "192.0.2.77/24", note: "", action: "junk" });
    const row = bodyRows("Blocked senders")[0]!;
    expect(row).toHaveTextContent("192.0.2.0/24");
    expect(row).toHaveTextContent("Sent to Junk");

    await user.click(within(row).getByRole("button", { name: "Remove 192.0.2.0/24" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove 192.0.2.0/24?" });
    expect(confirm).toHaveTextContent("no longer blocked");
    await user.click(within(confirm).getByRole("button", { name: "Remove entry" }));
    expect(await screen.findByText("192.0.2.0/24 removed.")).toBeInTheDocument();
    await waitFor(() => expect(bodyRows("Blocked senders")).toHaveLength(2));
  });
});

describe("antispam: who sees it", () => {
  it("gives a server admin the area in the navigation, with its sections", async () => {
    const { user } = renderApp({ signedInAs: ADMIN });
    const nav = await screen.findByRole("navigation", { name: "Admin sections" });
    await user.click(within(nav).getByRole("link", { name: "Antispam" }));
    expect(await screen.findByRole("heading", { name: "Antispam", level: 1 })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Antispam" })).toHaveAttribute("aria-current", "page");
    const tabs = screen.getByRole("tablist", { name: "Antispam sections" });
    expect(within(tabs).getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "General",
      "Blocklists (RBL)",
      "Allowed and blocked senders",
      "Content filter",
      "Rules",
      "Phishing and links",
      "Classifiers",
      "Training",
      "Reputation and campaigns",
      "Rspamd",
      "Local models",
      "Statistics",
      "Test a message",
      "Export and import",
    ]);
    expect(within(tabs).getByRole("tab", { name: "General" })).toHaveAttribute("aria-selected", "true");

    await user.click(within(tabs).getByRole("tab", { name: "Blocklists (RBL)" }));
    expect(await screen.findByRole("list", { name: "Blocklists" })).toBeInTheDocument();
    expect(window.location.pathname.endsWith("/antispam/blocklists")).toBe(true);
    await user.click(screen.getByRole("tab", { name: "Allowed and blocked senders" }));
    expect(await screen.findByRole("table", { name: "Allowed senders" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Antispam" })).toHaveAttribute("aria-current", "page");
  });

  it("hides the area from a domain admin, in the navigation and by address", async () => {
    const { requests, server } = renderApp({ signedInAs: DOMAIN_ADMIN, path: "/antispam/blocklists" });
    expect(await screen.findByText("Page not found")).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    expect(within(nav).getByRole("link", { name: "Users" })).toBeInTheDocument();
    expect(within(nav).queryByRole("link", { name: "Antispam" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    // The console doesn't even ask; if it did, the server would refuse.
    expect(requests().some((request) => request.includes("/antispam"))).toBe(false);
    const headers = { "X-RustPost-Request": "1", "Content-Type": "application/json" };
    for (const [method, path, body] of [
      ["GET", "/settings", undefined],
      ["PATCH", "/settings", { enabled: false }],
      ["GET", "/blocklists", undefined],
      ["POST", "/blocklists", { preset: "spamcop" }],
      ["POST", "/lookup", { value: "192.0.2.1" }],
      ["GET", "/senders", undefined],
    ] as const) {
      const answer = await server.handle(`${API}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
      expect(answer!.status, `${method} ${path}`).toBe(403);
      expect((await answer!.json()).code).toBe("admin.forbidden");
    }
  });

  it("answers like the server: 404 for unknown ids, 422 with field codes", async () => {
    const { server } = renderApp({ signedInAs: ADMIN, path: "/antispam" });
    await screen.findByLabelText("Deliver to Junk at a score of");
    const call = async (method: string, path: string, body?: unknown) => {
      const answer = await server.handle(`${API}${path}`, {
        method,
        headers: { "X-RustPost-Request": "1", "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: answer!.status, body: answer!.status === 204 ? null : await answer!.json() };
    };
    expect((await call("GET", "/blocklists/nope")).status).toBe(404);
    expect((await call("POST", "/blocklists/nope/test", {})).status).toBe(404);
    expect((await call("DELETE", "/senders/nope")).status).toBe(404);
    expect((await call("PATCH", "/settings", { junkThreshold: 9, rejectThreshold: 8 })).body.errors).toEqual([{ field: "rejectThreshold", code: "threshold.order" }]);
    expect((await call("PATCH", "/settings", { weights: { BAYES: 1 } })).body.errors).toEqual([{ field: "weights.BAYES", code: "signal.unknown" }]);
    expect((await call("POST", "/blocklists", { preset: "spamcop", dqsKey: "abcdefghij0123456789" })).body.errors).toEqual([{ field: "dqsKey", code: "dqs.unsupported" }]);
    expect((await call("POST", "/blocklists", { preset: "spamhaus-zen" })).body.errors).toEqual([{ field: "zone", code: "zone.taken" }]);
    expect((await call("POST", "/senders", { list: "allow", kind: "domain", value: "x.example", action: "junk" })).body.errors).toEqual([{ field: "action", code: "value.invalid" }]);
    const presets = await call("GET", "/blocklist-presets");
    expect(presets.body.items.map((preset: { id: string }) => preset.id)).toEqual(["spamhaus-zen", "spamhaus-dbl", "spamcop", "barracuda"]);
    // The settings stay the file's until a change is accepted.
    expect((await call("GET", "/settings")).body.source).toBe("file");
    const dbl = await call("POST", "/blocklists", { preset: "spamhaus-dbl", enabled: true });
    expect(dbl.status).toBe(201);
    expect(dbl.body).toMatchObject({ kind: "domain", ipv6: false, enabled: true, queryZone: "dbl.spamhaus.org" });
    expect((await call("GET", "/settings")).body.source).toBe("database");
    const test = await call("POST", `/blocklists/${dbl.body.id}/test`, {});
    expect(test.body).toMatchObject({ status: "refused", answer: "127.255.255.254" });
    expect(test.body.probes.map((probe: { subject: string }) => probe.subject)).toEqual(["dbltest.com", "invalid"]);
  });
});

describe("antispam: languages", () => {
  it("is translated to Spanish", async () => {
    renderApp({ signedInAs: ADMIN, locale: "es", path: "/antispam/blocklists" });
    expect(await screen.findByRole("heading", { name: "Antispam", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Listas de bloqueo (RBL)" })).toHaveAttribute("aria-selected", "true");
    const list = await screen.findByRole("list", { name: "Listas de bloqueo" });
    const zen = within(list).getByRole("heading", { name: "Spamhaus ZEN" }).closest("li")!;
    expect(within(zen).getByText("Rechaza a este servidor")).toBeInTheDocument();
    expect(within(zen).getByRole("note")).toHaveTextContent("resolvedor DNS público");
    expect(within(zen).getByRole("button", { name: "Probar Spamhaus ZEN" })).toBeInTheDocument();
  });

  it("is laid out right to left in a right-to-left locale", async () => {
    renderApp({ signedInAs: ADMIN, locale: PSEUDO_RTL_LOCALE, path: "/antispam/senders" });
    await waitFor(() => expect(document.documentElement.dir).toBe("rtl"));
    expect(await screen.findByRole("heading", { name: "Antispam", level: 1 })).toBeInTheDocument();
    await waitFor(() => expect(bodyRows("Allowed senders")).toHaveLength(2));
    // Addresses and domains stay left to right inside the mirrored page.
    expect(screen.getByText("partner.example")).toHaveAttribute("dir", "ltr");
  });
});
