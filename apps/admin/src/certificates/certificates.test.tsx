import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROBLEM_MESSAGES } from "../api/problems.ts";
import { LETS_ENCRYPT, LETS_ENCRYPT_STAGING, tlsApi } from "../api/tls.ts";
import { timing } from "./controller.ts";
import { TLSA_NEXT, TLSA_SERVED } from "../mock/dns.ts";
import { MockAdminServer } from "../mock/server.ts";
import { problem, renderApp } from "../test/renderApp.tsx";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const ADMIN = "admin@rustpost.test";
const DOMAIN_ADMIN = "lucia@example.org";

const region = (name: string) => screen.getByRole("region", { name });
/** The page's Refresh button, looked up in the page header only (a whole-page role query is slow on CI). */
const refreshButton = () => within(screen.getByRole("heading", { name: "Certificates", level: 1 }).closest("header")!).getByRole("button", { name: "Refresh" });
const CSRF = { "X-RustPost-Request": "1", "Content-Type": "application/json" };

/** Renders the page with the mock server prepared by `prepare`. */
async function open(prepare?: (server: MockAdminServer) => void, intercept?: (url: string, init: RequestInit) => Response | null) {
  const view = renderApp({ signedInAs: ADMIN, path: "/certificates", intercept });
  prepare?.(view.server);
  await screen.findByRole("heading", { name: "Certificates", level: 1 });
  await within(await screen.findByRole("region", { name: "Served certificate" })).findByText("Names");
  return view;
}

/** The JSON body of the last request to this path. */
function lastBody(fetchMock: ReturnType<typeof renderApp>["fetchMock"], method: string, path: string): unknown {
  const call = fetchMock.mock.calls.filter(([url, init]) => String(url) === path && (init?.method ?? "GET") === method).at(-1);
  return call ? JSON.parse(String(call[1]?.body)) : undefined;
}

/**
 * Puts `text` in a field in one paste: typing a PEM block key by key
 * renders the form once per key, which CI runners take seconds over.
 */
async function fill(user: ReturnType<typeof userEvent.setup>, field: HTMLElement, text: string): Promise<void> {
  await user.clear(field);
  await user.click(field);
  await user.paste(text);
}

describe("certificates page", () => {
  it("is for server admins only", async () => {
    const { requests } = renderApp({ signedInAs: DOMAIN_ADMIN, path: "/certificates" });
    expect(await screen.findByText("Page not found")).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    expect(within(nav).queryByRole("link", { name: "Certificates" })).not.toBeInTheDocument();
    expect(requests().some((request) => request.includes("/api/admin/tls"))).toBe(false);
  });

  it("is in the navigation of a server admin and shows the served certificate", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/" });
    const nav = await screen.findByRole("navigation", { name: "Admin sections" });
    await user.click(within(nav).getByRole("link", { name: "Certificates" }));
    const served = await screen.findByRole("region", { name: "Served certificate" });
    expect(await within(served).findByText("mail.rustpost.test")).toBeInTheDocument();
    expect(within(served).getByText("autoconfig.example.org")).toBeInTheDocument();
    expect(within(served).getByText("CN=E7, O=Let's Encrypt, C=US")).toBeInTheDocument();
    expect(within(served).getByText("Valid")).toBeInTheDocument();
    expect(within(served).getByText(/\(in 50 days\)/)).toBeInTheDocument();
    expect(within(served).getByText("ECDSA P-256")).toBeInTheDocument();
    expect(within(served).getByText("Automatic (ACME)")).toBeInTheDocument();
    expect(within(served).getByText("_25._tcp.mail.rustpost.test.")).toBeInTheDocument();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    await user.click(within(served).getByRole("button", { name: "Copy the value of the TLSA record" }));
    expect(writeText).toHaveBeenLastCalledWith(TLSA_SERVED);
    expect(within(nav).getByRole("link", { name: "Certificates" })).toHaveAttribute("aria-current", "page");
  });

  it("says when the authority refuses a name", async () => {
    await open((server) => {
      server.tls.acme!.leftOut = [{ name: "autoconfig.example.org", reason: "identifier.refused", detail: null, until: null }];
    });
    const acme = region("Automatic certificate (ACME)");
    const status = within(acme).getByRole("list", { name: "Names left out" });
    expect(status).toHaveTextContent("autoconfig.example.org: The authority refuses to issue a certificate for it.");
  });

  it("shows the ACME status in plain words: phase, renewal, last error and names left out", async () => {
    await open((server) => server.tls.failed("acme.validation", "Timeout during connect (likely firewall problem)", ["autoconfig.example.org"]));
    const acme = region("Automatic certificate (ACME)");
    const status = within(acme).getByRole("list", { name: "Names left out" });
    expect(status).toHaveTextContent("autodiscover.example.org: Its DNS points to another server.");
    expect(within(acme).getByText("Waiting before trying again")).toBeInTheDocument();
    expect(within(acme).getByText(/The authority couldn't confirm that the names point to this server/)).toBeInTheDocument();
    expect(within(acme).getByText("Timeout during connect (likely firewall problem)")).toBeInTheDocument();
    expect(within(acme).getByText(/Names concerned:/)).toHaveTextContent("autoconfig.example.org");
    expect(within(acme).getByText("No new order before")).toBeInTheDocument();
    expect(within(acme).getByText(/The limits allow the next order in 30 minutes/)).toBeInTheDocument();
  });

  it("offers no renewal before the next allowed attempt, which the server would refuse (review R2)", async () => {
    const { server } = await open((server) => server.tls.failed("acme.validation", null, []));
    const acme = region("Automatic certificate (ACME)");
    expect(within(acme).getByRole("button", { name: "Renew now" })).toBeDisabled();
    expect(within(acme).getByText(/"Renew now" comes back then/)).toBeInTheDocument();
    expect(within(acme).queryByText(/a renewal asked for now waits/)).not.toBeInTheDocument();
    // The mock refuses as the server does.
    const answer = await server.handle("/api/admin/tls/acme/renew", { method: "POST", headers: CSRF, body: "{}" });
    expect(answer?.status).toBe(429);
    // About 30 minutes, the backoff the mock set (its times are whole seconds).
    expect(Number(answer?.headers.get("Retry-After"))).toBeGreaterThan(1700);
  });

  it("can save away a ticked name of a domain deleted while the page is open (review R1)", async () => {
    const { user, server, fetchMock } = await open();
    await server.handle("/api/admin/domains", { method: "POST", headers: CSRF, body: JSON.stringify({ name: "gone.test" }) });
    await user.click(refreshButton());
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    const gone = await within(form).findByRole("group", { name: "gone.test" });
    await user.click(within(gone).getByRole("checkbox", { name: "autoconfig.gone.test" }));
    // Another administrator deletes the domain meanwhile.
    expect((await server.handle("/api/admin/domains/gone.test", { method: "DELETE", headers: CSRF }))?.status).toBe(204);
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await within(form).findByText("One of the names isn't in a domain this server hosts.")).toBeInTheDocument();
    // The state read after the failure no longer has the domain: the form says the name goes.
    await waitFor(() => expect(within(form).queryByRole("group", { name: "gone.test" })).not.toBeInTheDocument());
    expect(within(form).getByRole("note")).toHaveTextContent("No longer on the list: autoconfig.gone.test.");
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Saved. The server applies the new settings now.")).toBeInTheDocument();
    expect((lastBody(fetchMock, "PUT", "/api/admin/tls/acme") as { names: string[] }).names).not.toContain("autoconfig.gone.test");
  });

  it("says that the configuration file manages a certificate from files, and offers no changes", async () => {
    await open((server) => server.tls.managedByFile());
    const served = region("Served certificate");
    expect(within(served).getByRole("note")).toHaveTextContent("The server's configuration file names this certificate's files");
    expect(within(served).getByText("Files named in the configuration file")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Automatic certificate (ACME)" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Upload a certificate" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Key rotation" })).not.toBeInTheDocument();
  });

  it("explains a refusal because the configuration file manages the certificate", async () => {
    const { user } = await open(undefined, (url, init) =>
      url.endsWith("/api/admin/tls/acme/renew") && init.method === "POST" ? problem(409, "tls.managed_by_file") : null,
    );
    const acme = region("Automatic certificate (ACME)");
    await user.click(within(acme).getByRole("button", { name: "Renew now" }));
    expect(await within(acme).findByRole("alert")).toHaveTextContent("The configuration file names the certificate files");
  });

  it("checks the form before sending, and moves a self-signed server to Let's Encrypt with the names that point here", async () => {
    const { user, fetchMock, requests } = await open((server) => server.tls.selfSigned());
    const served = region("Served certificate");
    expect(within(served).getByRole("status")).toHaveTextContent("This certificate is self-signed");
    const acme = region("Automatic certificate (ACME)");
    const form = within(acme).getByRole("form", { name: "Automatic certificate settings" });

    // Nothing ticked yet; the DNS check ticks the names that point here.
    await user.click(within(form).getByRole("button", { name: "Check DNS" }));
    expect(await within(form).findByText(/mail\.rustpost\.test resolves to/)).toHaveTextContent("192.0.2.10, 2001:db8::10");
    const exampleOrg = within(form).getByRole("group", { name: "example.org" });
    const autodiscover = within(exampleOrg).getByText("autodiscover.example.org").closest("div")!.parentElement!;
    expect(within(autodiscover).getByText("Points elsewhere")).toBeInTheDocument();
    expect(within(autodiscover).getByText("203.0.113.7")).toBeInTheDocument();
    expect(within(exampleOrg).getByRole("checkbox", { name: "autoconfig.example.org" })).toBeChecked();
    expect(within(exampleOrg).getByRole("checkbox", { name: "autodiscover.example.org" })).not.toBeChecked();
    expect(within(exampleOrg).getByRole("checkbox", { name: "mta-sts.example.org" })).not.toBeChecked();
    expect(within(within(form).getByRole("group", { name: "acme.example" })).getAllByText("Lookup failed")).toHaveLength(3);
    // The hostname is always on it.
    expect(within(form).getByRole("checkbox", { name: "mail.rustpost.test" })).toBeDisabled();
    // HTTP-01 needs a listener the server doesn't have.
    expect(within(form).getByRole("radio", { name: /HTTP-01 on port 80/ })).toBeDisabled();

    // A custom authority: an address, both EAB values, the terms.
    await user.click(within(form).getByRole("radio", { name: /Another ACME authority/ }));
    await user.type(within(form).getByLabelText("Directory address"), "http://acme.example.net/dir");
    await user.type(within(form).getByLabelText("EAB key ID"), "kid-1");
    await user.type(within(form).getByLabelText("Contact address (optional)"), "postmaster");
    const sent = requests().length;
    await user.click(within(form).getByRole("button", { name: "Use automatic certificates" }));
    expect(within(form).getByText("Enter the authority's directory address, starting with https://")).toBeInTheDocument();
    expect(within(form).getAllByText("Enter both the key ID and the HMAC key, or neither.")).toHaveLength(1);
    expect(within(form).getByText("Enter an address such as postmaster@example.org, or leave it empty.")).toBeInTheDocument();
    expect(within(form).getByText("Accept the authority's terms of service to go on.")).toBeInTheDocument();
    expect(requests()).toHaveLength(sent);

    // Back to Let's Encrypt's staging service, with its agreement.
    await user.click(within(form).getByRole("radio", { name: /Let's Encrypt staging/ }));
    expect(within(form).queryByLabelText("EAB key ID")).not.toBeInTheDocument();
    expect(within(form).getByRole("link", { name: "Read Let's Encrypt's subscriber agreement" })).toHaveAttribute("href", "https://letsencrypt.org/repository/");
    await user.clear(within(form).getByLabelText("Contact address (optional)"));
    await user.type(within(form).getByLabelText("Contact address (optional)"), "postmaster@rustpost.test");
    await user.click(within(form).getByRole("checkbox", { name: "I accept Let's Encrypt's subscriber agreement" }));
    await user.click(within(form).getByRole("radio", { name: /RSA 2048/ }));
    await user.click(within(form).getByRole("button", { name: "Use automatic certificates" }));
    expect(await screen.findByText("Saved. The server orders its certificate now; the page follows the order.")).toBeInTheDocument();
    expect(lastBody(fetchMock, "PUT", "/api/admin/tls/acme")).toEqual({
      directory: LETS_ENCRYPT_STAGING,
      contact: "postmaster@rustpost.test",
      challenge: "tls-alpn-01",
      keyType: "rsa-2048",
      names: ["autoconfig.rustpost.test", "autodiscover.rustpost.test", "openpgpkey.rustpost.test", "autoconfig.example.org", "autoconfig.acme.example"],
      agreeTerms: true,
      eab: null,
      // Nothing was saved yet: the settings were never set.
      expectedEpoch: null,
    });
    // The order runs: the page shows it, and "Renew now" waits.
    expect(await within(acme).findByText("Placing an order with the authority")).toBeInTheDocument();
    expect(within(acme).getByRole("button", { name: "Renew now" })).toBeDisabled();
  });

  it("sends the EAB key for a custom authority, and explains an unreachable directory", async () => {
    const { user, fetchMock } = await open();
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    // The ticks and the contact come from the saved settings.
    expect(within(form).getByLabelText("Contact address (optional)")).toHaveValue("postmaster@rustpost.test");
    expect(within(form).getByRole("checkbox", { name: "autodiscover.example.org" })).toBeChecked();
    expect(within(form).getByRole("checkbox", { name: "I accept Let's Encrypt's subscriber agreement" })).toBeChecked();
    await user.click(within(form).getByRole("radio", { name: /Another ACME authority/ }));
    await user.type(within(form).getByLabelText("Directory address"), "https://unreachable.example.net/directory");
    await user.type(within(form).getByLabelText("EAB key ID"), "kid-1");
    await user.type(within(form).getByLabelText("EAB HMAC key"), "c2VjcmV0");
    await user.click(within(form).getByRole("checkbox", { name: "I accept the terms of service of this certificate authority" }));
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    const alert = await within(form).findByRole("alert");
    expect(alert).toHaveTextContent("The server couldn't read the authority's directory.");
    expect(alert).toHaveTextContent("connection refused");
    expect(lastBody(fetchMock, "PUT", "/api/admin/tls/acme")).toMatchObject({
      directory: "https://unreachable.example.net/directory",
      contact: "postmaster@rustpost.test",
      eab: { keyId: "kid-1", hmacKey: "c2VjcmV0" },
    });
    // The page asked again after the failure.
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/admin/tls")).toHaveLength(2));
  });

  it("places the server's field errors and explains the terms and the time limit", async () => {
    let answer: Response | null = problem(422, "request.invalid", { errors: [{ field: "contact", code: "address.invalid" }] });
    const { user } = await open(undefined, (url, init) => (url.endsWith("/api/admin/tls/acme") && init.method === "PUT" ? answer : null));
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await within(form).findByText("Enter a valid address, such as name@example.org.")).toBeInTheDocument();
    expect(within(form).queryByRole("alert")).not.toBeInTheDocument();

    answer = problem(422, "acme.terms");
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("Accept the authority's terms of service to go on.");
  });

  it("renews now, and gives the time of the next allowed attempt when the limits refuse", async () => {
    let limited = false;
    const { user } = await open(undefined, (url, init) => {
      if (!limited || !url.endsWith("/api/admin/tls/acme/renew") || init.method !== "POST") return null;
      return new Response(JSON.stringify({ type: "about:blank", title: "x", status: 429, code: "acme.rate_limited" }), {
        status: 429,
        headers: { "Content-Type": "application/problem+json", "Retry-After": "3600" },
      });
    });
    const acme = region("Automatic certificate (ACME)");
    expect(within(acme).getByText(/Renewal is automatic/)).toBeInTheDocument();
    limited = true;
    await user.click(within(acme).getByRole("button", { name: "Renew now" }));
    const alert = await within(acme).findByRole("alert");
    expect(alert).toHaveTextContent("Too many attempts: the limits of the server and of the authority allow no new order now.");
    expect(alert).toHaveTextContent(/Try again after .+\./);
    limited = false;
    await user.click(within(alert).getByRole("button", { name: "Dismiss" }));
    await user.click(within(acme).getByRole("button", { name: "Renew now" }));
    expect(await screen.findByText("Renewal asked for. The page follows its progress.")).toBeInTheDocument();
    expect(within(acme).getByText("A renewal was asked for and starts as soon as the limits allow.")).toBeInTheDocument();
    expect(within(acme).getByRole("button", { name: "Renew now" })).toBeDisabled();
  });

  it("uploads a certificate, and asks before replacing the key that DANE names", async () => {
    const { user, fetchMock, server } = await open();
    const upload = region("Upload a certificate");
    const form = within(upload).getByRole("form", { name: "Upload a certificate" });
    await user.click(within(form).getByRole("button", { name: "Upload certificate" }));
    expect(within(form).getByText(/Paste the certificate chain in PEM form/)).toBeInTheDocument();
    expect(within(form).getByText(/Paste the private key in PEM form/)).toBeInTheDocument();

    const cert = within(form).getByLabelText("Certificate chain (PEM)");
    const key = within(form).getByLabelText("Private key (PEM)");
    // The server's reason for refusing comes with the message.
    await fill(user, cert, "-----BEGIN CERTIFICATE-----\nexpired\n-----END CERTIFICATE-----");
    await fill(user, key, "-----BEGIN PRIVATE KEY-----\nk\n-----END PRIVATE KEY-----");
    await user.click(within(form).getByRole("button", { name: "Upload certificate" }));
    const refused = await within(form).findByRole("alert");
    expect(refused).toHaveTextContent("The server refused the certificate.");
    expect(refused).toHaveTextContent("the certificate expired on 2026-11-30T00:00:00Z");

    // Another key while a TLSA record is published: the server warns, and the console asks.
    await fill(user, cert, "-----BEGIN CERTIFICATE-----\ngood\n-----END CERTIFICATE-----");
    await user.click(within(form).getByRole("button", { name: "Upload certificate" }));
    let dialog = await screen.findByRole("dialog", { name: "Use a certificate no TLSA record accepts?" });
    expect(dialog).toHaveTextContent("No published TLSA record accepts this certificate");
    expect(dialog).toHaveTextContent("Nothing was changed yet.");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(server.tls.source).toBe("acme");

    await user.click(within(form).getByRole("button", { name: "Upload certificate" }));
    dialog = await screen.findByRole("dialog", { name: "Use a certificate no TLSA record accepts?" });
    await user.click(within(dialog).getByRole("button", { name: "Use it anyway" }));
    // Stored, not yet presented: the section says when it is (CodeRabbit 4935058085).
    expect(await screen.findByText("Certificate stored. The section above says when the server presents it.")).toBeInTheDocument();
    expect(screen.queryByText(/presents it from now on/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(lastBody(fetchMock, "PUT", "/api/admin/tls/upload")).toEqual({
      cert: "-----BEGIN CERTIFICATE-----\ngood\n-----END CERTIFICATE-----",
      key: "-----BEGIN PRIVATE KEY-----\nk\n-----END PRIVATE KEY-----",
      confirmKeyChange: true,
    });
    const served = region("Served certificate");
    expect(await within(served).findByText("Uploaded in the console")).toBeInTheDocument();
    // As the server: stored first, served once the listener loads it (review D1).
    expect(within(served).getByRole("status")).toHaveTextContent("A new certificate is being loaded.");
    await user.click(refreshButton());
    expect(await within(served).findByText("CN=Example Issuing CA, O=Example Trust, C=US")).toBeInTheDocument();
    expect(within(form).getByLabelText("Certificate chain (PEM)")).toHaveValue("");
  });

  it("reads PEM files picked from disk", async () => {
    const { user } = await open();
    const form = within(region("Upload a certificate")).getByRole("form", { name: "Upload a certificate" });
    const inputs = form.querySelectorAll<HTMLInputElement>('input[type="file"]');
    await user.upload(inputs[0]!, new File(["-----BEGIN CERTIFICATE-----\nfile\n-----END CERTIFICATE-----"], "fullchain.pem", { type: "text/plain" }));
    expect(await within(form).findByLabelText("Certificate chain (PEM)")).toHaveValue("-----BEGIN CERTIFICATE-----\nfile\n-----END CERTIFICATE-----");
    expect(within(form).getByRole("button", { name: "Read the key from a file" })).toBeEnabled();
  });

  it("walks through the key rotation: stage, publish, wait, switch, and discard", async () => {
    let early = false;
    const { user, server } = await open(undefined, (url, init) =>
      early && url.endsWith("/api/admin/tls/key/switch") && init.method === "POST" ? problem(409, "tls.key_switch_early") : null,
    );
    const rotation = region("Key rotation");
    expect(within(rotation).getByText(/Current key \(ECDSA P-256, made/)).toBeInTheDocument();
    await user.click(within(rotation).getByRole("button", { name: "Make a new key" }));
    expect(await screen.findByText("New key made. Publish its TLSA record next.")).toBeInTheDocument();
    const steps = within(rotation).getByRole("list", { name: "Steps to change the key" });
    expect(within(steps).getByText(TLSA_NEXT)).toBeInTheDocument();
    expect(within(steps).getByRole("status")).toHaveTextContent("Waiting for the record to show up in DNS. Every minute this page asks the server");
    expect(within(steps).getByRole("button", { name: "Switch now" })).toBeDisabled();

    // The record was found and its TTL passed.
    server.tls.allowSwitch();
    await user.click(refreshButton());
    await waitFor(() => expect(within(steps).getByRole("button", { name: "Switch now" })).toBeEnabled());
    expect(within(steps).getByRole("status")).toHaveTextContent("has been there long enough. You can switch now.");

    // A server that disagrees about the time says so, and the page asks again.
    early = true;
    await user.click(within(steps).getByRole("button", { name: "Switch now" }));
    expect(await within(rotation).findByRole("alert")).toHaveTextContent("It is too early to switch to the new key");
    early = false;
    await user.click(within(steps).getByRole("button", { name: "Switch now" }));
    expect(await screen.findByText("Switched. The server gets a certificate with the new key now.")).toBeInTheDocument();
    expect(within(rotation).queryByRole("list", { name: "Steps to change the key" })).not.toBeInTheDocument();
    expect(server.tls.keys.current?.tlsa).toBe(TLSA_NEXT);
    // The old record stays until the certificate with the new key is served (CodeRabbit 4897626106).
    expect(within(rotation).getByRole("status")).toHaveTextContent("still serves the one with the old key. Keep the TLSA records of both keys");
    // The renewal it asked for gets as far as installing (the mock moves one phase per read).
    Object.assign(server.tls.acme!, { renewRequested: false, phase: "installing" });
    for (let read = 0; read < 3 && within(region("Served certificate")).queryByText(TLSA_SERVED); read += 1) {
      await user.click(refreshButton());
      await waitFor(() => expect(refreshButton()).toBeEnabled());
    }
    expect(within(region("Served certificate")).getByText(TLSA_NEXT)).toBeInTheDocument();
    expect(within(rotation).queryByText(/still serves the one with the old key/)).not.toBeInTheDocument();

    // Stage another and discard it.
    await user.click(within(rotation).getByRole("button", { name: "Make a new key" }));
    await user.click(await within(rotation).findByRole("button", { name: "Discard the new key" }));
    const dialog = await screen.findByRole("dialog", { name: "Discard the new key?" });
    await user.click(within(dialog).getByRole("button", { name: "Discard key" }));
    expect(await screen.findByText("New key discarded. Remove its TLSA record from DNS if you published it.")).toBeInTheDocument();
    expect(server.tls.keys.next).toBeNull();
  });

  it("keeps saved names of hosted domains, and says which names of gone domains it drops (review D5)", async () => {
    const { user, fetchMock } = await open((server) => server.tls.acme!.names.push("webmail.example.org", "autoconfig.gone.example"));
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    const exampleOrg = within(form).getByRole("group", { name: "example.org" });
    expect(within(exampleOrg).getByRole("checkbox", { name: "webmail.example.org" })).toBeChecked();
    expect(within(form).getByRole("note")).toHaveTextContent("No longer on the list: autoconfig.gone.example.");
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Saved. The server applies the new settings now.")).toBeInTheDocument();
    const names = (lastBody(fetchMock, "PUT", "/api/admin/tls/acme") as { names: string[] }).names;
    expect(names).toContain("webmail.example.org");
    expect(names).not.toContain("autoconfig.gone.example");
  });

  it("shows the server's field errors on the challenge and the key type (review D1)", async () => {
    const { user } = await open(undefined, (url, init) =>
      url.endsWith("/api/admin/tls/acme") && init.method === "PUT"
        ? problem(422, "request.invalid", { errors: [{ field: "challenge", code: "challenge.unavailable" }, { field: "keyType", code: "value.invalid" }] })
        : null,
    );
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    const challenge = within(form).getByRole("group", { name: "How the authority checks the names" });
    expect(await within(challenge).findByText("This way of checking isn't available on this server.")).toBeInTheDocument();
    expect(within(within(form).getByRole("group", { name: "Kind of key" })).getByText("This value isn't valid.")).toBeInTheDocument();
  });

  it("puts a field error of a field not on screen into the alert (review D1)", async () => {
    const { user } = await open(undefined, (url, init) =>
      url.endsWith("/api/admin/tls/acme") && init.method === "PUT" ? problem(422, "request.invalid", { errors: [{ field: "directory", code: "url.invalid" }] }) : null,
    );
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("Some of the values aren't valid.");
  });

  it("marks both EAB fields when the server refuses the EAB key (review D2)", async () => {
    const { user } = await open(undefined, (url, init) =>
      url.endsWith("/api/admin/tls/acme") && init.method === "PUT" ? problem(422, "request.invalid", { errors: [{ field: "eab", code: "value.invalid" }] }) : null,
    );
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    await user.click(within(form).getByRole("radio", { name: /Another ACME authority/ }));
    await user.type(within(form).getByLabelText("Directory address"), "https://acme.example.net/directory");
    await user.type(within(form).getByLabelText("EAB key ID"), "kid");
    await user.type(within(form).getByLabelText("EAB HMAC key"), "bad");
    await user.click(within(form).getByRole("checkbox", { name: "I accept the terms of service of this certificate authority" }));
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await within(form).findByText("This value isn't valid.")).toBeInTheDocument();
    expect(within(form).getByLabelText("EAB key ID")).toHaveAttribute("aria-invalid", "true");
    expect(within(form).getByLabelText("EAB HMAC key")).toHaveAttribute("aria-invalid", "true");
    expect(within(form).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("explains a renewal refused because the certificate is no longer automatic (review D6)", async () => {
    const { user, server } = await open();
    server.tls.selfSigned();
    await user.click(within(region("Automatic certificate (ACME)")).getByRole("button", { name: "Renew now" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The certificate isn't automatic now. Renewing it and changing its key are part of automatic certificates");
  });

  it("shows no TLSA value the server doesn't know, and assumes no authority it didn't send (review D7)", async () => {
    const { user, requests } = await open((server) => {
      server.tls.keys.current!.tlsa = null;
      server.tls.keys.next = { keyType: "ecdsa-p256", tlsa: null, createdAt: "2026-12-01T00:00:00Z", firstSeenInDns: null, switchAllowedAt: "2026-12-02T00:00:00Z" };
      server.tls.acme!.directory = null;
    });
    expect(screen.queryByText(/null/)).not.toBeInTheDocument();
    expect(within(region("Key rotation")).getAllByText("The server can't tell this key's TLSA record yet. Reload the page later.")).toHaveLength(2);
    // Switch and discard name the key by its record: without one there is nothing to send (server: 422).
    expect(within(region("Key rotation")).getByRole("button", { name: "Discard the new key" })).toBeDisabled();
    expect(within(region("Key rotation")).getByRole("button", { name: "Switch now" })).toBeDisabled();
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    for (const radio of within(within(form).getByRole("group", { name: "Certificate authority" })).getAllByRole("radio")) expect(radio).not.toBeChecked();
    const sent = requests().length;
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(within(form).getByText("Choose a certificate authority.")).toBeInTheDocument();
    expect(requests()).toHaveLength(sent);
  });

  it("closes the discard dialog when the key is gone although the answer was lost (found in review)", async () => {
    let lose = false;
    const { user, server } = await open(undefined, (url, init) => {
      if (!lose || !url.endsWith("/api/admin/tls/key/next") || init.method !== "DELETE") return null;
      server.tls.handle("DELETE", ["key", "next"], JSON.parse(String(init.body)) as Record<string, unknown>);
      return problem(504, "server.error");
    });
    const rotation = region("Key rotation");
    await user.click(within(rotation).getByRole("button", { name: "Make a new key" }));
    await user.click(await within(rotation).findByRole("button", { name: "Discard the new key" }));
    lose = true;
    const dialog = await screen.findByRole("dialog", { name: "Discard the new key?" });
    await user.click(within(dialog).getByRole("button", { name: "Discard key" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await within(rotation).findByRole("button", { name: "Make a new key" })).toBeInTheDocument();
    expect(within(rotation).getByRole("alert")).toHaveTextContent("The server had a problem.");
  });

  it("stops asking to confirm when the confirmed upload's answer was lost (found in review)", async () => {
    let lose = false;
    const { user, server } = await open(undefined, (url, init) => {
      if (!lose || !url.endsWith("/api/admin/tls/upload")) return null;
      server.tls.handle("PUT", ["upload"], JSON.parse(String(init.body)) as Record<string, unknown>);
      return problem(504, "server.error");
    });
    const form = within(region("Upload a certificate")).getByRole("form", { name: "Upload a certificate" });
    await fill(user, within(form).getByLabelText("Certificate chain (PEM)"), "-----BEGIN CERTIFICATE-----\ngood\n-----END CERTIFICATE-----");
    await fill(user, within(form).getByLabelText("Private key (PEM)"), "-----BEGIN PRIVATE KEY-----\nk\n-----END PRIVATE KEY-----");
    await user.click(within(form).getByRole("button", { name: "Upload certificate" }));
    const dialog = await screen.findByRole("dialog", { name: "Use a certificate no TLSA record accepts?" });
    lose = true;
    await user.click(within(dialog).getByRole("button", { name: "Use it anyway" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(within(form).getByRole("alert")).toHaveTextContent("The server had a problem.");
    expect(await within(region("Served certificate")).findByText("Uploaded in the console")).toBeInTheDocument();
  });

  it("shows a failure at the top when the state read after it hides its section (found in review)", async () => {
    const { user, server } = await open(undefined, (url, init) => {
      if (!url.endsWith("/api/admin/tls/acme") || init.method !== "PUT") return null;
      server.tls.managedByFile();
      return problem(409, "tls.managed_by_file");
    });
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Automatic certificate (ACME)" })).not.toBeInTheDocument());
    expect(screen.getByRole("alert")).toHaveTextContent("The configuration file names the certificate files");
  });

  it("clears the server's field errors once the field is edited (found in review)", async () => {
    const { user } = await open(undefined, (url, init) =>
      url.endsWith("/api/admin/tls/acme") && init.method === "PUT"
        ? problem(422, "request.invalid", { errors: [{ field: "contact", code: "address.invalid" }] })
        : null,
    );
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await within(form).findByText("Enter a valid address, such as name@example.org.")).toBeInTheDocument();
    await user.type(within(form).getByLabelText("Contact address (optional)"), "x");
    expect(within(form).queryByText("Enter a valid address, such as name@example.org.")).not.toBeInTheDocument();
  });

  it("follows a staged key until the switch is allowed, without a reload (review R3)", async () => {
    const slow = timing.slowPollMs;
    timing.slowPollMs = 50;
    try {
      const { user } = await open();
      const rotation = region("Key rotation");
      await user.click(within(rotation).getByRole("button", { name: "Make a new key" }));
      const steps = await within(rotation).findByRole("list", { name: "Steps to change the key" });
      // The mock, like the server, finds the record and lets its TTL pass only as the state is read.
      await waitFor(() => expect(within(steps).getByRole("button", { name: "Switch now" })).toBeEnabled());
      expect(within(steps).getByRole("status")).toHaveTextContent("You can switch now.");
    } finally {
      timing.slowPollMs = slow;
    }
  });

  it("explains the EAB HMAC key, and the stored key only for its own directory", async () => {
    const { user } = await open((server) => Object.assign(server.tls.acme!, { directory: "https://acme.example.net/directory", eab: true }));
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    expect(within(form).getByText("Base64url, as the authority gave it.")).toBeInTheDocument();
    expect(within(form).getByText(/A key for external account binding \(EAB\) is stored/)).toBeInTheDocument();
    await user.type(within(form).getByLabelText("Directory address"), "x");
    expect(within(form).queryByText(/A key for external account binding \(EAB\) is stored/)).not.toBeInTheDocument();
  });

  it("opens the discard dialog again without the error of the last attempt", async () => {
    let fail = true;
    const { user } = await open(undefined, (url, init) =>
      fail && url.endsWith("/api/admin/tls/key/next") && init.method === "DELETE" ? problem(503, "server.error") : null,
    );
    const rotation = region("Key rotation");
    await user.click(within(rotation).getByRole("button", { name: "Make a new key" }));
    await user.click(await within(rotation).findByRole("button", { name: "Discard the new key" }));
    let dialog = await screen.findByRole("dialog", { name: "Discard the new key?" });
    await user.click(within(dialog).getByRole("button", { name: "Discard key" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("The server had a problem.");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fail = false;
    await user.click(within(rotation).getByRole("button", { name: "Discard the new key" }));
    dialog = await screen.findByRole("dialog", { name: "Discard the new key?" });
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("offers no key change for an uploaded certificate, only the discard of a staged key (server e452327)", async () => {
    const { user, server } = await open((server) => {
      server.tls.source = "uploaded";
      server.tls.acme = null;
      server.tls.keys.next = { keyType: "ecdsa-p256", tlsa: TLSA_NEXT, createdAt: "2026-12-01T00:00:00Z", firstSeenInDns: null, switchAllowedAt: "2026-12-02T00:00:00Z" };
    });
    const rotation = region("Key rotation");
    expect(within(rotation).getByText(/Changing the key is part of automatic certificates/)).toBeInTheDocument();
    expect(within(rotation).queryByRole("button", { name: "Make a new key" })).not.toBeInTheDocument();
    expect(within(rotation).queryByRole("button", { name: "Switch now" })).not.toBeInTheDocument();
    expect(within(rotation).getByText(TLSA_SERVED)).toBeInTheDocument();
    expect(within(rotation).getByText(TLSA_NEXT)).toBeInTheDocument();
    await user.click(within(rotation).getByRole("button", { name: "Discard the new key" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Discard the new key?" })).getByRole("button", { name: "Discard key" }));
    expect(await screen.findByText("New key discarded. Remove its TLSA record from DNS if you published it.")).toBeInTheDocument();
    expect(server.tls.keys.next).toBeNull();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // The current key's record stays on the page.
    expect(within(region("Key rotation")).getByText(TLSA_SERVED)).toBeInTheDocument();
    // The mock refuses as the server does.
    for (const path of ["/api/admin/tls/key/next", "/api/admin/tls/key/switch"]) {
      const answer = await server.handle(path, { method: "POST", headers: CSRF, body: JSON.stringify({ tlsa: TLSA_NEXT }) });
      expect(answer?.status).toBe(409);
      expect(((await answer!.json()) as { code: string }).code).toBe("tls.not_acme");
    }
  });

  it("asks for the terms and the EAB key again for another directory (CodeRabbit 4897626086)", async () => {
    const { user, fetchMock } = await open((server) => Object.assign(server.tls.acme!, { directory: "https://acme.example.net/directory" }));
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    const terms = () => within(form).getByRole("checkbox", { name: "I accept the terms of service of this certificate authority" });
    expect(terms()).toBeChecked();
    await fill(user, within(form).getByLabelText("EAB key ID"), "kid-a");
    await fill(user, within(form).getByLabelText("EAB HMAC key"), "aG1hYy1h");
    // Another directory: neither the acceptance nor the key carries over.
    await fill(user, within(form).getByLabelText("Directory address"), "https://other.example.net/directory");
    expect(terms()).not.toBeChecked();
    expect(within(form).getByLabelText("EAB key ID")).toHaveValue("");
    expect(within(form).getByLabelText("EAB HMAC key")).toHaveValue("");
    await user.click(terms());
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Saved. The server applies the new settings now.")).toBeInTheDocument();
    expect(lastBody(fetchMock, "PUT", "/api/admin/tls/acme")).toMatchObject({ directory: "https://other.example.net/directory", eab: null, agreeTerms: true });
  });

  it("ticks no names after a DNS check when more point here than a certificate holds (CodeRabbit 4897626084)", async () => {
    const { user, server } = await open((server) => server.tls.selfSigned());
    for (let index = 0; index < 50; index += 1) {
      await server.handle("/api/admin/domains", { method: "POST", headers: CSRF, body: JSON.stringify({ name: `d${index}.example.net` }) });
    }
    await user.click(refreshButton());
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    await within(form).findByRole("group", { name: "d49.example.net" });
    await user.click(within(form).getByRole("button", { name: "Check DNS" }));
    expect(await within(form).findByText(/names point here, more than the 99 a certificate holds/)).toBeInTheDocument();
    expect(within(within(form).getByRole("group", { name: "d0.example.net" })).getByRole("checkbox", { name: "autoconfig.d0.example.net" })).not.toBeChecked();
  });

  it("shows a failure whose Retry-After lies beyond any date (CodeRabbit 4897626109)", async () => {
    const { user } = await open(undefined, (url, init) =>
      url.endsWith("/api/admin/tls/acme/renew") && init.method === "POST"
        ? new Response(JSON.stringify({ type: "about:blank", title: "x", status: 429, code: "acme.rate_limited" }), {
            status: 429,
            headers: { "Content-Type": "application/problem+json", "Retry-After": "8640000000001" },
          })
        : null,
    );
    const acme = region("Automatic certificate (ACME)");
    await user.click(within(acme).getByRole("button", { name: "Renew now" }));
    const alert = await within(acme).findByRole("alert");
    expect(alert).toHaveTextContent("Too many attempts");
    expect(alert).not.toHaveTextContent("Try again after");
  });

  it("keeps an edit made while a file was still being read (CodeRabbit 4897626113)", async () => {
    const { user } = await open();
    const form = within(region("Upload a certificate")).getByRole("form", { name: "Upload a certificate" });
    let finish: (text: string) => void = () => {};
    const slow = new File(["x"], "old.pem", { type: "text/plain" });
    Object.defineProperty(slow, "text", { value: () => new Promise<string>((resolve) => (finish = resolve)) });
    await user.upload(form.querySelectorAll<HTMLInputElement>('input[type="file"]')[0]!, slow);
    await fill(user, within(form).getByLabelText("Certificate chain (PEM)"), "-----BEGIN CERTIFICATE-----\ntyped\n-----END CERTIFICATE-----");
    finish("-----BEGIN CERTIFICATE-----\nold\n-----END CERTIFICATE-----");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(within(form).getByLabelText("Certificate chain (PEM)")).toHaveValue("-----BEGIN CERTIFICATE-----\ntyped\n-----END CERTIFICATE-----");
  });

  it("tells to wait out the old TLSA TTL before an upload changes the key (CodeRabbit 4897626114)", async () => {
    const { user } = await open();
    const form = within(region("Upload a certificate")).getByRole("form", { name: "Upload a certificate" });
    await fill(user, within(form).getByLabelText("Certificate chain (PEM)"), "-----BEGIN CERTIFICATE-----\ngood\n-----END CERTIFICATE-----");
    await fill(user, within(form).getByLabelText("Private key (PEM)"), "-----BEGIN PRIVATE KEY-----\nk\n-----END PRIVATE KEY-----");
    await user.click(within(form).getByRole("button", { name: "Upload certificate" }));
    const dialog = await screen.findByRole("dialog", { name: "Use a certificate no TLSA record accepts?" });
    expect(dialog).toHaveTextContent("wait for as long as the old TLSA records' TTL was before you added it");
    expect(dialog).toHaveTextContent("Remove the old record only once the new certificate is served here");
  });

  it("switches and discards only the staged key shown (server PR #34)", async () => {
    const { user, server, fetchMock } = await open();
    const rotation = region("Key rotation");
    await user.click(within(rotation).getByRole("button", { name: "Make a new key" }));
    const steps = await within(rotation).findByRole("list", { name: "Steps to change the key" });
    server.tls.allowSwitch();
    await user.click(refreshButton());
    await waitFor(() => expect(within(steps).getByRole("button", { name: "Switch now" })).toBeEnabled());
    // Another administrator discards it and stages another one meanwhile, through the endpoints (CodeRabbit 4935058112).
    expect((await server.handle("/api/admin/tls/key/next", { method: "DELETE", headers: CSRF, body: JSON.stringify({ tlsa: TLSA_NEXT }) }))?.status).toBe(200);
    expect((await server.handle("/api/admin/tls/key/next", { method: "POST", headers: CSRF, body: "{}" }))?.status).toBe(200);
    server.tls.allowSwitch();
    const other = server.tls.keys.next!.tlsa!;
    expect(other).not.toBe(TLSA_NEXT);
    await user.click(within(steps).getByRole("button", { name: "Switch now" }));
    expect(await within(rotation).findByRole("alert")).toHaveTextContent("The new key changed meanwhile (another one was staged, or it was switched to or discarded), so nothing was done.");
    expect(lastBody(fetchMock, "POST", "/api/admin/tls/key/switch")).toEqual({ tlsa: TLSA_NEXT });
    expect(server.tls.keys.current?.tlsa).toBe(TLSA_SERVED);
    expect(await within(rotation).findByText(other)).toBeInTheDocument();
    await user.click(within(rotation).getByRole("button", { name: "Discard the new key" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Discard the new key?" })).getByRole("button", { name: "Discard key" }));
    expect(await screen.findByText("New key discarded. Remove its TLSA record from DNS if you published it.")).toBeInTheDocument();
    expect(lastBody(fetchMock, "DELETE", "/api/admin/tls/key/next")).toEqual({ tlsa: other });
  });

  it("says when a new certificate is stored but not served yet (server PR #34)", async () => {
    // The first read installs a renewed certificate, which the listener picks up only later.
    const { user } = await open((server) => (server.tls.acme!.phase = "installing"));
    const served = region("Served certificate");
    expect(await within(served).findByText("A new certificate is being loaded. Until it is, the server presents the one below.")).toBeInTheDocument();
    await user.click(refreshButton());
    await waitFor(() => expect(within(served).queryByText(/A new certificate is being loaded/)).not.toBeInTheDocument());
  });

  it("explains tls.changed: other certificates kept arriving (server lane C)", async () => {
    const { user } = await open(undefined, (url) => (url.endsWith("/api/admin/tls/upload") ? problem(409, "tls.changed") : null));
    const form = within(region("Upload a certificate")).getByRole("form", { name: "Upload a certificate" });
    await fill(user, within(form).getByLabelText("Certificate chain (PEM)"), "-----BEGIN CERTIFICATE-----\ngood\n-----END CERTIFICATE-----");
    await fill(user, within(form).getByLabelText("Private key (PEM)"), "-----BEGIN PRIVATE KEY-----\nSAME\n-----END PRIVATE KEY-----");
    await user.click(within(form).getByRole("button", { name: "Upload certificate" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("Other certificates kept arriving while the server tried to install this one, so nothing was changed. Try again.");
    expect(within(form).getByRole("button", { name: "Upload certificate" })).toBeEnabled();
  });

  it("refuses a switch or a discard that names no key, as the server does", async () => {
    const { server } = await open();
    const answer = await server.handle("/api/admin/tls/key/next", { method: "DELETE", headers: CSRF, body: "{}" });
    expect(answer?.status).toBe(422);
    expect(await answer!.json()).toMatchObject({ code: "request.invalid", errors: [{ field: "tlsa", code: "value.required" }] });
    const none = await server.handle("/api/admin/tls/key/switch", { method: "POST", headers: CSRF, body: JSON.stringify({ tlsa: TLSA_NEXT }) });
    expect(((await none!.json()) as { code: string }).code).toBe("tls.key_changed");
  });

  it("says a key type change applies to the next key, and keeps the current key (architecture finding 2)", async () => {
    const { user, server } = await open();
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    await user.click(within(form).getByRole("radio", { name: /RSA 2048/ }));
    expect(within(form).getByRole("note")).toHaveTextContent("The kind of key applies to the next key: the current key, and its TLSA record, stay as they are.");
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Saved. The server applies the new settings now.")).toBeInTheDocument();
    expect(server.tls.keys.current?.tlsa).toBe(TLSA_SERVED);
  });

  it("names the other kinds of key an uploaded certificate may have, and offers only two for ACME (server c4969b4)", async () => {
    await open((server) => {
      server.tls.certificate!.keyType = "rsa-4096";
      server.tls.keys.current!.keyType = "ecdsa-p384";
    });
    expect(within(region("Served certificate")).getByText("RSA 4096")).toBeInTheDocument();
    expect(within(region("Key rotation")).getByText(/Current key \(ECDSA P-384, made/)).toBeInTheDocument();
    const kinds = within(within(region("Automatic certificate (ACME)")).getByRole("group", { name: "Kind of key" })).getAllByRole("radio");
    expect(kinds).toHaveLength(2);
  });

  it("explains tls.not_acme on a key step when an upload landed meanwhile, and reads again (server c4969b4)", async () => {
    const { user, requests } = await open(undefined, (url, init) =>
      url.endsWith("/api/admin/tls/key/next") && init.method === "POST" ? problem(409, "tls.not_acme") : null,
    );
    const reads = requests().filter((request) => request === "GET /api/admin/tls").length;
    await user.click(within(region("Key rotation")).getByRole("button", { name: "Make a new key" }));
    expect(await within(region("Key rotation")).findByRole("alert")).toHaveTextContent("The certificate isn't automatic now.");
    await waitFor(() => expect(requests().filter((request) => request === "GET /api/admin/tls").length).toBe(reads + 1));
  });

  it("starts no new order when the settings saved are the same (server c4969b4)", async () => {
    const { user, server } = await open();
    await user.click(within(region("Automatic certificate (ACME)")).getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Saved. The server applies the new settings now.")).toBeInTheDocument();
    expect(server.tls.acme!.phase).toBe("idle");
  });

  it("keeps what it showed when a refresh fails, and says so", async () => {
    let down = false;
    const { user } = await open(undefined, (url) => (down && url === "/api/admin/tls" ? problem(503, "server.error") : null));
    down = true;
    await user.click(refreshButton());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't get the latest state. The page shows what was known before.");
    expect(alert).toHaveTextContent("The server had a problem. Try again later.");
    expect(within(region("Served certificate")).getByText("mail.rustpost.test")).toBeInTheDocument();
    down = false;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("is translated into Spanish", async () => {
    renderApp({ signedInAs: ADMIN, path: "/certificates", locale: "es" });
    expect(await screen.findByRole("heading", { name: "Certificados", level: 1 })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Certificado en uso" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Renovar ahora" })).toBeInTheDocument();
  });
});

describe("certificate expiry on the overview", () => {
  const NOW = Date.parse("2026-12-11T12:00:00Z");

  /** A certificate renewed by hand (here from files) that ends in `days`, or the server prepared by `prepare`. */
  async function overview(days: number | null, signedInAs = ADMIN, prepare?: (server: MockAdminServer) => void) {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    const view = renderApp({ signedInAs, path: "/" });
    if (days !== null) {
      view.server.tls.managedByFile();
      view.server.tls.expireIn(days);
    }
    prepare?.(view.server);
    await screen.findByRole("heading", { name: "Overview" });
    await waitFor(() => expect(view.requests()).toContain("GET /api/admin/overview"));
    return view;
  }

  it("says nothing while more than 21 days are left", async () => {
    const { requests } = await overview(21.5);
    await waitFor(() => expect(requests()).toContain("GET /api/admin/tls"));
    await screen.findByText("Version");
    expect(screen.queryByText(/The server's certificate/)).not.toBeInTheDocument();
  });

  it("warns from 21 days before the end, with a link to the page", async () => {
    await overview(21);
    const alert = await screen.findByText(/The server's certificate expires in 21 days, on Jan 1, 2027\./);
    expect(alert.closest(".MuiAlert-root")).toHaveClass("MuiAlert-colorWarning");
    expect(alert.closest(".MuiAlert-root")).toHaveAttribute("role", "status");
    expect(alert).toHaveTextContent("Renew or replace it before then.");
    expect(within(alert.closest<HTMLElement>(".MuiAlert-root")!).getByRole("link", { name: "Open Certificates" })).toHaveAttribute("href", "/certificates");
  });

  it("still only warns with 8 days left", async () => {
    await overview(8);
    const alert = await screen.findByText(/expires in 8 days/);
    expect(alert.closest(".MuiAlert-root")).toHaveClass("MuiAlert-colorWarning");
  });

  it("shows an error from 7 days before the end", async () => {
    await overview(7);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveClass("MuiAlert-colorError");
    expect(alert).toHaveTextContent("expires in 7 days");
  });

  it("says when the certificate expired", async () => {
    await overview(-1);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveClass("MuiAlert-colorError");
    expect(alert).toHaveTextContent("The server's certificate expired on Dec 10, 2026.");
  });

  /** An automatic certificate issued `age` ms ago, ending in `left` ms, due for renewal at `renewIn` ms. */
  const automatic = (age: number, left: number, renewIn: number) => (server: MockAdminServer) => {
    const iso = (time: number) => new Date(time).toISOString();
    Object.assign(server.tls.certificate!, { notBefore: iso(NOW - age), notAfter: iso(NOW + left) });
    server.tls.acme!.renewAt = iso(NOW + renewIn);
  };
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;

  it("doesn't flag a healthy short-lived automatic certificate (review R4)", async () => {
    // A private step-ca issues 24-hour certificates, renewed at two thirds of their lifetime.
    const { requests } = await overview(null, ADMIN, automatic(HOUR, 23 * HOUR, 7 * HOUR));
    await waitFor(() => expect(requests()).toContain("GET /api/admin/tls"));
    await screen.findByText("Version");
    expect(screen.queryByText(/The server's certificate/)).not.toBeInTheDocument();
  });

  it("warns when an automatic certificate's renewal is late (review R4)", async () => {
    // Let's Encrypt, 45 days: renewal was due 5 days ago, 10 days are left.
    await overview(null, ADMIN, automatic(35 * DAY, 10 * DAY, -5 * DAY));
    const alert = await screen.findByText(/The server's certificate expires in 10 days/);
    expect(alert.closest(".MuiAlert-root")).toHaveClass("MuiAlert-colorWarning");
    expect(alert.closest(".MuiAlert-root")).toHaveTextContent("Automatic renewal should have replaced it by now: see what went wrong.");
  });

  it("shows an error when less than a tenth of an automatic certificate's lifetime is left (review R4)", async () => {
    await overview(null, ADMIN, automatic(20 * HOUR, 2 * HOUR, -4 * HOUR));
    expect((await screen.findByText(/The server's certificate expires in 1 day/)).closest(".MuiAlert-root")).toHaveClass("MuiAlert-colorError");
  });

  it("reads the state again before calling a renewal late (CodeRabbit 4897626121)", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
    let release: (() => void) | null = null;
    let reads = 0;
    const view = renderApp({
      signedInAs: ADMIN,
      path: "/",
      intercept: (url) => {
        if (url !== "/api/admin/tls" || ++reads < 2) return null;
        // Hold the second read: until it answers, the page only has the old state.
        return new Promise<Response>((resolve) => {
          release = () => void view.server.handle(url, {}).then((answer) => resolve(answer!));
        }) as unknown as Response;
      },
    });
    // Due for renewal in a minute.
    automatic(30 * DAY, 15 * DAY, 60_000)(view.server);
    await screen.findByText("Version");
    await waitFor(() => expect(reads).toBe(1));
    // The server renews meanwhile; the page still holds the old state.
    automatic(0, 90 * DAY, 60 * DAY)(view.server);
    await act(async () => {
      vi.advanceTimersByTime(3 * 60_000);
    });
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.queryByText(/The server's certificate/)).not.toBeInTheDocument();
    release!();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/The server's certificate/)).not.toBeInTheDocument();
  });

  it("calls a renewal late once a read after it was due still shows it", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
    const view = renderApp({ signedInAs: ADMIN, path: "/" });
    automatic(30 * DAY, 15 * DAY, 60_000)(view.server);
    await screen.findByText("Version");
    await waitFor(() => expect(view.requests()).toContain("GET /api/admin/tls"));
    await act(async () => {
      vi.advanceTimersByTime(3 * 60_000);
    });
    expect(await screen.findByText(/Automatic renewal should have replaced it by now/)).toBeInTheDocument();
    expect(view.requests().filter((request) => request === "GET /api/admin/tls")).toHaveLength(2);
  });

  it("doesn't ask a domain admin", async () => {
    const { requests } = await overview(3, DOMAIN_ADMIN);
    await screen.findByText("Version");
    expect(requests().some((request) => request.includes("/api/admin/tls"))).toBe(false);
    expect(screen.queryByText(/The server's certificate/)).not.toBeInTheDocument();
  });
});

describe("certificate mock", () => {
  const put = (server: MockAdminServer, body: Record<string, unknown>) =>
    server.handle("/api/admin/tls/acme", {
      method: "PUT",
      headers: CSRF,
      body: JSON.stringify({ challenge: "tls-alpn-01", keyType: "ecdsa-p256", names: [], agreeTerms: true, contact: null, eab: null, ...body }),
    });
  const epochOf = async (server: MockAdminServer) => ((await (await server.handle("/api/admin/tls", {}))!.json()) as { settingsEpoch: number }).settingsEpoch;

  it("moves the settings epoch when an EAB key is replaced, and not for a no-op (CodeRabbit 4935058101)", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    const directory = "https://acme.example.net/directory";
    expect((await put(server, { directory, expectedEpoch: await epochOf(server), eab: { keyId: "k1", hmacKey: "aG1hYw" } }))?.status).toBe(200);
    const first = await epochOf(server);
    expect((await put(server, { directory, expectedEpoch: first, eab: { keyId: "k2", hmacKey: "aG1hYw" } }))?.status).toBe(200);
    const second = await epochOf(server);
    expect(second).not.toBe(first);
    // Another administrator still holding the first epoch is refused.
    expect((await put(server, { directory, expectedEpoch: first, eab: { keyId: "k3", hmacKey: "aG1hYw" } }))?.status).toBe(409);
    // The same settings again, without a key: nothing changes.
    expect((await put(server, { directory, expectedEpoch: second }))?.status).toBe(200);
    expect(await epochOf(server)).toBe(second);
  });

  it("doesn't report one directory's EAB key as stored for another (CodeRabbit 4935058127)", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    await put(server, { directory: "https://a.example.net/directory", eab: { keyId: "k1", hmacKey: "aG1hYw" } });
    expect(server.tls.acme!.eab).toBe(true);
    await put(server, { directory: "https://b.example.net/directory" });
    expect(server.tls.acme!.eab).toBe(false);
  });

  it("gives every staged key its own TLSA record, so a stale discard can't remove the next one (CodeRabbit 4935058112)", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    const call = (method: string, path: string, body: unknown) =>
      server.handle(path, { method, headers: CSRF, body: JSON.stringify(body) }).then(async (answer) => ({ status: answer!.status, body: (await answer!.json()) as { code?: string } }));
    await call("POST", "/api/admin/tls/key/next", {});
    const first = server.tls.keys.next!.tlsa;
    expect((await call("DELETE", "/api/admin/tls/key/next", { tlsa: first })).status).toBe(200);
    await call("POST", "/api/admin/tls/key/next", {});
    const second = server.tls.keys.next!.tlsa;
    expect(second).not.toBe(first);
    const stale = await call("DELETE", "/api/admin/tls/key/next", { tlsa: first });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("tls.key_changed");
    expect(server.tls.keys.next!.tlsa).toBe(second);
    // Staging again while a key waits keeps that key.
    await call("POST", "/api/admin/tls/key/next", {});
    expect(server.tls.keys.next!.tlsa).toBe(second);
  });

  it("starts an accepted renewal once the backoff is over (CodeRabbit 4897626119)", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    server.tls.failed("acme.validation", null, []);
    server.tls.acme!.nextAttempt = new Date(Date.now() - 1000).toISOString();
    expect((await server.handle("/api/admin/tls/acme/renew", { method: "POST", headers: CSRF, body: "{}" }))?.status).toBe(200);
    const state = (await (await server.handle("/api/admin/tls", {}))!.json()) as { acme: { phase: string } };
    expect(state.acme.phase).toBe("ordering");
  });
});

describe("certificate API client", () => {
  it("checks many names in batches the server accepts, and merges the answers (review D3)", async () => {
    const server = new MockAdminServer();
    server.signInAs(ADMIN);
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => server.handle(String(input), init).then((answer) => answer ?? new Response(null, { status: 404 })));
    const names = Array.from({ length: 30 }, (_, index) => ["autoconfig", "autodiscover", "mta-sts", "openpgpkey"].map((label) => `${label}.d${index}.example.org`)).flat();
    const answer = await tlsApi.preflight(names);
    expect(answer.results.map((result) => result.name)).toEqual(names);
    expect(answer.hostnameAddresses).toEqual(["192.0.2.10", "2001:db8::10"]);
  });
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

describe("review round 3, UI", () => {
  it("R3-C: a second DNS check ticks the names that point here now, while nothing was ticked by hand", async () => {
    let checks = 0;
    const pointing = [["autoconfig.example.org"], ["autoconfig.example.org", "autodiscover.example.org"]];
    const { user } = await open(
      (server) => server.tls.selfSigned(),
      (url, init) => {
        if (!url.endsWith("/api/admin/tls/preflight")) return null;
        const ok = pointing[Math.min(checks++, 1)]!;
        const names = (JSON.parse(String(init.body)) as { names: string[] }).names;
        return json({
          results: names.map((name) => (ok.includes(name) ? { name, status: "ok", addresses: ["192.0.2.10"] } : { name, status: "dns.missing", addresses: [] })),
          hostnameAddresses: ["192.0.2.10"],
        });
      },
    );
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    const exampleOrg = () => within(form).getByRole("group", { name: "example.org" });
    await user.click(within(form).getByRole("button", { name: "Check DNS" }));
    await waitFor(() => expect(within(exampleOrg()).getByRole("checkbox", { name: "autoconfig.example.org" })).toBeChecked());
    expect(within(exampleOrg()).getByRole("checkbox", { name: "autodiscover.example.org" })).not.toBeChecked();
    // The administrator fixes DNS for autodiscover and checks again, without ticking anything by hand.
    await user.click(within(form).getByRole("button", { name: "Check DNS" }));
    await waitFor(() => expect(checks).toBe(2));
    await waitFor(() => expect(within(exampleOrg()).getByText("autodiscover.example.org").closest("div")!.parentElement!).toHaveTextContent("Points here"));
    expect(within(exampleOrg()).getByRole("checkbox", { name: "autodiscover.example.org" })).toBeChecked();
  });

  it("R3-D: the discard confirmed in the dialog names the key shown when it was opened, not one a poll brought in", async () => {
    const slow = timing.slowPollMs;
    timing.slowPollMs = 50;
    const other = `3 1 1 ${"ab".repeat(32)}`;
    try {
      let held: MockAdminServer | null = null;
      const { user, server, fetchMock } = await open((s) => (held = s), (url, init) => {
        if (url !== "/api/admin/tls" || (init.method ?? "GET") !== "GET" || !held) return null;
        const server = held;
        // Keep the staged key waiting for DNS, so the page keeps polling.
        return (async () => {
          const answer = await server.handle(url, init);
          const body = (await answer!.json()) as { keys: { next: { switchAllowedAt: string | null } | null } };
          if (body.keys.next) body.keys.next.switchAllowedAt = null;
          return json(body);
        })() as unknown as Response;
      });
      const rotation = region("Key rotation");
      await user.click(within(rotation).getByRole("button", { name: "Make a new key" }));
      await within(rotation).findAllByText(TLSA_NEXT);
      await user.click(within(rotation).getByRole("button", { name: "Discard the new key" }));
      const dialog = await screen.findByRole("dialog", { name: "Discard the new key?" });
      // Another administrator discards that key and stages another one; the page's poll brings it in.
      server.tls.keys.next = { ...server.tls.keys.next!, tlsa: other };
      await waitFor(() => expect(screen.getAllByText(other).length).toBeGreaterThan(0));
      await user.click(within(dialog).getByRole("button", { name: "Discard key" }));
      await waitFor(() => expect(lastBody(fetchMock, "DELETE", "/api/admin/tls/key/next")).toBeDefined());
      expect(lastBody(fetchMock, "DELETE", "/api/admin/tls/key/next")).toEqual({ tlsa: TLSA_NEXT });
    } finally {
      timing.slowPollMs = slow;
    }
  });

});

describe("review round 3, overview", () => {
  const NOW = Date.parse("2026-12-11T12:00:00Z");
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  const automatic = (age: number, left: number, renewIn: number) => (server: MockAdminServer) => {
    const iso = (time: number) => new Date(time).toISOString();
    Object.assign(server.tls.certificate!, { notBefore: iso(NOW - age), notAfter: iso(NOW + left) });
    server.tls.acme!.renewAt = iso(NOW + renewIn);
  };

  it("R3-G: doesn't call a renewal late when the read after it was due failed (only the old snapshot is known)", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
    let reads = 0;
    const view = renderApp({
      signedInAs: ADMIN,
      path: "/",
      intercept: (url) => (url === "/api/admin/tls" && ++reads >= 2 ? problem(503, "server.unavailable") : null),
    });
    automatic(30 * DAY, 15 * DAY, 60_000)(view.server);
    await screen.findByText("Version");
    await waitFor(() => expect(reads).toBe(1));
    // The server renews on time; the page can't read it.
    automatic(0, 90 * DAY, 60 * DAY)(view.server);
    await act(async () => {
      vi.advanceTimersByTime(3 * 60_000);
    });
    await waitFor(() => expect(reads).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByText(/Automatic renewal should have replaced it by now/)).not.toBeInTheDocument();
  });
});

describe("review round 3, guards found by the mutation check", () => {
  const settings = () => within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
  const refresh = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(refreshButton());
    await waitFor(() => expect(refreshButton()).toBeEnabled());
  };

  it("binds a terms tick to the directory it was given for", async () => {
    const { user } = await open((server) => server.tls.selfSigned());
    const form = settings();
    await user.click(within(form).getByRole("radio", { name: /Another ACME authority/ }));
    await fill(user, within(form).getByLabelText("Directory address"), "https://a.example.net/directory");
    const terms = () => within(form).getByRole("checkbox", { name: "I accept the terms of service of this certificate authority" });
    await user.click(terms());
    expect(terms()).toBeChecked();
    await fill(user, within(form).getByLabelText("Directory address"), "https://b.example.net/directory");
    expect(terms()).not.toBeChecked();
  });

  it("doesn't carry terms ticked for one authority to another", async () => {
    const { user } = await open((server) => server.tls.selfSigned());
    const form = settings();
    await user.click(within(form).getByRole("radio", { name: /Another ACME authority/ }));
    // Ticked before the address is complete: it goes with the address being typed, not with another authority.
    await user.click(within(form).getByRole("checkbox", { name: "I accept the terms of service of this certificate authority" }));
    await user.click(within(form).getByRole("radio", { name: /^Let's Encrypt\s*Free/ }));
    expect(within(form).getByRole("checkbox", { name: "I accept Let's Encrypt's subscriber agreement" })).not.toBeChecked();
  });

  it("refuses to save more names than a certificate holds", async () => {
    const { user, server, requests } = await open();
    for (let index = 0; index < 50; index += 1) {
      await server.handle("/api/admin/domains", { method: "POST", headers: CSRF, body: JSON.stringify({ name: `d${index}.example.net` }) });
    }
    server.tls.acme!.names = Array.from({ length: 50 }, (_, index) => [`autoconfig.d${index}.example.net`, `autodiscover.d${index}.example.net`]).flat();
    await refresh(user);
    const form = settings();
    const sent = requests().length;
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await within(form).findByText("Too many names: a certificate holds at most 99 besides the host name. Untick some.")).toBeInTheDocument();
    expect(requests().slice(sent).some((request) => request.startsWith("PUT"))).toBe(false);
  });

  it("drops a file read error that comes after a newer edit", async () => {
    const { user } = await open();
    const form = within(region("Upload a certificate")).getByRole("form", { name: "Upload a certificate" });
    let fail: (error: Error) => void = () => {};
    const slow = new File(["x"], "old.pem", { type: "text/plain" });
    Object.defineProperty(slow, "text", { value: () => new Promise<string>((_resolve, reject) => (fail = reject)) });
    await user.upload(form.querySelectorAll<HTMLInputElement>('input[type="file"]')[0]!, slow);
    await fill(user, within(form).getByLabelText("Certificate chain (PEM)"), "-----BEGIN CERTIFICATE-----\ntyped\n-----END CERTIFICATE-----");
    fail(new Error("gone"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(within(form).queryByText("The file couldn't be read.")).not.toBeInTheDocument();
  });

  it("shows no TLSA value for a certificate the server couldn't read (empty)", async () => {
    await open((server) => (server.tls.certificate!.tlsa = ""));
    expect(within(region("Served certificate")).getByText("The server can't tell this key's TLSA record yet. Reload the page later.")).toBeInTheDocument();
  });
});

describe("review 4: the form edits a snapshot of the settings", () => {
  const settings = () => within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
  const refresh = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(refreshButton());
    await waitFor(() => expect(refreshButton()).toBeEnabled());
  };

  it("follows the server's settings while nothing is edited", async () => {
    const { user, server } = await open();
    const form = settings();
    server.tls.acme!.contact = "mailto:hostmaster@rustpost.test";
    await refresh(user);
    expect(within(form).getByLabelText("Contact address (optional)")).toHaveValue("hostmaster@rustpost.test");
  });

  it("keeps editing its snapshot, and the server refuses settings changed meanwhile (review 4 D1, tls.settings_changed)", async () => {
    const { user, server, fetchMock } = await open((server) => (server.tls.acme!.directory = "https://a.example.net/directory"));
    const form = settings();
    await fill(user, within(form).getByLabelText("Directory address"), "https://b.example.net/directory");
    // Another administrator goes back to Let's Encrypt; the page reads it, the form keeps the address typed.
    server.tls.acme!.directory = LETS_ENCRYPT;
    await refresh(user);
    expect(within(form).getByLabelText("Directory address")).toHaveValue("https://b.example.net/directory");
    await user.click(within(form).getByRole("checkbox", { name: "I accept the terms of service of this certificate authority" }));
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    const alert = await within(form).findByRole("alert");
    expect(alert).toHaveTextContent("Another administrator changed these settings while you edited them, so nothing was saved.");
    expect(alert).toHaveTextContent(`Saved now: directory ${LETS_ENCRYPT}, contact postmaster@rustpost.test`);
    expect(lastBody(fetchMock, "PUT", "/api/admin/tls/acme")).toMatchObject({ directory: "https://b.example.net/directory" });
    expect(server.tls.acme!.directory).toBe(LETS_ENCRYPT);
    await user.click(within(alert).getByRole("button", { name: "Discard my changes" }));
    expect(within(form).getByRole("radio", { name: /^Let's Encrypt\s*Free/ })).toBeChecked();
    expect(within(form).queryByLabelText("Directory address")).not.toBeInTheDocument();
  });

  it("keeps the edits over the settings saved now, and saves them after a review", async () => {
    const { user, server, fetchMock } = await open();
    const form = settings();
    await fill(user, within(form).getByLabelText("Contact address (optional)"), "mine@rustpost.test");
    server.tls.acme!.directory = LETS_ENCRYPT_STAGING;
    await refresh(user);
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    const alert = await within(form).findByRole("alert");
    await user.click(within(alert).getByRole("button", { name: "Keep editing" }));
    expect(within(form).getByText("Your changes are kept over the settings saved now. Review them, then save again.")).toBeInTheDocument();
    expect(within(form).getByRole("radio", { name: /Let's Encrypt staging/ })).toBeChecked();
    expect(within(form).getByLabelText("Contact address (optional)")).toHaveValue("mine@rustpost.test");
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Saved. The server applies the new settings now.")).toBeInTheDocument();
    expect(lastBody(fetchMock, "PUT", "/api/admin/tls/acme")).toMatchObject({ directory: LETS_ENCRYPT_STAGING, contact: "mine@rustpost.test" });
    expect(server.tls.acme!.contact).toBe("mailto:mine@rustpost.test");
  });

  it("clears EAB values and a terms tick whenever the directory changes (review 4 D2, D3)", async () => {
    const { user, server } = await open();
    const form = settings();
    await user.click(within(form).getByRole("radio", { name: /Another ACME authority/ }));
    const terms = () => within(form).getByRole("checkbox", { name: "I accept the terms of service of this certificate authority" });
    await user.click(terms());
    await fill(user, within(form).getByLabelText("EAB key ID"), "kid-mine");
    await fill(user, within(form).getByLabelText("EAB HMAC key"), "aG1hYw");
    // Another administrator saves another authority: the form keeps its own (empty) address.
    server.tls.acme!.directory = "https://theirs.example.net/directory";
    await refresh(user);
    expect(within(form).getByLabelText("Directory address")).toHaveValue("");
    expect(within(form).getByLabelText("EAB key ID")).toHaveValue("kid-mine");
    // Typing an address is another directory: what was given for the empty one doesn't carry over.
    await fill(user, within(form).getByLabelText("Directory address"), "https://a.example.net/directory");
    expect(terms()).not.toBeChecked();
    expect(within(form).getByLabelText("EAB key ID")).toHaveValue("");
    await user.click(terms());
    await fill(user, within(form).getByLabelText("EAB key ID"), "kid-a");
    await fill(user, within(form).getByLabelText("Directory address"), "https://b.example.net/directory");
    expect(terms()).not.toBeChecked();
    expect(within(form).getByLabelText("EAB key ID")).toHaveValue("");
  });

  it("saves again without a refusal once its own lost save has landed (review R3-E)", async () => {
    let lose = true;
    const { user, server } = await open(undefined, (url, init) => {
      if (!lose || !url.endsWith("/api/admin/tls/acme") || init.method !== "PUT") return null;
      lose = false;
      // The server stores the settings; the answer is lost on the way back.
      return (async () => {
        await server.handle(url, init);
        return problem(502, "server.unavailable");
      })() as unknown as Response;
    });
    const form = settings();
    await fill(user, within(form).getByLabelText("Contact address (optional)"), "mine@rustpost.test");
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(server.tls.acme!.contact).toBe("mailto:mine@rustpost.test"));
    await refresh(user);
    // The state confirms that save: its failure is no failure any more (CodeRabbit 4935058026).
    await waitFor(() => expect(within(form).queryByRole("alert")).not.toBeInTheDocument());
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Saved. The server applies the new settings now.")).toBeInTheDocument();
    expect(within(form).queryByText(/Another administrator changed these settings/)).not.toBeInTheDocument();
  });

  it("keeps a name unticked by hand after a DNS check ticked it, at the next check (review 4 M1)", async () => {
    const view = renderApp({
      signedInAs: ADMIN,
      path: "/certificates",
      intercept: (url, init) => {
        if (!url.endsWith("/api/admin/tls/preflight")) return null;
        const names = (JSON.parse(String(init.body)) as { names: string[] }).names;
        return json({ results: names.map((name) => ({ name, status: "ok", addresses: ["192.0.2.10"] })), hostnameAddresses: ["192.0.2.10"] });
      },
    });
    view.server.tls.selfSigned();
    const { user } = view;
    await screen.findByRole("heading", { name: "Certificates", level: 1 });
    await waitFor(() => expect(view.requests()).toContain("GET /api/admin/tls"));
    await within(await screen.findByRole("region", { name: "Served certificate" })).findByText("Names");
    const form = settings();
    const box = () => within(within(form).getByRole("group", { name: "example.org" })).getByRole("checkbox", { name: "autoconfig.example.org" });
    await user.click(within(form).getByRole("button", { name: "Check DNS" }));
    await waitFor(() => expect(box()).toBeChecked());
    await user.click(box());
    await user.click(within(form).getByRole("button", { name: "Check DNS" }));
    await waitFor(() => expect(within(form).getByRole("button", { name: "Check DNS" })).toBeEnabled());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(box()).not.toBeChecked();
  });

  it("closes the discard dialog when the key changed meanwhile, and says so (review 4 L2)", async () => {
    const other = `3 1 1 ${"ab".repeat(32)}`;
    const { user, server } = await open();
    const rotation = region("Key rotation");
    await user.click(within(rotation).getByRole("button", { name: "Make a new key" }));
    await within(rotation).findAllByText(TLSA_NEXT);
    await user.click(within(rotation).getByRole("button", { name: "Discard the new key" }));
    const dialog = await screen.findByRole("dialog", { name: "Discard the new key?" });
    // The dialog names the key it asks about.
    expect(within(dialog).getByText(TLSA_NEXT)).toBeInTheDocument();
    server.tls.keys.next = { ...server.tls.keys.next!, tlsa: other };
    await user.click(within(dialog).getByRole("button", { name: "Discard key" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await within(rotation).findByRole("alert")).toHaveTextContent("The new key changed meanwhile");
    expect(await within(rotation).findByText(other)).toBeInTheDocument();
  });

  it("names RSA 3072 keys", async () => {
    await open((server) => (server.tls.certificate!.keyType = "rsa-3072"));
    expect(within(region("Served certificate")).getByText("RSA 3072")).toBeInTheDocument();
  });

  it("explains tls.dane_key_change in plain words", () => {
    expect(PROBLEM_MESSAGES["tls.dane_key_change"]!.message).toBe(
      "No published TLSA record accepts this certificate. DANE senders may defer mail until the records are updated.",
    );
  });
});

describe("review 4: the overview", () => {
  it("tries again after a failed read once the renewal is due, and then calls it late (review 4 L1)", async () => {
    const NOW = Date.parse("2026-12-11T12:00:00Z");
    const DAY = 86_400_000;
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
    let reads = 0;
    const view = renderApp({
      signedInAs: ADMIN,
      path: "/",
      intercept: (url) => (url === "/api/admin/tls" && ++reads === 2 ? problem(503, "server.unavailable") : null),
    });
    const iso = (time: number) => new Date(time).toISOString();
    Object.assign(view.server.tls.certificate!, { notBefore: iso(NOW - 60 * DAY), notAfter: iso(NOW + 30 * DAY) });
    view.server.tls.acme!.renewAt = iso(NOW + 60_000);
    await screen.findByText("Version");
    await waitFor(() => expect(reads).toBe(1));
    await act(async () => {
      vi.advanceTimersByTime(3 * 60_000);
    });
    await waitFor(() => expect(reads).toBe(2));
    for (let minute = 0; minute < 10; minute += 1) {
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
    }
    await waitFor(() => expect(reads).toBeGreaterThan(2));
    expect(await screen.findByText(/Automatic renewal should have replaced it by now/)).toBeInTheDocument();
  });
});

describe("CodeRabbit follow-ups", () => {
  it("drops EAB values and a terms tick for good when the directory changes, also A → B → A (CodeRabbit 4935132401)", async () => {
    const { user } = await open((server) => server.tls.selfSigned());
    const form = within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
    await user.click(within(form).getByRole("radio", { name: /Another ACME authority/ }));
    await fill(user, within(form).getByLabelText("Directory address"), "https://a.example.net/directory");
    const terms = () => within(form).getByRole("checkbox", { name: "I accept the terms of service of this certificate authority" });
    await user.click(terms());
    await fill(user, within(form).getByLabelText("EAB key ID"), "kid-a");
    await fill(user, within(form).getByLabelText("EAB HMAC key"), "aG1hYw");
    await fill(user, within(form).getByLabelText("Directory address"), "https://b.example.net/directory");
    await fill(user, within(form).getByLabelText("Directory address"), "https://a.example.net/directory");
    expect(terms()).not.toBeChecked();
    expect(within(form).getByLabelText("EAB key ID")).toHaveValue("");
    expect(within(form).getByLabelText("EAB HMAC key")).toHaveValue("");
  });
});

describe("CodeRabbit follow-ups: kept edits over newer settings", () => {
  const settings = () => within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
  const refusedThenKeep = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(refreshButton());
    await waitFor(() => expect(refreshButton()).toBeEnabled());
    await user.click(within(settings()).getByRole("button", { name: /^(Save settings|Use automatic certificates)$/ }));
    const alert = await within(settings()).findByRole("alert");
    await user.click(within(alert).getByRole("button", { name: "Keep editing" }));
  };

  it("doesn't show an EAB key typed for one directory under the directory saved meanwhile", async () => {
    const { user, server } = await open((server) => (server.tls.acme!.directory = "https://a.example.net/directory"));
    const form = settings();
    await fill(user, within(form).getByLabelText("EAB key ID"), "kid-a");
    await fill(user, within(form).getByLabelText("EAB HMAC key"), "aG1hYw");
    server.tls.acme!.directory = "https://b.example.net/directory";
    await refusedThenKeep(user);
    expect(within(form).getByLabelText("Directory address")).toHaveValue("https://b.example.net/directory");
    expect(within(form).getByLabelText("EAB key ID")).toHaveValue("");
  });

  it("doesn't carry a terms tick given for one directory to the one the form shows after Keep editing", async () => {
    const { user, server } = await open((server) => (server.tls.acme!.directory = "https://a.example.net/directory"));
    const form = settings();
    const terms = () => within(form).getByRole("checkbox", { name: /^I accept/ });
    await user.click(terms());
    await user.click(terms());
    await fill(user, within(form).getByLabelText("Contact address (optional)"), "mine@rustpost.test");
    // Another administrator uploads a certificate: no ACME settings any more.
    server.tls.source = "uploaded";
    server.tls.acme = null;
    await refusedThenKeep(user);
    expect(within(form).getByRole("radio", { name: /^Let's Encrypt\s*Free/ })).toBeChecked();
    expect(terms()).not.toBeChecked();
  });
});

describe("CodeRabbit round 3: the overview", () => {
  it("tries a failed first read again, and then shows the alert (CodeRabbit 4936114391)", async () => {
    const NOW = Date.parse("2026-12-11T12:00:00Z");
    const DAY = 86_400_000;
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
    let reads = 0;
    const view = renderApp({
      signedInAs: ADMIN,
      path: "/",
      intercept: (url) => (url === "/api/admin/tls" && ++reads === 1 ? problem(503, "server.unavailable") : null),
    });
    view.server.tls.managedByFile();
    view.server.tls.certificate!.notAfter = new Date(NOW + 10 * DAY).toISOString();
    await screen.findByText("Version");
    await waitFor(() => expect(reads).toBe(1));
    // Not at once: the wait starts at the failure.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reads).toBe(1);
    for (let minute = 0; minute < 3; minute += 1) {
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
    }
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    expect(await screen.findByText(/The server's certificate expires in 10 days/)).toBeInTheDocument();
  });
});

describe("CodeRabbit follow-ups: the overview", () => {
  const NOW = Date.parse("2026-12-11T12:00:00Z");
  const DAY = 86_400_000;
  const iso = (time: number) => new Date(time).toISOString();
  const minutes = async (count: number) => {
    for (let minute = 0; minute < count; minute += 1) {
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
    }
  };

  it("reads again while a warning shows, so a renewal that succeeds later clears it (CodeRabbit 4935080497 a)", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
    const view = renderApp({ signedInAs: ADMIN, path: "/" });
    // Renewal was due an hour ago and hasn't happened.
    Object.assign(view.server.tls.certificate!, { notBefore: iso(NOW - 60 * DAY), notAfter: iso(NOW + 30 * DAY) });
    view.server.tls.acme!.renewAt = iso(NOW - 3_600_000);
    expect(await screen.findByText(/Automatic renewal should have replaced it by now/)).toBeInTheDocument();
    // It succeeds now; the page reads again within a few minutes and the warning goes.
    Object.assign(view.server.tls.certificate!, { notBefore: iso(NOW), notAfter: iso(NOW + 90 * DAY) });
    view.server.tls.acme!.renewAt = iso(NOW + 60 * DAY);
    await minutes(6);
    await waitFor(() => expect(screen.queryByText(/Automatic renewal should have replaced it by now/)).not.toBeInTheDocument());
  });

  it("shows no error from a state only a failed read could have confirmed, and says it is old (CodeRabbit 4935080497 b)", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
    let reads = 0;
    const view = renderApp({
      signedInAs: ADMIN,
      path: "/",
      intercept: (url) => (url === "/api/admin/tls" && ++reads >= 2 ? problem(503, "server.unavailable") : null),
    });
    // A certificate from files: a warning now, an error from two minutes on (7 days left).
    view.server.tls.managedByFile();
    view.server.tls.certificate!.notAfter = iso(NOW + 7 * DAY + 120_000);
    const warning = await screen.findByText(/The server's certificate expires in 8 days/);
    expect(warning.closest(".MuiAlert-root")).toHaveClass("MuiAlert-colorWarning");
    await minutes(4);
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(2));
    const alert = (await screen.findByText(/The latest check of the certificate failed/)).closest<HTMLElement>(".MuiAlert-root")!;
    expect(alert).toHaveClass("MuiAlert-colorWarning");
    expect(document.querySelector(".MuiAlert-colorError")).toBeNull();
  });
});

describe("CodeRabbit round 3", () => {
  it("lets the upload go again when a pending read is replaced by typing, or fails", async () => {
    const { user } = await open();
    const form = within(region("Upload a certificate")).getByRole("form", { name: "Upload a certificate" });
    await fill(user, within(form).getByLabelText("Private key (PEM)"), "-----BEGIN PRIVATE KEY-----\nSAME\n-----END PRIVATE KEY-----");
    const slow = () => {
      const file = new File(["x"], "b.pem", { type: "text/plain" });
      const control: { fail: (error: Error) => void } = { fail: () => {} };
      Object.defineProperty(file, "text", { value: () => new Promise<string>((_resolve, reject) => (control.fail = reject)) });
      return { file, control };
    };
    const input = () => form.querySelectorAll<HTMLInputElement>('input[type="file"]')[0]!;
    const upload = () => within(form).getByRole("button", { name: "Upload certificate" });
    const first = slow();
    await user.upload(input(), first.file);
    expect(upload()).toBeDisabled();
    await fill(user, within(form).getByLabelText("Certificate chain (PEM)"), "-----BEGIN CERTIFICATE-----\ntyped\n-----END CERTIFICATE-----");
    expect(upload()).toBeEnabled();
    const second = slow();
    await user.upload(input(), second.file);
    expect(upload()).toBeDisabled();
    second.control.fail(new Error("gone"));
    await waitFor(() => expect(upload()).toBeEnabled());
    expect(within(form).getByText("The file couldn't be read.")).toBeInTheDocument();
  });

  it("doesn't upload while a file is still being read (CodeRabbit 4935058075)", async () => {
    const { user, requests } = await open();
    const form = within(region("Upload a certificate")).getByRole("form", { name: "Upload a certificate" });
    await fill(user, within(form).getByLabelText("Certificate chain (PEM)"), "-----BEGIN CERTIFICATE-----\nA\n-----END CERTIFICATE-----");
    await fill(user, within(form).getByLabelText("Private key (PEM)"), "-----BEGIN PRIVATE KEY-----\nSAME\n-----END PRIVATE KEY-----");
    let finish: (text: string) => void = () => {};
    const slow = new File(["x"], "b.pem", { type: "text/plain" });
    Object.defineProperty(slow, "text", { value: () => new Promise<string>((resolve) => (finish = resolve)) });
    await user.upload(form.querySelectorAll<HTMLInputElement>('input[type="file"]')[0]!, slow);
    expect(within(form).getByRole("button", { name: "Upload certificate" })).toBeDisabled();
    const sent = requests().length;
    // Submitting anyway (Enter) sends nothing either.
    fireEvent.submit(form);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests().slice(sent).some((request) => request.startsWith("PUT"))).toBe(false);
    finish("-----BEGIN CERTIFICATE-----\nB\n-----END CERTIFICATE-----");
    await waitFor(() => expect(within(form).getByRole("button", { name: "Upload certificate" })).toBeEnabled());
    expect(within(form).getByLabelText("Certificate chain (PEM)")).toHaveValue("-----BEGIN CERTIFICATE-----\nB\n-----END CERTIFICATE-----");
  });

  const settings = () => within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
  const refresh = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(refreshButton());
    await waitFor(() => expect(refreshButton()).toBeEnabled());
  };

  it("keeps an unsent EAB key when another administrator saves the same other values (CodeRabbit 4935057989)", async () => {
    const { user, server } = await open((server) => (server.tls.acme!.directory = "https://a.example.net/directory"));
    const form = settings();
    await fill(user, within(form).getByLabelText("EAB key ID"), "kid-new");
    await fill(user, within(form).getByLabelText("EAB HMAC key"), "aG1hYw");
    await fill(user, within(form).getByLabelText("Contact address (optional)"), "theirs@rustpost.test");
    server.tls.acme!.contact = "mailto:theirs@rustpost.test";
    await refresh(user);
    expect(within(form).getByLabelText("EAB key ID")).toHaveValue("kid-new");
  });

  it("doesn't take a lost save with an EAB key as stored because the other values match (CodeRabbit 4935057989)", async () => {
    let lose = true;
    const { user, server } = await open(
      (server) => (server.tls.acme!.directory = "https://a.example.net/directory"),
      (url, init) => {
        if (!lose || !url.endsWith("/api/admin/tls/acme") || init.method !== "PUT") return null;
        lose = false;
        return (async () => {
          await server.handle(url, init);
          return problem(502, "server.unavailable");
        })() as unknown as Response;
      },
    );
    const form = settings();
    await fill(user, within(form).getByLabelText("EAB key ID"), "kid-new");
    await fill(user, within(form).getByLabelText("EAB HMAC key"), "aG1hYw");
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("The server had a problem.");
    await refresh(user);
    // The state can't show which key is stored: the edit and its failure stay.
    expect(within(form).getByLabelText("EAB key ID")).toHaveValue("kid-new");
    expect(within(form).getByRole("alert")).toHaveTextContent("The server had a problem.");
  });

  it("offers Keep editing only once the settings saved now were read; a failed read can be tried again (CodeRabbit 4935058017)", async () => {
    let failReads = false;
    const { user, server } = await open(undefined, (url, init) =>
      failReads && url === "/api/admin/tls" && (init.method ?? "GET") === "GET" ? problem(503, "server.error") : null,
    );
    const form = settings();
    await fill(user, within(form).getByLabelText("Contact address (optional)"), "mine@rustpost.test");
    server.tls.acme!.directory = LETS_ENCRYPT_STAGING;
    failReads = true;
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    const alert = await within(form).findByText(/the settings saved now couldn't be read/);
    const box = alert.closest<HTMLElement>(".MuiAlert-root")!;
    expect(within(box).queryByRole("button", { name: "Keep editing" })).not.toBeInTheDocument();
    failReads = false;
    await user.click(within(box).getByRole("button", { name: "Try again" }));
    await user.click(await within(box).findByRole("button", { name: "Keep editing" }));
    expect(within(form).getByRole("radio", { name: /Let's Encrypt staging/ })).toBeChecked();
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Saved. The server applies the new settings now.")).toBeInTheDocument();
  });
});

describe("server f21170a", () => {
  it("explains tls.dns_failed when staging a key, with nothing staged", async () => {
    const { user, server } = await open((server) => (server.tls.dnsFails = true));
    const rotation = region("Key rotation");
    await user.click(within(rotation).getByRole("button", { name: "Make a new key" }));
    expect(await within(rotation).findByRole("alert")).toHaveTextContent("Couldn't look up the TLSA records; nothing was staged. Try again.");
    expect(server.tls.keys.next).toBeNull();
  });

  it("asks before a reissue with the same key when a TLSA record pins the certificate", async () => {
    const { user, fetchMock } = await open((server) => (server.tls.pinsCertificate = true));
    const form = within(region("Upload a certificate")).getByRole("form", { name: "Upload a certificate" });
    await fill(user, within(form).getByLabelText("Certificate chain (PEM)"), "-----BEGIN CERTIFICATE-----\nreissued\n-----END CERTIFICATE-----");
    await fill(user, within(form).getByLabelText("Private key (PEM)"), "-----BEGIN PRIVATE KEY-----\nSAME\n-----END PRIVATE KEY-----");
    await user.click(within(form).getByRole("button", { name: "Upload certificate" }));
    const dialog = await screen.findByRole("dialog", { name: "Use a certificate no TLSA record accepts?" });
    expect(dialog).toHaveTextContent("DANE senders may defer mail until the records are updated.");
    expect(dialog).not.toHaveTextContent(/different key|don't name this certificate's key/);
    await user.click(within(dialog).getByRole("button", { name: "Use it anyway" }));
    expect(await screen.findByText("Certificate stored. The section above says when the server presents it.")).toBeInTheDocument();
    expect(lastBody(fetchMock, "PUT", "/api/admin/tls/upload")).toMatchObject({ confirmKeyChange: true });
  });
});

describe("review of 1234df2", () => {
  const settings = () => within(region("Automatic certificate (ACME)")).getByRole("form", { name: "Automatic certificate settings" });
  const refresh = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(refreshButton());
    await waitFor(() => expect(refreshButton()).toBeEnabled());
  };

  it("doesn't clear an upload's failure when a later state confirms a lost ACME save (review D1)", async () => {
    let lose = true;
    let failReads = false;
    const { user, server } = await open(undefined, (url, init) => {
      if (failReads && url === "/api/admin/tls" && (init.method ?? "GET") === "GET") return problem(503, "server.error");
      if (!lose || !url.endsWith("/api/admin/tls/acme") || init.method !== "PUT") return null;
      lose = false;
      return (async () => {
        await server.handle(url, init);
        return problem(502, "server.unavailable");
      })() as unknown as Response;
    });
    const form = settings();
    await fill(user, within(form).getByLabelText("Contact address (optional)"), "mine@rustpost.test");
    failReads = true;
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("The server had a problem.");
    await waitFor(() => expect(server.tls.acme!.contact).toBe("mailto:mine@rustpost.test"));
    failReads = false;
    // The administrator turns to the upload; the server refuses the certificate.
    const upload = within(region("Upload a certificate")).getByRole("form", { name: "Upload a certificate" });
    await fill(user, within(upload).getByLabelText("Certificate chain (PEM)"), "-----BEGIN CERTIFICATE-----\nexpired\n-----END CERTIFICATE-----");
    await fill(user, within(upload).getByLabelText("Private key (PEM)"), "-----BEGIN PRIVATE KEY-----\nSAME\n-----END PRIVATE KEY-----");
    await user.click(within(upload).getByRole("button", { name: "Upload certificate" }));
    expect(await within(upload).findByRole("alert")).toHaveTextContent("The server refused the certificate.");
    // The read after the refusal confirms the lost ACME save.
    await waitFor(() => expect(within(form).queryByRole("alert")).not.toBeInTheDocument());
    // The upload's refusal must still be shown.
    expect(within(upload).getByRole("alert")).toHaveTextContent("The server refused the certificate.");
  });

  it("lets the upload go after a too-large file replaced a pending read (review D2)", async () => {
    const { user } = await open();
    const form = within(region("Upload a certificate")).getByRole("form", { name: "Upload a certificate" });
    await fill(user, within(form).getByLabelText("Private key (PEM)"), "-----BEGIN PRIVATE KEY-----\nSAME\n-----END PRIVATE KEY-----");
    await fill(user, within(form).getByLabelText("Certificate chain (PEM)"), "-----BEGIN CERTIFICATE-----\nA\n-----END CERTIFICATE-----");
    let finish: (text: string) => void = () => {};
    const slow = new File(["x"], "a.pem", { type: "text/plain" });
    Object.defineProperty(slow, "text", { value: () => new Promise<string>((resolve) => (finish = resolve)) });
    const input = () => form.querySelectorAll<HTMLInputElement>('input[type="file"]')[0]!;
    await user.upload(input(), slow);
    const big = new File(["x"], "big.pem", { type: "text/plain" });
    Object.defineProperty(big, "size", { value: 10 * 1024 * 1024 });
    await user.upload(input(), big);
    expect(within(form).getByText("This file is too large to be a PEM file.")).toBeInTheDocument();
    finish("-----BEGIN CERTIFICATE-----\nB\n-----END CERTIFICATE-----");
    await new Promise((resolve) => setTimeout(resolve, 50));
    // No read is on its way any more: the upload can go.
    expect(within(form).getByRole("button", { name: "Upload certificate" })).toBeEnabled();
  });

  it("offers Keep editing only from a state read after the refusal (review D3)", async () => {
    let holdReads = false;
    const held: (() => void)[] = [];
    const { user, server } = await open(undefined, (url, init) => {
      if (!holdReads || url !== "/api/admin/tls" || (init.method ?? "GET") !== "GET") return null;
      return new Promise<Response>((resolve) => held.push(() => void server.handle(url, init).then((r) => resolve(r!)))) as unknown as Response;
    });
    const form = settings();
    await fill(user, within(form).getByLabelText("Contact address (optional)"), "mine@rustpost.test");
    // Another administrator saves (epoch moves); the page reads it.
    server.tls.acme!.directory = LETS_ENCRYPT_STAGING;
    await refresh(user);
    // And saves again before this administrator saves.
    server.tls.acme!.directory = "https://third.example.net/directory";
    holdReads = true;
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    const alert = await within(form).findByText(/Another administrator changed these settings/);
    const box = alert.closest<HTMLElement>(".MuiAlert-root")!;
    // The read after the refusal hasn't answered yet.
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    expect(box).not.toHaveTextContent("staging");
    expect(within(box).queryByRole("button", { name: "Keep editing" })).not.toBeInTheDocument();
  });

  it("keeps edits made after a lost save that the server confirms later (review D5, M3)", async () => {
    let lose = true;
    let pendingSave: (() => Promise<void>) | null = null;
    const { user, server } = await open(undefined, (url, init) => {
      if (!lose || !url.endsWith("/api/admin/tls/acme") || init.method !== "PUT") return null;
      lose = false;
      // Aborted/lost: reaches the server only later.
      pendingSave = async () => void (await server.handle(url, init));
      return problem(502, "server.unavailable");
    });
    const form = settings();
    const contact = () => within(form).getByLabelText("Contact address (optional)");
    await fill(user, contact(), "mine@rustpost.test");
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("The server had a problem.");
    await refresh(user);
    await fill(user, contact(), "later@rustpost.test");
    await pendingSave!();
    await refresh(user);
    expect(contact()).toHaveValue("later@rustpost.test");
  });

  it("doesn't take a lost save as confirmed while the settings' epoch hasn't moved (review M2)", async () => {
    let lose = true;
    const { user } = await open(undefined, (url, init) => {
      if (!lose || !url.endsWith("/api/admin/tls/acme") || init.method !== "PUT") return null;
      lose = false;
      // Lost before it reached the server: nothing changed there.
      return problem(502, "server.unavailable");
    });
    const form = settings();
    const contact = () => within(form).getByLabelText("Contact address (optional)");
    // An edit, then back to the saved value: the form now equals the server's settings.
    await fill(user, contact(), "other@rustpost.test");
    await fill(user, contact(), "postmaster@rustpost.test");
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("The server had a problem.");
    await refresh(user);
    // Same values, same epoch: nothing confirms that save.
    expect(within(form).getByRole("alert")).toHaveTextContent("The server had a problem.");
  });

  it("never takes a refused save as confirmed by a later state with the same values (review M7)", async () => {
    let refuse = true;
    const { user, server } = await open(undefined, (url, init) => {
      if (!refuse || !url.endsWith("/api/admin/tls/acme") || init.method !== "PUT") return null;
      refuse = false;
      return problem(422, "acme.terms");
    });
    const form = settings();
    await fill(user, within(form).getByLabelText("Contact address (optional)"), "mine@rustpost.test");
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("Accept the authority's terms of service to go on.");
    // Another administrator saves exactly those values.
    server.tls.acme!.contact = "mailto:mine@rustpost.test";
    await refresh(user);
    expect(within(form).getByRole("alert")).toHaveTextContent("Accept the authority's terms of service to go on.");
  });
});

describe("review of 1234df2: the overview", () => {
  it("waits a minute after a failed first read, measured from the failure (review D4)", async () => {
    const NOW = Date.parse("2026-12-11T12:00:00Z");
    const DAY = 86_400_000;
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
    let reads = 0;
    let fail: () => void = () => {};
    const view = renderApp({
      signedInAs: ADMIN,
      path: "/",
      intercept: (url) => {
        if (url !== "/api/admin/tls") return null;
        reads += 1;
        if (reads > 1) return null;
        return new Promise<Response>((resolve) => (fail = () => resolve(problem(503, "server.unavailable")))) as unknown as Response;
      },
    });
    view.server.tls.managedByFile();
    view.server.tls.certificate!.notAfter = new Date(NOW + 10 * DAY).toISOString();
    await screen.findByText("Version");
    await waitFor(() => expect(reads).toBe(1));
    // The first read fails 59 s after the page opened.
    await act(async () => {
      vi.advanceTimersByTime(59_000);
    });
    await act(async () => {
      fail();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(reads).toBe(1);
    // One second after the failure.
    await act(async () => {
      vi.advanceTimersByTime(1_000);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(reads).toBe(1);
    // A minute after the failure, it reads again.
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(reads).toBe(2);
  });

  it("times the next try from the failure of the try before, not from the first one (review D4)", async () => {
    const NOW = Date.parse("2026-12-11T12:00:00Z");
    const DAY = 86_400_000;
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
    let reads = 0;
    let fail: () => void = () => {};
    const view = renderApp({
      signedInAs: ADMIN,
      path: "/",
      intercept: (url) => {
        if (url !== "/api/admin/tls") return null;
        reads += 1;
        if (reads === 1) return problem(503, "server.unavailable");
        if (reads > 2) return null;
        return new Promise<Response>((resolve) => (fail = () => resolve(problem(503, "server.unavailable")))) as unknown as Response;
      },
    });
    view.server.tls.managedByFile();
    view.server.tls.certificate!.notAfter = new Date(NOW + 10 * DAY).toISOString();
    await screen.findByText("Version");
    await waitFor(() => expect(reads).toBe(1));
    const advance = async (ms: number) => {
      await act(async () => {
        vi.advanceTimersByTime(ms);
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    };
    // The page takes the failure in before the clock moves: a failure it
    // notes after the minute below would push the next try a minute later.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    // The first read failed at once; a minute later, the second one starts.
    await advance(60_000);
    expect(reads).toBe(2);
    // It fails 30 s later, so the next try waits two minutes from then.
    await advance(30_000);
    await act(async () => {
      fail();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await advance(90_000);
    expect(reads).toBe(2);
    await advance(60_000);
    expect(reads).toBe(3);
  });
});
