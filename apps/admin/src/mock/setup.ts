import type { DnsRecord, FieldError } from "../api/types.ts";
import type { Answers, SetupState, StorageAnswer, TlsAnswer } from "../setup/api.ts";

/**
 * The first-run setup API of a server in setup mode (docs/setup.md), in
 * memory. Open `/admin/setup#token=demo-setup-token` in mock mode. A few
 * values fail on purpose so every error shows: a database URL containing
 * `fail`, an S3 bucket named `missing`, a certificate path containing
 * `wrong`, an administrator `taken@…`, a host name containing `nodns`
 * (ACME: it does not resolve).
 */
export const MOCK_SETUP_TOKEN = "demo-setup-token";

type Json = Record<string, unknown>;

function answer(body: unknown, status = 200): Response {
  const problem = status >= 400;
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": problem ? "application/problem+json" : "application/json" },
  });
}

function problem(status: number, code: string, extra: Json = {}): Response {
  return answer({ type: "about:blank", title: code, status, code, ...extra }, status);
}

const invalid = (errors: FieldError[]) => problem(422, "request.invalid", { errors });

const DOMAIN = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export class MockSetup {
  #done = false;
  #failures = 0;
  /** What the last finish was sent, for tests. */
  finished: Answers | null = null;
  state: SetupState = {
    configPath: "/etc/rustpost/rustpost.toml",
    configWritable: true,
    layout: "container",
    defaults: {
      storeUrl: "postgres://rustpost@postgres:5432/rustpost",
      hostname: "mail.example.org",
      domain: "example.org",
      blobPath: "/var/lib/rustpost/blobs",
      tlsCert: "/etc/rustpost/fullchain.pem",
      tlsKey: "/etc/rustpost/privkey.pem",
    },
    acme: true,
    pgPasswordFromEnv: true,
    s3CredentialsFromEnv: false,
    minPasswordLength: 10,
  };

  handle(method: string, path: string, headers: Headers, rawBody: unknown): Response {
    if (this.#failures >= 10) return problem(429, "setup.rate_limited");
    if (headers.get("Authorization") !== `Bearer ${MOCK_SETUP_TOKEN}`) {
      this.#failures += 1;
      return problem(401, "setup.token", { detail: "open the link from the server's log; it carries the setup token" });
    }
    if (this.#done) return problem(409, "setup.done");
    let body: Json = {};
    try {
      body = rawBody == null ? {} : (JSON.parse(String(rawBody)) as Json);
    } catch {
      return problem(422, "request.invalid");
    }
    switch (`${method} ${path}`) {
      case "GET /api/setup/state":
        return answer(this.state);
      case "POST /api/setup/database":
        return this.#database(String(body.url ?? ""));
      case "POST /api/setup/server":
        return this.#server(String(body.hostname ?? ""), String(body.domain ?? ""));
      case "POST /api/setup/storage":
        return this.#storage(body as unknown as StorageAnswer);
      case "POST /api/setup/tls":
        return this.#tls(String(body.hostname ?? ""), body.tls as TlsAnswer);
      case "POST /api/setup/admin": {
        const admin = (body.admin ?? {}) as Json;
        return this.#admin(String(body.domain ?? ""), String(admin.email ?? ""), String(admin.password ?? ""));
      }
      case "POST /api/setup/finish":
        return this.#finish(body as unknown as Answers);
    }
    return problem(404, "not_found");
  }

  #database(url: string): Response {
    if (!url.trim()) return invalid([{ field: "database.url", code: "value.required" }]);
    if (!/^postgres(ql)?:\/\//.test(url)) return invalid([{ field: "database.url", code: "url.invalid" }]);
    if (url.includes("fail")) {
      return problem(422, "database.failed", { detail: 'backend error: password authentication failed for user "rustpost"' });
    }
    return answer({ domains: 0, users: 0 });
  }

  #server(hostname: string, domain: string): Response {
    const errors: FieldError[] = [];
    const host = hostname.trim().toLowerCase().replace(/\.$/, "");
    const mail = domain.trim().toLowerCase().replace(/\.$/, "");
    if (!host) errors.push({ field: "server.hostname", code: "value.required" });
    else if (!DOMAIN.test(host)) errors.push({ field: "server.hostname", code: "hostname.invalid" });
    if (!mail) errors.push({ field: "server.domain", code: "value.required" });
    else if (!DOMAIN.test(mail)) errors.push({ field: "server.domain", code: "domain.invalid" });
    return errors.length > 0 ? invalid(errors) : answer({ hostname: host, domain: mail });
  }

  #storage(storage: StorageAnswer): Response {
    if (storage.backend === "fs") {
      if (!storage.path) return invalid([{ field: "storage.path", code: "value.required" }]);
      if (!storage.path.startsWith("/")) return invalid([{ field: "storage.path", code: "path.relative" }]);
      return answer({ backend: "fs", location: storage.path, elapsedMs: 3 });
    }
    if (!storage.bucket) return invalid([{ field: "storage.bucket", code: "value.required" }]);
    if (storage.endpoint && !/^https?:\/\//.test(storage.endpoint)) {
      return problem(422, "storage.invalid", { detail: `[blobs.s3] endpoint "${storage.endpoint}" must start with https://` });
    }
    if (storage.bucket === "missing") {
      return problem(422, "storage.failed", { detail: "S3: Generic S3 error: The specified bucket does not exist" });
    }
    const location = `s3://${storage.bucket}${storage.prefix ? `/${storage.prefix}` : ""}`;
    return answer({ backend: "s3", location, elapsedMs: 48 });
  }

  #tls(hostname: string, tls: TlsAnswer): Response {
    if (tls.mode === "selfSigned") return answer({ selfSigned: true, names: [hostname], coversHostname: true, expiresAt: null });
    if (tls.mode === "acme") {
      const errors: FieldError[] = [];
      if (tls.agreeTerms !== true) errors.push({ field: "tls.agreeTerms", code: "acme.terms" });
      if (tls.contact !== null && tls.contact !== undefined && !/^[^@\s]+@[^@\s]+$/.test(tls.contact)) errors.push({ field: "tls.contact", code: "address.invalid" });
      if (tls.directory !== undefined && !tls.directory.startsWith("https://")) errors.push({ field: "tls.directory", code: "url.invalid" });
      if (errors.length > 0) return invalid(errors);
      return answer({
        selfSigned: false,
        names: [hostname],
        coversHostname: true,
        expiresAt: null,
        addresses: hostname.includes("nodns") ? [] : ["192.0.2.10"],
        termsOfService: "https://letsencrypt.org/documents/LE-SA-v1.5-February-24-2025.pdf",
      });
    }
    const errors: FieldError[] = [];
    if (!tls.cert) errors.push({ field: "tls.cert", code: "value.required" });
    if (!tls.key) errors.push({ field: "tls.key", code: "value.required" });
    if (errors.length > 0) return invalid(errors);
    if (tls.cert.includes("wrong")) return problem(422, "tls.failed", { detail: `reading ${tls.cert}: No such file or directory` });
    const names = tls.cert.includes("other") ? ["other.example.net"] : [hostname];
    return answer({ selfSigned: false, names, coversHostname: names.includes(hostname), expiresAt: Math.floor(Date.UTC(2027, 1, 28) / 1000) });
  }

  #admin(domain: string, email: string, password: string): Response {
    const errors: FieldError[] = [];
    const address = email.trim().toLowerCase();
    if (!address) errors.push({ field: "admin.email", code: "value.required" });
    else if (!/^[^@\s]+@[^@\s]+$/.test(address)) errors.push({ field: "admin.email", code: "address.invalid" });
    else if (address.slice(address.indexOf("@") + 1) !== domain) errors.push({ field: "admin.email", code: "address.domain" });
    else if (address.startsWith("taken@")) errors.push({ field: "admin.email", code: "address.taken" });
    if ([...password].length < this.state.minPasswordLength) errors.push({ field: "admin.password", code: "password.weak" });
    return errors.length > 0 ? invalid(errors) : answer({ email: address, name: address });
  }

  #finish(answers: Answers): Response {
    const admin = this.#admin(answers.server.domain, answers.admin.email, answers.admin.password);
    if (!admin.ok) return admin;
    this.#done = true;
    this.finished = answers;
    const { hostname, domain } = answers.server;
    const records: DnsRecord[] = [
      { type: "MX", name: `${domain}.`, value: `10 ${hostname}.`, purpose: "mx", required: true },
      { type: "TXT", name: `${domain}.`, value: "v=spf1 mx -all", purpose: "spf", required: true },
      { type: "TXT", name: `_dmarc.${domain}.`, value: `v=DMARC1; p=quarantine; rua=mailto:postmaster@${domain}`, purpose: "dmarc", required: true },
      { type: "TXT", name: `rsa-20261130._domainkey.${domain}.`, value: "v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA", purpose: "dkim", required: true },
      { type: "CNAME", name: `autoconfig.${domain}.`, value: `${hostname}.`, purpose: "autoconfig", required: false },
    ];
    const serverRecords: DnsRecord[] = [
      { type: "TLSA", name: `_25._tcp.${hostname}.`, value: "3 1 1 5069825f33dd284a97506b1ea09e869dc50b244ebbb113e44fd3c0289d85c3f8", purpose: "dane", required: false },
    ];
    return answer({ configPath: this.state.configPath, adminUrl: `https://${hostname}/admin/`, adminCreated: true, records, serverRecords });
  }
}
