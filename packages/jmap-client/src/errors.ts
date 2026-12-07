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

export function isAuthRequired(error: unknown): boolean {
  return error instanceof ProblemError && error.code === "auth.required";
}
