import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { contractCode, NetworkError, ProblemError } from "@rustpost/jmap-client";

/**
 * Translated text for a failed login, from the stable problem code. Every
 * message here reads the code through contractCode: a code is believed only
 * with the status the contract gives it.
 */
export function loginErrorMessage(error: unknown): MessageDescriptor {
  if (error instanceof NetworkError) {
    return msg`Can't reach the server. Check your connection and try again.`;
  }
  if (error instanceof ProblemError) {
    switch (contractCode(error)) {
      case "auth.invalid_credentials":
        return msg`The username or password is incorrect.`;
      case "auth.rate_limited":
        return msg`Too many sign-in attempts. Wait a few minutes and try again.`;
      case "csrf.missing_header":
      case "csrf.bad_origin":
        return msg`A security check blocked the request. Reload the page and try again.`;
      case "request.invalid":
        return msg`Enter your username and password.`;
      case "auth.required":
        return msg`Your session has ended. Sign in again.`;
      default:
        return msg`The server had a problem. Try again later.`;
    }
  }
  return msg`Something went wrong. Try again.`;
}

/** Translated text for any other failed request (toasts). */
export function requestErrorMessage(error: unknown): MessageDescriptor {
  if (error instanceof NetworkError) {
    return msg`Can't reach the server. Retrying in a moment.`;
  }
  if (error instanceof ProblemError && contractCode(error) === "auth.rate_limited") {
    return msg`Too many requests. Wait a moment and try again.`;
  }
  return msg`Something went wrong. Try again.`;
}

/**
 * The status the contract gives each problem code a decision can answer with
 * (docs/mcp.md 6.2, and the CSRF refusals docs/web-api.md defines for every
 * `POST`). A code is believed only with its own status: a 5xx says the
 * server failed, whatever code its body carries, and so may have recorded an
 * approval before failing.
 */
type DecideCode =
  | "request.invalid"
  | "auth.required"
  | "auth.rate_limited"
  | "csrf.missing_header"
  | "csrf.bad_origin"
  | "oauth.invalid_client"
  | "oauth.invalid_redirect_uri"
  | "oauth.client_unreachable"
  | "oauth.account_changed";
const DECIDE_PROBLEMS: Readonly<Record<DecideCode, number>> = {
  "request.invalid": 400,
  "auth.required": 401,
  "auth.rate_limited": 429,
  "csrf.missing_header": 403,
  "csrf.bad_origin": 403,
  "oauth.invalid_client": 400,
  "oauth.invalid_redirect_uri": 400,
  "oauth.client_unreachable": 400,
  "oauth.account_changed": 409,
};

/** The contract's status for a code, or undefined for a code it does not give a decision. */
function decideStatus(code: string): number | undefined {
  return Object.hasOwn(DECIDE_PROBLEMS, code) ? DECIDE_PROBLEMS[code as DecideCode] : undefined;
}

const ACCOUNT_CHANGED: DecideCode = "oauth.account_changed";

/**
 * The codes that end an authorization request: nothing may be shown or
 * redirected (docs/mcp.md 6.2). Only with the contract's 400 (contractCode):
 * a server that fails says nothing about the request.
 */
export function isOAuthRefusal(error: unknown): boolean {
  if (!(error instanceof ProblemError)) return false;
  const code = contractCode(error);
  return code.startsWith("oauth.") && code !== ACCOUNT_CHANGED;
}

/** The decision named an account that is no longer the one signed in: another tab changed it. Only the contract's 409 means that. */
export function isAccountChanged(error: unknown): boolean {
  return error instanceof ProblemError && contractCode(error) === ACCOUNT_CHANGED;
}

/**
 * Whether a failed decision is known to have created nothing. Only a problem
 * the server itself named, with the status the contract gives it, counts: a
 * lost answer, a 5xx, a bare status from something in between or a code with
 * another status says nothing about whether an approval was recorded.
 */
export function isRefusedBeforeRecording(error: unknown): boolean {
  if (!(error instanceof ProblemError)) return false;
  const code = error.problem.code;
  return typeof code === "string" && decideStatus(code) === error.status;
}

/** Translated text for a failed consent request (the page at `/oauth/authorize`). */
export function oauthErrorMessage(error: unknown): MessageDescriptor {
  if (error instanceof NetworkError) {
    return msg`Can't reach the server. Check your connection and try again.`;
  }
  // A failing server's code does not describe the request: say the server failed.
  if (error instanceof ProblemError && error.status < 500) {
    switch (contractCode(error)) {
      case "oauth.invalid_client":
        return msg`This server does not know the app that sent you here. Go back to the app and connect it again.`;
      case "oauth.invalid_redirect_uri":
        return msg`The app asked to return to an address that is not one of its own, so the request was stopped.`;
      case "oauth.client_unreachable":
        return msg`The server could not get the app's details from its website. Try again later from the app.`;
      case "auth.rate_limited":
        return msg`Too many requests. Wait a moment and try again.`;
      case "csrf.missing_header":
      case "csrf.bad_origin":
        return msg`A security check blocked the request. Reload the page and try again.`;
      case "request.invalid":
        return msg`This connection request is not valid. Go back to the app and try again.`;
      case "oauth.account_changed":
        return msg`The account signed in to this browser changed in another tab.`;
      default:
        return msg`The server had a problem. Try again later.`;
    }
  }
  if (error instanceof ProblemError) return msg`The server had a problem. Try again later.`;
  return msg`Something went wrong. Try again.`;
}
