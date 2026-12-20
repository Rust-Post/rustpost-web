import { CSRF_HEADER, NetworkError, ProblemError, type ProblemDocument } from "@rustpost/jmap-client";
import type { DnsRecord, FieldError } from "../api/types.ts";

/**
 * The first-run setup API (docs/setup.md in the server repository). The
 * server only answers it in setup mode, over HTTPS with a temporary
 * certificate, and every call carries the one-time token from the server's
 * log as a bearer token. There is no session cookie.
 */

export interface SetupDefaults {
  storeUrl: string;
  hostname: string;
  domain: string;
  blobPath: string;
  tlsCert: string;
  tlsKey: string;
}

export interface SetupState {
  configPath: string;
  configWritable: boolean;
  layout: "standard" | "container";
  defaults: SetupDefaults;
  /** The server can get its certificate from an ACME authority (docs/acme.md). */
  acme: boolean;
  pgPasswordFromEnv: boolean;
  s3CredentialsFromEnv: boolean;
  minPasswordLength: number;
}

export type StorageAnswer =
  | { backend: "fs"; path: string }
  | {
      backend: "s3";
      bucket: string;
      region?: string;
      endpoint?: string;
      prefix?: string;
      forcePathStyle?: boolean;
      accessKeyId?: string;
      secretAccessKey?: string;
    };

export type TlsAnswer =
  | { mode: "files"; cert: string; key: string }
  | { mode: "selfSigned" }
  /** Let's Encrypt, or the directory given (its staging service); ordered when the server starts. */
  | { mode: "acme"; contact: string | null; agreeTerms: boolean; directory?: string };

export interface AdminAnswer {
  email: string;
  password: string;
  name?: string;
}

export interface Answers {
  database: { url: string };
  server: { hostname: string; domain: string };
  storage: StorageAnswer;
  tls: TlsAnswer;
  admin: AdminAnswer;
}

export interface DatabaseReport {
  domains: number;
  users: number;
}

export interface StorageReport {
  backend: "fs" | "s3";
  location: string;
  elapsedMs: number;
}

export interface CertificateReport {
  selfSigned: boolean;
  names: string[];
  coversHostname: boolean;
  /** Unix seconds. */
  expiresAt: number | null;
}

/**
 * The check of an ACME answer (docs/setup.md, step 4): the addresses the host
 * name resolves to (empty while it has none: setup may still finish), and the
 * authority's terms.
 */
export interface AcmeReport extends CertificateReport {
  addresses: string[];
  termsOfService?: string;
}

export type TlsReport = CertificateReport | AcmeReport;

export function isAcmeReport(report: TlsReport): report is AcmeReport {
  return "addresses" in report;
}

export interface Finished {
  configPath: string;
  adminUrl: string;
  adminCreated: boolean;
  records: DnsRecord[];
  serverRecords: DnsRecord[];
}

/** A failed setup call: the problem's `detail` is the server's own words, in English. */
export interface SetupProblem extends ProblemDocument {
  errors?: FieldError[];
}

const TOKEN_KEY = "rustpost.setup.token";

/**
 * The token from the link (`/admin/setup#token=…`), which is then removed
 * from the address bar so it does not end up in screenshots or bookmarks,
 * or the one kept for this tab. A fragment never reaches the server, its
 * logs or a Referer header.
 */
export function takeToken(): string | null {
  const match = /(?:^#|&)token=([^&]+)/.exec(window.location.hash);
  if (match?.[1]) {
    const token = decodeURIComponent(match[1]);
    saveToken(token);
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    return token;
  }
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function saveToken(token: string): void {
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Kept in memory only.
  }
}

export function forgetToken(): void {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Nothing kept.
  }
}

async function call<T>(token: string, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${token}` };
  if (method !== "GET") headers[CSRF_HEADER] = "1";
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response: Response;
  try {
    response = await globalThis.fetch(`/api/setup${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "omit",
      cache: "no-store",
    });
  } catch (error) {
    throw new NetworkError(error);
  }
  if (!response.ok) {
    let problem: SetupProblem = {};
    try {
      const parsed: unknown = await response.json();
      if (parsed && typeof parsed === "object") problem = parsed as SetupProblem;
    } catch {
      // A broken error body still has a status.
    }
    const retry = Number(response.headers.get("Retry-After"));
    throw new ProblemError(response.status, problem, Number.isFinite(retry) && retry > 0 ? retry : null);
  }
  return (await response.json()) as T;
}

export function setupApi(token: string) {
  return {
    state: () => call<SetupState>(token, "GET", "/state"),
    database: (url: string) => call<DatabaseReport>(token, "POST", "/database", { url }),
    server: (hostname: string, domain: string) => call<{ hostname: string; domain: string }>(token, "POST", "/server", { hostname, domain }),
    storage: (storage: StorageAnswer) => call<StorageReport>(token, "POST", "/storage", storage),
    tls: (hostname: string, tls: TlsAnswer) => call<TlsReport>(token, "POST", "/tls", { hostname, tls }),
    admin: (domain: string, admin: AdminAnswer) => call<{ email: string; name: string }>(token, "POST", "/admin", { domain, admin }),
    finish: (answers: Answers) => call<Finished>(token, "POST", "/finish", answers),
  };
}

export type SetupApi = ReturnType<typeof setupApi>;

/** The server's explanation of a failure, for the "details" box. */
export function problemDetail(error: unknown): string | null {
  if (!(error instanceof ProblemError)) return null;
  const detail = (error.problem as SetupProblem).detail;
  return typeof detail === "string" && detail ? detail : null;
}
