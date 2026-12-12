import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PSEUDO_RTL_LOCALE } from "../i18n/i18n.tsx";
import { MOCK_SETUP_TOKEN } from "../mock/setup.ts";
import { renderApp } from "../test/renderApp.tsx";
import type { SetupState } from "./api.ts";
import { initialForm, tlsAnswer } from "./form.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const LINK = `/setup#token=${MOCK_SETUP_TOKEN}`;

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

/** The setup calls sent, as `METHOD path`. */
function setupCalls(requests: () => string[]) {
  return requests().filter((request) => request.includes("/api/setup/"));
}

async function next(user: ReturnType<typeof renderApp>["user"]) {
  await user.click(screen.getByRole("button", { name: "Next" }));
}

describe("setup wizard", () => {
  it("takes the token from the link, hides it, and sends it with every call but no cookie", async () => {
    const { fetchMock } = renderApp({ path: LINK });
    const heading1 = await screen.findByRole("heading", { name: "Step 1 of 6: Database" });
    await waitFor(() => expect(heading1).toHaveFocus());
    // The token left the address bar; it is kept for this tab only.
    expect(window.location.hash).toBe("");
    expect(sessionStorage.getItem("rustpost.setup.token")).toBe(MOCK_SETUP_TOKEN);
    const [, init] = fetchMock.mock.calls.find(([url]) => String(url).includes("/api/setup/state"))!;
    expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${MOCK_SETUP_TOKEN}`);
    expect(init?.credentials).toBe("omit");
    // The session API of the console is never asked.
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/api/auth/"))).toBe(false);
  });

  it("asks for the link when opened without it, and refuses a wrong token", async () => {
    const { user } = renderApp({ path: "/setup" });
    const field = await screen.findByLabelText("Setup link or token");
    await user.type(field, "https://mail.example.org:8443/admin/setup#token=nope");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This page needs the setup link from the server's log.");
    await user.clear(screen.getByLabelText("Setup link or token"));
    await user.type(screen.getByLabelText("Setup link or token"), `https://h/admin/setup#token=${MOCK_SETUP_TOKEN}`);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { name: "Step 1 of 6: Database" })).toBeInTheDocument();
  });

  it("walks through every step with the keyboard and shows the DNS records at the end", async () => {
    const { user, server, requests } = renderApp({ path: LINK });
    await screen.findByRole("heading", { name: "Step 1 of 6: Database" });

    // 1. A failing database shows the reason, with the server's own words.
    const url = screen.getByLabelText("PostgreSQL address");
    expect(url).toHaveValue("postgres://rustpost@postgres:5432/rustpost");
    expect(screen.getByText("The password can be left out: the server has one in PGPASSWORD.")).toBeInTheDocument();
    await user.clear(url);
    await user.type(url, "postgres://rustpost@db/fail");
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    const failure = await screen.findByRole("alert");
    expect(failure).toHaveTextContent("Couldn't use the database.");
    expect(failure).toHaveTextContent('password authentication failed for user "rustpost"');
    await user.clear(url);
    await user.type(url, "postgres://rustpost@postgres:5432/rustpost{Enter}");

    // 2. Field errors land under their fields; Enter submits the step.
    const heading2 = await screen.findByRole("heading", { name: "Step 2 of 6: Server and domain" });
    await waitFor(() => expect(heading2).toHaveFocus());
    const hostname = screen.getByLabelText("Server host name");
    await user.clear(hostname);
    await user.type(hostname, "not a host{Enter}");
    expect(await screen.findByText("Enter a full host name, such as mail.example.org.")).toBeInTheDocument();
    await user.clear(hostname);
    await user.type(hostname, "MAIL.example.org{Enter}");

    // 3. Storage: S3, with a bucket that is not there, then one that is.
    expect(await screen.findByRole("heading", { name: "Step 3 of 6: Message storage" })).toBeInTheDocument();
    expect(screen.getByLabelText("Directory")).toHaveValue("/var/lib/rustpost/blobs");
    await user.click(screen.getByRole("radio", { name: /An S3 bucket/ }));
    await user.type(screen.getByLabelText("Bucket"), "missing");
    await user.type(screen.getByLabelText("Endpoint"), "https://s3.example.net");
    await user.type(screen.getByLabelText("Access key ID"), "AKEXAMPLE");
    await user.type(screen.getByLabelText("Secret access key"), "s3cr3t");
    await user.click(screen.getByRole("button", { name: "Test storage" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The test write to the message storage failed.");
    await user.clear(screen.getByLabelText("Bucket"));
    await user.type(screen.getByLabelText("Bucket"), "rustpost-mail");
    await user.click(screen.getByRole("button", { name: "Test storage" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Test passed: a test message was written to s3://rustpost-mail");
    await next(user);

    // 4. TLS: Let's Encrypt is offered; a certificate for another name warns.
    expect(await screen.findByRole("heading", { name: "Step 4 of 6: Certificate" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Get a certificate from Let's Encrypt" })).toBeInTheDocument();
    expect(screen.queryByText(/are not available yet/)).not.toBeInTheDocument();
    const cert = screen.getByLabelText("Certificate chain (PEM)");
    await user.clear(cert);
    await user.type(cert, "/etc/rustpost/other.pem");
    await user.click(screen.getByRole("button", { name: "Check certificate" }));
    expect(await screen.findByRole("status")).toHaveTextContent("names other.example.net and not mail.example.org");
    await user.click(screen.getByRole("radio", { name: "Make a self-signed certificate now" }));
    expect(screen.getByText(/Browsers and mail apps will warn/)).toBeInTheDocument();
    await next(user);

    // 5. The administrator: the address is suggested; the passwords must match.
    expect(await screen.findByRole("heading", { name: "Step 5 of 6: Administrator" })).toBeInTheDocument();
    expect(screen.getByLabelText("Address")).toHaveValue("admin@example.org");
    await user.type(screen.getByLabelText("Password"), "correct horse battery");
    await user.type(screen.getByLabelText("Password again"), "correct horse batter");
    await next(user);
    expect(await screen.findByText("The two passwords are different.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Password again"), "y");
    await next(user);

    // 6. The summary hides the secrets, then Finish shows the records.
    expect(await screen.findByRole("heading", { name: "Step 6 of 6: Review" })).toBeInTheDocument();
    expect(screen.getByText("s3://rustpost-mail (https://s3.example.net)")).toBeInTheDocument();
    expect(screen.queryByText(/s3cr3t|correct horse/)).not.toBeInTheDocument();
    // Going back keeps what was typed.
    await user.click(screen.getByRole("tab", { name: "Server and domain" }));
    expect(await screen.findByLabelText("Server host name")).toHaveValue("mail.example.org");
    await next(user);
    await next(user);
    await next(user);
    await next(user);
    await user.click(await screen.findByRole("button", { name: "Finish setup" }));

    const heading3 = await screen.findByRole("heading", { name: "RustPost is set up" });
    await waitFor(() => expect(heading3).toHaveFocus());
    expect(screen.getByRole("status")).toHaveTextContent("/etc/rustpost/rustpost.toml");
    expect(screen.getAllByText("10 mail.example.org.").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Copy as a zone file" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the admin console" })).toHaveAttribute("href", "https://mail.example.org/admin/");
    expect(server.setup.finished?.storage).toEqual({
      backend: "s3",
      bucket: "rustpost-mail",
      endpoint: "https://s3.example.net",
      accessKeyId: "AKEXAMPLE",
      secretAccessKey: "s3cr3t",
    });
    expect(server.setup.finished?.tls).toEqual({ mode: "selfSigned" });
    expect(setupCalls(requests).at(-1)).toBe("POST /api/setup/finish");
    // The token is forgotten once it is spent.
    expect(sessionStorage.getItem("rustpost.setup.token")).toBeNull();
  });

  it("says when the configuration cannot be written, and does not offer Finish", async () => {
    const { user } = renderApp({
      path: LINK,
      intercept: (url) => {
        if (!url.endsWith("/api/setup/state")) return null;
        const state: Partial<SetupState> = {
          configPath: "/etc/rustpost/rustpost.toml",
          configWritable: false,
          layout: "container",
          defaults: { storeUrl: "postgres://x@db/y", hostname: "mail.example.org", domain: "example.org", blobPath: "/b", tlsCert: "/c", tlsKey: "/k" },
          acme: false,
          pgPasswordFromEnv: false,
          s3CredentialsFromEnv: false,
          minPasswordLength: 10,
        };
        return json(state);
      },
    });
    expect(await screen.findByText(/The server can't write its configuration file/)).toHaveTextContent("mount it without :ro");
    expect(screen.getByText("For example postgres://rustpost:password@localhost/rustpost")).toBeInTheDocument();
    // Jump to the end through each step.
    await user.click(screen.getByRole("button", { name: "Next" }));
    for (const title of ["Server and domain", "Message storage", "Certificate"]) {
      await screen.findByRole("heading", { name: new RegExp(title) });
      if (title === "Certificate") {
        // A server without ACME says so, and doesn't offer it.
        expect(screen.getByText(/Automatic certificates \(ACME, such as Let's Encrypt\) are not available yet/)).toBeInTheDocument();
        expect(screen.queryByRole("radio", { name: "Get a certificate from Let's Encrypt" })).not.toBeInTheDocument();
        await user.click(screen.getByRole("radio", { name: "Make a self-signed certificate now" }));
      }
      await user.click(screen.getByRole("button", { name: "Next" }));
    }
    await screen.findByRole("heading", { name: /Administrator/ });
    await user.type(screen.getByLabelText("Password"), "correct horse battery");
    await user.type(screen.getByLabelText("Password again"), "correct horse battery");
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("button", { name: "Finish setup" })).toBeDisabled();
  });

  it("gets the certificate from Let's Encrypt, with the terms, the contact and staging", async () => {
    const { user, server, requests } = renderApp({ path: LINK });
    await screen.findByRole("heading", { name: "Step 1 of 6: Database" });
    await next(user);
    await screen.findByRole("heading", { name: "Step 2 of 6: Server and domain" });
    await next(user);
    await screen.findByRole("heading", { name: "Step 3 of 6: Message storage" });
    await next(user);
    await screen.findByRole("heading", { name: "Step 4 of 6: Certificate" });
    await user.click(screen.getByRole("radio", { name: "Get a certificate from Let's Encrypt" }));
    expect(screen.queryByLabelText("Certificate chain (PEM)")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Read the subscriber agreement" })).toHaveAttribute("href", "https://letsencrypt.org/repository/");

    // The terms come first: nothing is sent without them.
    const before = setupCalls(requests).length;
    await next(user);
    expect(await screen.findByText("Accept Let's Encrypt's subscriber agreement to get a certificate from it.")).toBeInTheDocument();
    expect(setupCalls(requests)).toHaveLength(before);

    // A contact the server refuses is marked at its field.
    await user.type(screen.getByLabelText("Contact address (optional)"), "not an address");
    await user.click(screen.getByRole("checkbox", { name: "I accept Let's Encrypt's subscriber agreement" }));
    await user.click(screen.getByRole("button", { name: "Check DNS" }));
    expect(await screen.findByText("Enter a valid address, such as admin@example.org.")).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Contact address (optional)"));
    await user.type(screen.getByLabelText("Contact address (optional)"), "postmaster@example.org");
    await user.click(screen.getByRole("checkbox", { name: /staging service/ }));
    await user.click(screen.getByRole("button", { name: "Check DNS" }));
    expect(await screen.findByRole("status")).toHaveTextContent("mail.example.org resolves to 192.0.2.10.");
    await next(user);

    await screen.findByRole("heading", { name: "Step 5 of 6: Administrator" });
    await user.type(screen.getByLabelText("Password"), "correct horse battery");
    await user.type(screen.getByLabelText("Password again"), "correct horse battery");
    await next(user);
    await screen.findByRole("heading", { name: "Step 6 of 6: Review" });
    expect(screen.getByText("From Let's Encrypt's staging service, ordered when the server starts")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Finish setup" }));
    await screen.findByRole("heading", { name: "RustPost is set up" });
    expect(server.setup.finished?.tls).toEqual({
      mode: "acme",
      contact: "postmaster@example.org",
      agreeTerms: true,
      directory: "https://acme-staging-v02.api.letsencrypt.org/directory",
    });
  });

  it("sends no directory and no contact for plain Let's Encrypt, and warns when the host name doesn't resolve", async () => {
    const { user, server } = renderApp({ path: LINK });
    await screen.findByRole("heading", { name: "Step 1 of 6: Database" });
    await next(user);
    const hostname = await screen.findByLabelText("Server host name");
    await user.clear(hostname);
    await user.type(hostname, "nodns.example.org{Enter}");
    await screen.findByRole("heading", { name: "Step 3 of 6: Message storage" });
    await next(user);
    await screen.findByRole("heading", { name: "Step 4 of 6: Certificate" });
    await user.click(screen.getByRole("radio", { name: "Get a certificate from Let's Encrypt" }));
    await user.click(screen.getByRole("checkbox", { name: "I accept Let's Encrypt's subscriber agreement" }));
    await user.click(screen.getByRole("button", { name: "Check DNS" }));
    expect(await screen.findByRole("status")).toHaveTextContent("nodns.example.org doesn't resolve to an address yet");
    await next(user);
    await screen.findByRole("heading", { name: "Step 5 of 6: Administrator" });
    await user.type(screen.getByLabelText("Password"), "correct horse battery");
    await user.type(screen.getByLabelText("Password again"), "correct horse battery");
    await next(user);
    await screen.findByRole("heading", { name: "Step 6 of 6: Review" });
    expect(screen.getByText("From Let's Encrypt, ordered when the server starts")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Finish setup" }));
    await screen.findByRole("heading", { name: "RustPost is set up" });
    expect(server.setup.finished?.tls).toEqual({ mode: "acme", contact: null, agreeTerms: true });
  });

  it("links the authority's own terms after a check, and checks again after switching to staging (review)", async () => {
    const { user } = renderApp({ path: LINK });
    await screen.findByRole("heading", { name: "Step 1 of 6: Database" });
    await next(user);
    await screen.findByRole("heading", { name: "Step 2 of 6: Server and domain" });
    await next(user);
    await screen.findByRole("heading", { name: "Step 3 of 6: Message storage" });
    await next(user);
    await screen.findByRole("heading", { name: "Step 4 of 6: Certificate" });
    await user.click(screen.getByRole("radio", { name: "Get a certificate from Let's Encrypt" }));
    await user.click(screen.getByRole("checkbox", { name: "I accept Let's Encrypt's subscriber agreement" }));
    await user.click(screen.getByRole("button", { name: "Check DNS" }));
    expect(await screen.findByRole("status")).toHaveTextContent("mail.example.org resolves to 192.0.2.10.");
    expect(screen.getByRole("link", { name: "Read the subscriber agreement" })).toHaveAttribute(
      "href",
      "https://letsencrypt.org/documents/LE-SA-v1.5-February-24-2025.pdf",
    );
    await user.click(screen.getByRole("checkbox", { name: /staging service/ }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("keeps the TLS choice and the agreement fixed while their check runs (review S1, CodeRabbit 4897626126)", async () => {
    let release: (() => void) | null = null;
    let hold = false;
    const { user, server } = renderApp({
      path: LINK,
      intercept: (url) => {
        if (!hold || !url.endsWith("/api/setup/tls")) return null;
        const answer = { selfSigned: false, names: ["mail.example.org"], coversHostname: true, expiresAt: null, addresses: ["192.0.2.10"] };
        return new Promise<Response>((resolve) => {
          release = () => resolve(json(answer));
        }) as unknown as Response;
      },
    });
    await screen.findByRole("heading", { name: "Step 1 of 6: Database" });
    for (const step of ["Step 2 of 6: Server and domain", "Step 3 of 6: Message storage", "Step 4 of 6: Certificate"]) {
      await next(user);
      await screen.findByRole("heading", { name: step });
    }
    await user.click(screen.getByRole("radio", { name: "Get a certificate from Let's Encrypt" }));
    await user.click(screen.getByRole("checkbox", { name: "I accept Let's Encrypt's subscriber agreement" }));
    hold = true;
    await next(user);
    // While the check runs, nothing it checks can change: not the agreement, not the service.
    expect(screen.getByRole("checkbox", { name: "I accept Let's Encrypt's subscriber agreement" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /staging service/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Make a self-signed certificate now" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Certificate files on this server" })).toBeDisabled();
    expect(screen.getByLabelText("Contact address (optional)")).toBeDisabled();
    hold = false;
    release!();
    await screen.findByRole("heading", { name: "Step 5 of 6: Administrator" });
    await user.type(screen.getByLabelText("Password"), "correct horse battery");
    await user.type(screen.getByLabelText("Password again"), "correct horse battery");
    await next(user);
    await user.click(await screen.findByRole("button", { name: "Finish setup" }));
    await screen.findByRole("heading", { name: "RustPost is set up" });
    expect(server.setup.finished?.tls).toEqual({ mode: "acme", contact: null, agreeTerms: true });
  });

  it("keeps the certificate files fixed while their check runs (review round 3)", async () => {
    let release: (() => void) | null = null;
    let hold = false;
    const { user } = renderApp({
      path: LINK,
      intercept: (url) => {
        if (!hold || !url.endsWith("/api/setup/tls")) return null;
        return new Promise<Response>((resolve) => {
          release = () => resolve(json({ selfSigned: false, names: ["mail.example.org"], coversHostname: true, expiresAt: null }));
        }) as unknown as Response;
      },
    });
    await screen.findByRole("heading", { name: "Step 1 of 6: Database" });
    for (const step of ["Step 2 of 6: Server and domain", "Step 3 of 6: Message storage", "Step 4 of 6: Certificate"]) {
      await next(user);
      await screen.findByRole("heading", { name: step });
    }
    hold = true;
    await user.click(screen.getByRole("button", { name: "Check certificate" }));
    expect(screen.getByLabelText("Certificate chain (PEM)")).toBeDisabled();
    expect(screen.getByLabelText("Private key (PEM)")).toBeDisabled();
    release!();
    await waitFor(() => expect(screen.getByLabelText("Certificate chain (PEM)")).toBeEnabled());
  });

  it("sends the agreement as ticked, not as assumed (CodeRabbit 4897626126)", () => {
    const state: SetupState = {
      configPath: "/c",
      configWritable: true,
      layout: "container",
      defaults: { storeUrl: "postgres://x@db/y", hostname: "mail.example.org", domain: "example.org", blobPath: "/b", tlsCert: "/c", tlsKey: "/k" },
      acme: true,
      pgPasswordFromEnv: false,
      s3CredentialsFromEnv: false,
      minPasswordLength: 10,
    };
    const form = { ...initialForm(state), tlsMode: "acme" as const, agreeTerms: false };
    expect(tlsAnswer(form)).toMatchObject({ mode: "acme", agreeTerms: false });
  });

  it("is translated into Spanish", async () => {
    renderApp({ path: LINK, locale: "es" });
    expect(await screen.findByRole("heading", { name: "Paso 1 de 6: Base de datos" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Probar la conexión" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Siguiente" })).toBeInTheDocument();
  });

  it("lays out right to left, with addresses and paths still left to right", async () => {
    renderApp({ path: LINK, locale: PSEUDO_RTL_LOCALE });
    await screen.findByRole("heading", { name: "Step 1 of 6: Database" });
    await waitFor(() => expect(document.documentElement.dir).toBe("rtl"));
    expect(screen.getByLabelText("PostgreSQL address")).toHaveAttribute("dir", "ltr");
    const steps = screen.getByLabelText("Setup steps");
    expect(within(steps).getByText("Database")).toBeInTheDocument();
  });
});
