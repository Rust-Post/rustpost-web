import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DnsCheck, DnsRecordCheck } from "../api/types.ts";
import { MockAdminServer } from "../mock/server.ts";
import { problem, renderApp } from "../test/renderApp.tsx";
import { groupRecords } from "./DnsCheck.tsx";
import { DETAILS, explanation } from "./dnsStatus.tsx";
import { TLSA_NEXT, TLSA_SERVED } from "../mock/dns.ts";

afterEach(() => vi.unstubAllGlobals());

const ADMIN = "admin@rustpost.test";
const DOMAIN_ADMIN = "lucia@example.org";

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

function record(purpose: string, status: string, detail: string | null = null, extra: Partial<DnsRecordCheck> = {}): DnsRecordCheck {
  return { type: "TXT", name: `${detail ?? status}.example.org.`, value: "expected", purpose, required: true, status, found: [], detail, ...extra };
}

/** The list item of the record with this name. */
function item(list: HTMLElement, name: string): HTMLElement {
  return within(list).getByText(name).closest<HTMLElement>("ul[aria-label] > li")!;
}

async function checkOf(server: MockAdminServer, domain: string): Promise<DnsCheck> {
  const response = await server.handle(`/api/admin/domains/${domain}/dns/check`);
  return (await response!.json()) as DnsCheck;
}

describe("DNS check", () => {
  it("explains the served key's record while another key is on its way (dane.in_use)", () => {
    expect(explanation({ status: "warning", detail: "dane.in_use", purpose: "dane" })).toBe(DETAILS["dane.in_use"]);
    expect(DETAILS["dane.in_use"]!.message).toContain("still in use: keep it until the new certificate is served everywhere");
  });

  it("shows each record's status, what DNS answered and what to change", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/example.org" });
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    const mail = await screen.findByRole("list", { name: "Required for mail" });

    const summary = screen.getByText("1 of 4 required records are correct").closest('[role="status"]')!;
    expect(summary).toHaveTextContent("Mail works, but the records marked below could protect the domain better.");
    expect(summary).toHaveTextContent("Checked just now");

    // MX, SPF, DKIM, then DMARC, whatever order the server lists them in.
    const names = within(mail)
      .getAllByRole("listitem")
      .filter((entry) => entry.parentElement === mail)
      .map((entry) => entry.querySelector(".MuiChip-label")!.textContent + " " + entry.querySelector("p + div div")!.textContent);
    expect(names).toEqual([
      "MX example.org.",
      "TXT example.org.",
      "TXT rsa-20260901._domainkey.example.org.",
      "TXT ed-20260514._domainkey.example.org.",
      "TXT _dmarc.example.org.",
    ]);

    const mx = item(mail, "5 mx.backup-mail.example.");
    expect(within(mx).getByText("Needs attention")).toBeInTheDocument();
    expect(within(mx).getByText("Mail delivery")).toBeInTheDocument();
    expect(within(mx).getByText("10 mail.rustpost.test.", { selector: "li" })).toBeInTheDocument();
    expect(within(mx).getByRole("note")).toHaveTextContent("another MX record has a lower number");
    await user.click(within(mx).getByRole("button", { name: "Copy value of MX record example.org." }));
    expect(writeText).toHaveBeenLastCalledWith("10 mail.rustpost.test.");

    const rsa = item(mail, "rsa-20260901._domainkey.example.org.");
    expect(within(rsa).getByText("Correct")).toBeInTheDocument();
    expect(within(rsa).queryByRole("note")).not.toBeInTheDocument();
    const ed = item(mail, "ed-20260514._domainkey.example.org.");
    expect(within(ed).getByText("Missing")).toBeInTheDocument();
    expect(within(ed).getByText("Recommended")).toBeInTheDocument();
    expect(within(ed).getByText("Nothing")).toBeInTheDocument();

    const optional = screen.getByRole("list", { name: "Optional: setup for mail apps" });
    const autodiscover = item(optional, "autodiscover.example.org.");
    expect(within(autodiscover).getByText("Wrong value")).toBeInTheDocument();
    expect(within(autodiscover).getByText("autodiscover.old-host.example.")).toBeInTheDocument();
    expect(within(autodiscover).getByRole("note")).toHaveTextContent("The record exists, but its value is different.");
    expect(within(item(optional, "_imaps._tcp.example.org.")).getByRole("note")).toHaveTextContent("DNS has no such record.");
    const timedOut = item(optional, "_autodiscover._tcp.example.org.");
    expect(within(timedOut).getByText("Couldn't check")).toBeInTheDocument();
    expect(within(timedOut).getByText("No answer")).toBeInTheDocument();
    expect(within(timedOut).getByRole("note")).toHaveTextContent("The DNS lookup took too long.");
    expect(within(item(optional, "autoconfig.example.org.")).getByText("Correct")).toBeInTheDocument();
  });

  it("shows the server's own checks apart from the domain's", async () => {
    renderApp({ signedInAs: ADMIN, path: "/domains/example.org" });
    const section = await screen.findByRole("region", { name: "The mail server itself" });
    expect(section).toHaveTextContent("These checks are about this server's own name and addresses, not about example.org.");
    const list = within(section).getByRole("list", { name: "Server checks" });
    expect(within(list).getAllByText("Server address")).toHaveLength(2);
    expect(within(list).getAllByText("Reverse DNS")).toHaveLength(2);
    expect(within(list).getAllByText("Correct")).toHaveLength(4);
    const reverse = item(list, "static-25.hosting-provider.example.");
    expect(within(reverse).getByText("Wrong value")).toBeInTheDocument();
    expect(within(reverse).getByText("Expected")).toBeInTheDocument();
    expect(within(reverse).getByRole("note")).toHaveTextContent("This address resolves back to a different name.");
    // Any address will do for the server's name: no expected value, nothing to copy.
    const address = item(list, "192.0.2.25");
    expect(within(address).queryByText("Expected")).not.toBeInTheDocument();
    expect(within(address).getAllByRole("button")).toHaveLength(1);
    expect(within(address).getByRole("button", { name: "Copy name of A record mail.rustpost.test." })).toBeInTheDocument();
    // The domain's summary does not count the server's records.
    expect(screen.getByText("1 of 4 required records are correct")).toBeInTheDocument();
  });

  it("shows DNSSEC as something to do, not a record to copy, and the server's DANE record", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/rustpost.test" });
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    const signed = await screen.findByRole("list", { name: "Optional: signed DNS (DNSSEC)" });
    const ds = item(signed, "DS");
    expect(within(ds).getByText("DS")).toBeInTheDocument();
    expect(within(ds).getByText("DNSSEC")).toBeInTheDocument();
    expect(within(ds).getByText("Correct")).toBeInTheDocument();
    expect(within(ds).getByText("Recommended")).toBeInTheDocument();
    expect(ds).toHaveTextContent("What to doSign the zone with DNSSEC and publish its DS record at your registrar.");
    expect(within(ds).getByText("Signed, and the signatures are valid (secure)")).toBeInTheDocument();
    // Only the name can be copied: the zone's signer makes the DS record.
    expect(within(ds).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Copy name of DS record rustpost.test."]);
    expect(within(ds).queryByRole("note")).not.toBeInTheDocument();
    // DNSSEC is not counted as required.
    expect(screen.getByText("4 of 4 required records are correct")).toBeInTheDocument();

    const server = within(screen.getByRole("region", { name: "The mail server itself" })).getByRole("list", { name: "Server checks" });
    const hostDnssec = within(server).getByText("DNSSEC for the server's name").closest<HTMLElement>("ul[aria-label] > li")!;
    expect(hostDnssec).toHaveTextContent("Sign the zone of the server's name with DNSSEC and publish its DS record at its registrar.");
    const dane = within(server).getByText("Encryption policy (DANE)").closest<HTMLElement>("ul[aria-label] > li")!;
    expect(within(dane).getByText("TLSA")).toBeInTheDocument();
    expect(within(dane).getByText("Correct")).toBeInTheDocument();
    expect(within(dane).getByText("_25._tcp.mail.rustpost.test.", { selector: "div" })).toBeInTheDocument();
    await user.click(within(dane).getByRole("button", { name: "Copy value of TLSA record _25._tcp.mail.rustpost.test." }));
    expect(writeText).toHaveBeenLastCalledWith(TLSA_SERVED);
    expect(within(dane).getByText(TLSA_SERVED, { selector: "li" })).toBeInTheDocument();

    const about = screen.getByRole("region", { name: "What these records do" });
    expect(about).toHaveTextContent("DNSSEC signs the domain's DNS records, so nobody can forge them");
    expect(about).toHaveTextContent("DANE (TLSA)A TLSA record, signed with DNSSEC, says which key this server's certificate has.");
  });

  it("explains a TLSA record with an old key and a new key to publish before the restart", async () => {
    renderApp({ signedInAs: ADMIN, path: "/domains/example.org" });
    const server = within(await screen.findByRole("region", { name: "The mail server itself" })).getByRole("list", { name: "Server checks" });
    const [current, next] = within(server)
      .getAllByText("Encryption policy (DANE)")
      .map((label) => label.closest<HTMLElement>("ul[aria-label] > li")!);
    expect(within(current!).getByText("Wrong value")).toBeInTheDocument();
    expect(within(current!).getByText(TLSA_SERVED)).toBeInTheDocument();
    expect(within(current!).getByRole("note")).toHaveTextContent("they describe a different key from the certificate this server uses");
    expect(within(next!).getByText("Needs attention")).toBeInTheDocument();
    expect(within(next!).getByText(TLSA_NEXT)).toBeInTheDocument();
    expect(within(next!).getByRole("note")).toHaveTextContent(
      "Publish this record next to the current one, then wait at least the TTL the old TLSA records had before switching or restarting",
    );
  });

  it("explains an unsigned domain", async () => {
    renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const signed = await screen.findByRole("list", { name: "Optional: signed DNS (DNSSEC)" });
    const ds = item(signed, "DS");
    expect(within(ds).getByText("Needs attention")).toBeInTheDocument();
    expect(within(ds).getByText("Not signed (insecure)")).toBeInTheDocument();
    expect(within(ds).getByRole("note")).toHaveTextContent("The zone isn't signed with DNSSEC");
    const server = within(screen.getByRole("region", { name: "The mail server itself" })).getByRole("list", { name: "Server checks" });
    const dane = within(server).getByText("Encryption policy (DANE)").closest<HTMLElement>("ul[aria-label] > li")!;
    expect(within(dane).getByRole("note")).toHaveTextContent("There is a TLSA record, but its zone isn't signed with DNSSEC, so other servers ignore it.");
  });

  it("explains every detail code, and unknown codes and statuses in general terms", async () => {
    const codes = Object.keys(DETAILS);
    const purposeOf = (code: string) => code.split(".")[0]!;
    const check: DnsCheck = {
      checkedAt: new Date().toISOString(),
      records: [
        ...codes.filter((code) => !code.startsWith("ptr.")).map((code) => record(purposeOf(code) === "dns" ? "srv" : purposeOf(code), "mismatch", code)),
        record("mx", "warning", "mx.from_the_future"),
        record("spf", "exploded"),
        record("carrier-pigeon", "ok", null, { name: "pigeon.example.org.", required: false }),
      ],
      server: [
        record("ptr", "mismatch", "ptr.other_name"),
        record("ptr", "missing", null, { name: "ptr-missing.example." }),
        record("host", "missing", null, { name: "host-missing.example." }),
        record("dnssec", "missing", null, { name: "server-dnssec-missing.example.", type: "DS", value: "", required: false }),
        record("dane", "missing", null, { name: "dane-missing.example.", type: "TLSA", required: false }),
        record("dnssec", "ok", null, { name: "odd-word.example.", type: "DS", value: "", required: false, found: ["maybe"] }),
      ],
    };
    renderApp({ signedInAs: ADMIN, path: "/domains/example.org", intercept: (url) => (url.endsWith("/dns/check") ? json(check) : null) });
    await screen.findByRole("list", { name: "Required for mail" });

    expect(codes).toHaveLength(25);
    for (const code of codes) {
      const entry = screen.getByText(`${code}.example.org.`).closest<HTMLElement>("ul[aria-label] > li")!;
      expect(within(entry).getByRole("note")).toHaveTextContent(DETAILS[code]!.message!);
    }
    const explanations = new Set(codes.map((code) => DETAILS[code]!.message));
    expect(explanations.size).toBe(codes.length);

    const unknownCode = screen.getByText("mx.from_the_future.example.org.").closest<HTMLElement>("ul[aria-label] > li")!;
    expect(within(unknownCode).getByText("Needs attention")).toBeInTheDocument();
    expect(within(unknownCode).getByRole("note")).toHaveTextContent("The server reported a problem this version of the console can't explain.");
    const unknownStatus = screen.getByText("exploded.example.org.").closest<HTMLElement>("ul[aria-label] > li")!;
    expect(within(unknownStatus).getByText("Unknown status")).toBeInTheDocument();
    expect(within(unknownStatus).getByRole("note")).toHaveTextContent("a status this version of the console doesn't know");
    // An unknown purpose shows as the server named it.
    expect(within(screen.getByText("pigeon.example.org.").closest<HTMLElement>("ul[aria-label] > li")!).getByText("carrier-pigeon")).toBeInTheDocument();

    expect(within(screen.getByText("ptr-missing.example.").closest<HTMLElement>("ul[aria-label] > li")!).getByRole("note")).toHaveTextContent("This address has no reverse DNS.");
    expect(within(screen.getByText("host-missing.example.").closest<HTMLElement>("ul[aria-label] > li")!).getByRole("note")).toHaveTextContent("The server's name has no address record");
    expect(within(screen.getByText("server-dnssec-missing.example.").closest<HTMLElement>("ul[aria-label] > li")!).getByRole("note")).toHaveTextContent(
      "DNSSEC is checked on the address record of the server's name",
    );
    const daneMissing = screen.getByText("dane-missing.example.").closest<HTMLElement>("ul[aria-label] > li")!;
    expect(within(daneMissing).getByRole("note")).toHaveTextContent("There is no TLSA record for this server.");
    // Optional and absent: worth knowing, not alarming.
    expect(within(daneMissing).getByRole("note")).toHaveClass("MuiAlert-colorInfo");
    // A word the console doesn't know shows as the server sent it.
    expect(within(screen.getByText("odd-word.example.").closest<HTMLElement>("ul[aria-label] > li")!).getByText("maybe")).toBeInTheDocument();
  });

  it("summarizes the required records by the worst problem", async () => {
    let records = [record("mx", "ok"), record("spf", "missing"), record("dmarc", "warning", "dmarc.policy_none"), record("srv", "missing", null, { required: false })];
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url) => (url.endsWith("/dns/check") ? json({ checkedAt: new Date().toISOString(), records, server: [] }) : null),
    });
    const broken = (await screen.findByText("1 of 3 required records are correct")).closest('[role="status"]')!;
    expect(broken).toHaveTextContent("Mail for this domain won't work reliably until the records marked below are fixed.");
    expect(screen.queryByRole("region", { name: "The mail server itself" })).not.toBeInTheDocument();

    records = [record("mx", "ok"), record("spf", "error", "dns.timeout")];
    await user.click(screen.getByRole("button", { name: "Check again" }));
    const unchecked = (await screen.findByText("1 of 2 required records are correct")).closest('[role="status"]')!;
    expect(unchecked).toHaveTextContent("Some records couldn't be checked.");

    records = [record("mx", "ok")];
    await user.click(screen.getByRole("button", { name: "Check again" }));
    const fine = (await screen.findByText("1 of 1 required record is correct")).closest('[role="status"]')!;
    expect(fine).toHaveTextContent("Other mail servers can deliver to this domain and trust the mail it sends.");
  });

  it("checks again on request", async () => {
    const { user, requests } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const mail = await screen.findByRole("list", { name: "Required for mail" });
    expect(screen.getByText("0 of 4 required records are correct")).toBeInTheDocument();
    expect(within(item(mail, "10 mx1.oldmail.example.")).getByRole("note")).toHaveTextContent("none of them points to this server");

    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("1 of 4 required records are correct")).toBeInTheDocument();
    expect(within(item(mail, "v=spf1 include:_spf.oldmail.example ~all")).getByRole("note")).toHaveTextContent("There is more than one SPF record");
    expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
    expect(requests().filter((request) => request === "GET /api/admin/domains/acme.example/dns/check")).toHaveLength(2);
  });

  it("falls back to the plain record list when the check fails, and retries", async () => {
    let failing = true;
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/example.org",
      intercept: (url) => (failing && url.endsWith("/dns/check") ? problem(500, "server.error") : null),
    });
    const alert = await screen.findByText("The server had a problem. Try again later.");
    const table = await screen.findByRole("table", { name: "DNS records" });
    expect(within(table).getByText("_dmarc.example.org.")).toBeInTheDocument();
    const ds = within(table).getByText("DS").closest("tr")!;
    expect(ds).toHaveTextContent("Sign the zone with DNSSEC and publish its DS record at your registrar.");
    expect(within(ds).getAllByRole("button")).toHaveLength(1);
    expect(within(table).getByText("rsa-20260901._domainkey.example.org.")).toBeInTheDocument();
    expect(screen.queryByText("Correct")).not.toBeInTheDocument();

    failing = false;
    await user.click(within(alert.closest('[role="alert"]')!).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list", { name: "Required for mail" })).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "DNS records" })).not.toBeInTheDocument();
  });

  it("puts unknown required purposes with the mail records, in a stable order", () => {
    const groups = groupRecords([
      record("srv", "ok", null, { required: false }),
      record("dmarc", "ok"),
      record("new-thing", "ok"),
      record("dkim", "ok", null, { required: false }),
      record("mx", "ok"),
    ]);
    expect(groups.mail.map((entry) => entry.purpose)).toEqual(["mx", "dkim", "dmarc", "new-thing"]);
    expect(groups.security).toEqual([]);
    expect(groups.optional.map((entry) => entry.purpose)).toEqual(["srv"]);
  });

  it("puts DNSSEC in a group of its own", () => {
    const groups = groupRecords([record("srv", "ok", null, { required: false }), record("dnssec", "ok", null, { type: "DS", value: "", required: false }), record("mx", "ok")]);
    expect(groups.mail.map((entry) => entry.purpose)).toEqual(["mx"]);
    expect(groups.security.map((entry) => entry.purpose)).toEqual(["dnssec"]);
    expect(groups.optional.map((entry) => entry.purpose)).toEqual(["srv"]);
  });
});

describe("DNS mock", () => {
  it("walks through every status and detail code of the contract", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    const statuses = new Set<string>();
    const details = new Set<string>();
    for (const domain of ["rustpost.test", "example.org", "acme.example"]) {
      for (let round = 0; round < 6; round += 1) {
        const check = await checkOf(server, domain);
        for (const entry of [...check.records, ...check.server]) {
          statuses.add(entry.status);
          if (entry.detail) details.add(entry.detail);
        }
      }
    }
    expect([...statuses].sort()).toEqual(["error", "mismatch", "missing", "ok", "warning"]);
    expect([...details].sort()).toEqual(Object.keys(DETAILS).sort());
    const healthy = await checkOf(server, "rustpost.test");
    expect(healthy.records.every((entry) => entry.status === "ok")).toBe(true);
  });

  it("lists the checked records in the order of the plain list", async () => {
    const server = new MockAdminServer();
    server.signInAs(DOMAIN_ADMIN);
    const plain = (await (await server.handle("/api/admin/domains/example.org/dns"))!.json()) as DnsRecordCheck[];
    const check = await checkOf(server, "example.org");
    expect(check.records.map((entry) => entry.name)).toEqual(plain.map((entry) => entry.name));
    expect(plain.filter((entry) => entry.purpose === "dkim").map((entry) => entry.required)).toEqual([true, false]);
    expect((await server.handle("/api/admin/domains/example.org/dkim"))!.status).toBe(403);
    expect((await server.handle("/api/admin/domains/acme.example/dns/check"))!.status).toBe(403);
  });

  it("numbers a second key of the day and activates without a request body", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    const today = new Date().toISOString().slice(0, 10).replaceAll("-", "");
    const post = (path: string, body?: unknown) =>
      server.handle(`/api/admin/domains/example.org/dkim${path}`, {
        method: "POST",
        headers: { "X-RustPost-Request": "1", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const selectorOf = async (response: Response | null) => ((await response!.json()) as { selector: string }).selector;
    expect(await selectorOf(await post("", { algorithm: "ed25519" }))).toBe(`ed-${today}`);
    expect((await post(`/ed-${today}/activate`))!.status).toBe(409);
    expect((await post(`/ed-${today}/activate`, { force: true }))!.status).toBe(200);
    expect(await selectorOf(await post("", { algorithm: "ed25519" }))).toBe(`ed-${today}-2`);
    const invalid = await post("", { algorithm: "dsa" });
    expect(invalid!.status).toBe(422);
    expect(((await invalid!.json()) as { errors: unknown }).errors).toEqual([{ field: "algorithm", code: "value.invalid" }]);
  });
});

describe("DKIM keys", () => {
  const today = new Date().toISOString().slice(0, 10).replaceAll("-", "");

  it("lists the keys with their state, dates and record", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains/example.org" });
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    const section = await screen.findByRole("region", { name: "DKIM keys" });
    expect(section).toHaveTextContent("To replace a key, create a new one, publish its record and activate it once the check finds it.");
    const list = await within(section).findByRole("list", { name: "DKIM keys" });
    await within(list).findByText("rsa-20260901");

    const active = item(list, "rsa-20260901");
    expect(within(active).getByText("Active")).toBeInTheDocument();
    expect(within(active).getByText("RSA")).toBeInTheDocument();
    expect(active).toHaveTextContent("Created Sep 1, 2026, activated Sep 3, 2026.");
    expect(active).toHaveTextContent("Outgoing mail is signed with this key.");
    expect(within(active).getByText("rsa-20260901._domainkey.example.org.")).toBeInTheDocument();
    expect(within(active).queryByRole("button", { name: /Activate|Delete/ })).not.toBeInTheDocument();
    await waitFor(() => expect(within(active).getByText("Correct")).toBeInTheDocument());
    await user.click(within(active).getByRole("button", { name: "Copy record value of key rsa-20260901" }));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/^v=DKIM1; k=rsa; p=MIIB/));

    const retired = item(list, "rsa-20260514");
    expect(within(retired).getByText("Retired")).toBeInTheDocument();
    expect(within(retired).getByRole("button", { name: "Delete rsa-20260514" })).toBeInTheDocument();
    expect(within(retired).queryByRole("button", { name: /Activate/ })).not.toBeInTheDocument();
    expect(within(item(list, "ed-20260514")).getByText("Ed25519")).toBeInTheDocument();
    expect(within(item(list, "ed-20260514")).getByText("Missing")).toBeInTheDocument();
  });

  it("rotates a key: create, activate despite 409 with force, delete the retired one", async () => {
    const { user, fetchMock, requests } = renderApp({ signedInAs: ADMIN, path: "/domains/example.org" });
    const list = await screen.findByRole("list", { name: "DKIM keys" });
    await within(list).findByText("ed-20260514");

    await user.click(screen.getByRole("button", { name: "Create new key" }));
    const dialog = await screen.findByRole("dialog", { name: "Create a DKIM key" });
    expect(within(dialog).getByRole("radio", { name: /^RSA/ })).toBeChecked();
    await user.click(within(dialog).getByRole("radio", { name: /Ed25519/ }));
    await user.click(within(dialog).getByRole("button", { name: "Create key" }));
    const selector = `ed-${today}`;
    expect(await screen.findByText(`${selector} created. Publish its record, then activate it.`)).toBeInTheDocument();
    const created = fetchMock.mock.calls.find(([input, init]) => String(input).endsWith("/domains/example.org/dkim") && init?.method === "POST")!;
    expect(JSON.parse(String(created[1]!.body))).toEqual({ algorithm: "ed25519" });

    const pending = item(list, selector);
    expect(within(pending).getByText("Pending")).toBeInTheDocument();
    expect(pending).toHaveTextContent("not activated yet");
    // The check runs again and now lists the new key's record, still unpublished.
    // (The closing dialog hides the page from the accessibility tree for a moment.)
    const mail = await screen.findByRole("list", { name: "Required for mail" });
    await waitFor(() => expect(within(item(mail, `${selector}._domainkey.example.org.`)).getByText("Missing")).toBeInTheDocument());

    // A second pending key of the same kind is refused.
    await user.click(screen.getByRole("button", { name: "Create new key" }));
    const again = await screen.findByRole("dialog", { name: "Create a DKIM key" });
    await user.click(within(again).getByRole("radio", { name: /Ed25519/ }));
    await user.click(within(again).getByRole("button", { name: "Create key" }));
    expect(await within(again).findByRole("alert")).toHaveTextContent("There is already a pending key of this kind.");
    await user.click(within(again).getByRole("button", { name: "Cancel" }));

    // The server refuses to activate a key it can't find in DNS…
    await user.click(await within(list).findByRole("button", { name: `Activate ${selector}` }));
    const confirm = await screen.findByRole("dialog", { name: `${selector} isn't in DNS yet` });
    expect(confirm).toHaveTextContent("didn't find it, so the key was not activated");
    expect(confirm).toHaveTextContent("it may be rejected or land in spam until the record is published");
    const activations = () =>
      fetchMock.mock.calls
        .filter(([input, init]) => String(input).endsWith(`/dkim/${selector}/activate`) && init?.method === "POST")
        .map(([, init]) => JSON.parse(String(init!.body)) as unknown);
    expect(activations()).toEqual([{}]);
    expect(within(item(list, selector)).getByText("Pending")).toBeInTheDocument();

    // …unless the administrator insists.
    await user.click(within(confirm).getByRole("button", { name: "Activate anyway" }));
    expect(await screen.findByText(`${selector} is now active. Outgoing mail is signed with it.`)).toBeInTheDocument();
    expect(activations()).toEqual([{}, { force: true }]);
    await waitFor(() => expect(within(item(list, selector)).getByText("Active")).toBeInTheDocument());
    const old = item(list, "ed-20260514");
    expect(within(old).getByText("Retired")).toBeInTheDocument();

    await user.click(await within(old).findByRole("button", { name: "Delete ed-20260514" }));
    const deletion = await screen.findByRole("dialog", { name: "Delete key ed-20260514?" });
    expect(deletion).toHaveTextContent("Mail that was signed with this key stops verifying once its record is gone.");
    await user.click(within(deletion).getByRole("button", { name: "Delete key" }));
    expect(await screen.findByText("ed-20260514 deleted. You can remove its record from DNS.")).toBeInTheDocument();
    await waitFor(() => expect(within(list).queryByText("ed-20260514")).not.toBeInTheDocument());
    expect(requests()).toContain("DELETE /api/admin/domains/example.org/dkim/ed-20260514");
  });

  it("activates a published key without asking, and deletes a pending one", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/domains/acme.example" });
    const list = await screen.findByRole("list", { name: "DKIM keys" });
    const pending = () => item(list, "rsa-20261120");
    await within(list).findByText("rsa-20261120");
    await waitFor(() => expect(within(pending()).getByText("Missing")).toBeInTheDocument());

    // The mock finds a new key's record from the second check on.
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(within(pending()).getByText("Correct")).toBeInTheDocument());
    await user.click(within(pending()).getByRole("button", { name: "Activate rsa-20261120" }));
    expect(await screen.findByText("rsa-20261120 is now active. Outgoing mail is signed with it.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(within(item(list, "rsa-20260930")).getByText("Retired")).toBeInTheDocument());
    expect(fetchMock.mock.calls.some(([, init]) => String(init?.body).includes("force"))).toBe(false);

    await user.click(screen.getByRole("button", { name: "Create new key" }));
    const dialog = await screen.findByRole("dialog", { name: "Create a DKIM key" });
    await user.click(within(dialog).getByRole("button", { name: "Create key" }));
    const selector = `rsa-${today}`;
    await within(list).findByText(selector);
    await user.click(await within(list).findByRole("button", { name: `Delete ${selector}` }));
    const deletion = await screen.findByRole("dialog", { name: `Delete key ${selector}?` });
    expect(deletion).toHaveTextContent("This key was never used to sign mail.");
    await user.click(within(deletion).getByRole("button", { name: "Delete key" }));
    await waitFor(() => expect(within(list).queryByText(selector)).not.toBeInTheDocument());
  });

  it("explains why an action failed", async () => {
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/domains/acme.example",
      intercept: (url, init) => {
        if (url.endsWith("/activate")) return problem(409, "dkim.not_pending");
        if (init.method === "DELETE") return problem(409, "dkim.active");
        return null;
      },
    });
    const list = await screen.findByRole("list", { name: "DKIM keys" });
    await user.click(await within(list).findByRole("button", { name: "Activate rsa-20261120" }));
    expect(await screen.findByText("This key isn't pending any more. Reload the page to see its current state.")).toBeInTheDocument();

    await user.click(within(list).getByRole("button", { name: "Delete rsa-20261120" }));
    const deletion = await screen.findByRole("dialog", { name: "Delete key rsa-20261120?" });
    await user.click(within(deletion).getByRole("button", { name: "Delete key" }));
    expect(await within(deletion).findByRole("alert")).toHaveTextContent("This is the key mail is signed with, so it can't be deleted.");
  });

  it("shows domain admins the records but no key management", async () => {
    const { requests } = renderApp({ signedInAs: DOMAIN_ADMIN, path: "/domains/example.org" });
    const mail = await screen.findByRole("list", { name: "Required for mail" });
    expect(within(mail).getByText("rsa-20260901._domainkey.example.org.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "The mail server itself" })).toBeInTheDocument();

    expect(screen.queryByRole("region", { name: "DKIM keys" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create new key" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Activate/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Delete/ })).not.toBeInTheDocument();
    expect(requests().some((request) => request.includes("/dkim"))).toBe(false);
  });
});
