/** Stable problem codes of the v1 contract. The UI translates these. */
export type ProblemCode =
  | "auth.invalid_credentials"
  | "auth.required"
  | "auth.rate_limited"
  | "csrf.missing_header"
  | "csrf.bad_origin"
  | "request.invalid"
  | "not_found"
  | "server.error"
  | "oauth.invalid_client"
  | "oauth.invalid_redirect_uri"
  | "oauth.client_unreachable"
  | "oauth.account_changed"
  | "preferences.account_changed"
  | (string & {});

/** RFC 9457 problem document, as sent by the server outside JMAP. */
export interface ProblemDocument {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  code?: ProblemCode;
}

/** An HTTP error answer. `code` is the problem code, or one derived from the status. */
export class ProblemError extends Error {
  readonly status: number;
  readonly code: ProblemCode;
  readonly problem: ProblemDocument;
  readonly retryAfter: number | null;

  constructor(status: number, problem: ProblemDocument, retryAfter: number | null = null) {
    super(problem.title ?? `HTTP ${status}`);
    this.name = "ProblemError";
    this.status = status;
    this.problem = problem;
    this.code = problem.code ?? codeForStatus(status);
    this.retryAfter = retryAfter;
  }
}

/** The request never got an answer (offline, DNS, TLS, aborted). */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super("Network request failed", { cause });
    this.name = "NetworkError";
  }
}

/** A JMAP method answered with `["error", {type, ...}, callId]`. */
export class MethodError extends Error {
  readonly type: string;
  readonly method: string;
  readonly callId: string;
  readonly details: Record<string, unknown>;

  constructor(method: string, callId: string, details: Record<string, unknown>) {
    const type = typeof details.type === "string" ? details.type : "serverFail";
    super(`${method} failed: ${type}`);
    this.name = "MethodError";
    this.type = type;
    this.method = method;
    this.callId = callId;
    this.details = details;
  }
}

function codeForStatus(status: number): ProblemCode {
  if (status === 401) return "auth.required";
  if (status === 403) return "csrf.missing_header";
  if (status === 404) return "not_found";
  if (status === 429) return "auth.rate_limited";
  if (status >= 400 && status < 500) return "request.invalid";
  return "server.error";
}

const is = (expected: number) => (status: number) => status === expected;

/**
 * The statuses the contract gives each of its codes (docs/web-api.md
 * "Errors", docs/mcp.md 6.2). `request.invalid` is the one code with several:
 * the status tells a bad body from one too large or a wrong method.
 */
const CONTRACT_STATUSES: Readonly<Record<string, (status: number) => boolean>> = {
  "auth.invalid_credentials": is(401),
  "auth.required": is(401),
  "auth.rate_limited": is(429),
  "csrf.missing_header": is(403),
  "csrf.bad_origin": is(403),
  "request.invalid": (status) => status >= 400 && status < 500,
  not_found: is(404),
  "server.error": (status) => status >= 500,
  "oauth.invalid_client": is(400),
  "oauth.invalid_redirect_uri": is(400),
  "oauth.client_unreachable": is(400),
  "oauth.account_changed": is(409),
};

/**
 * The code an answer can be taken to mean. A code is believed only with the
 * status the contract gives it: a 500 that says `auth.required` is a server
 * that failed, not a session that ended, and a 400 that says
 * `oauth.account_changed` is not the 409 that means another tab signed in.
 * Otherwise the code is the one the status alone gives. A code the contract
 * does not list (another app's own) is believed from a 4xx only: a failing
 * server's code does not describe the request.
 */
export function contractCode(error: ProblemError): ProblemCode {
  const named = error.problem.code;
  if (typeof named !== "string") return codeForStatus(error.status);
  const fits = Object.hasOwn(CONTRACT_STATUSES, named) ? CONTRACT_STATUSES[named]!(error.status) : error.status >= 400 && error.status < 500;
  return fits ? named : codeForStatus(error.status);
}

/** The session ended: a 401, bare or with `auth.required`, and nothing else (see contractCode). */
export function isAuthRequired(error: unknown): boolean {
  return error instanceof ProblemError && contractCode(error) === "auth.required";
}
