import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { NetworkError, ProblemError } from "@rustpost/jmap-client";

/** Translated text for a failed login, from the stable problem code. */
export function loginErrorMessage(error: unknown): MessageDescriptor {
  if (error instanceof NetworkError) {
    return msg`Can't reach the server. Check your connection and try again.`;
  }
  if (error instanceof ProblemError) {
    switch (error.code) {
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
  if (error instanceof ProblemError && error.code === "auth.rate_limited") {
    return msg`Too many requests. Wait a moment and try again.`;
  }
  return msg`Something went wrong. Try again.`;
}

/** The codes that end an authorization request: nothing may be shown or redirected (docs/mcp.md 6.2). */
export function isOAuthRefusal(error: unknown): boolean {
  return error instanceof ProblemError && error.code.startsWith("oauth.") && !isAccountChanged(error);
}

/** The decision named an account that is no longer the one signed in: another tab changed it. */
export function isAccountChanged(error: unknown): boolean {
  return error instanceof ProblemError && error.code === "oauth.account_changed";
}

/**
 * Problem codes the server answers a decision with before it records
 * anything: the decide answers of docs/mcp.md 6.2, and the CSRF refusals
 * that docs/web-api.md defines for every `POST` (section 6 requires the header).
 */
type RefusalCode = "request.invalid" | "auth.required" | "auth.rate_limited" | "csrf.missing_header" | "csrf.bad_origin";
const REFUSED_BEFORE_RECORDING: ReadonlySet<string> = new Set<RefusalCode>(["request.invalid", "auth.required", "auth.rate_limited", "csrf.missing_header", "csrf.bad_origin"]);

/**
 * Whether a failed decision is known to have created nothing. Only a problem
 * the server itself named counts: a lost answer, a 5xx or a bare status from
 * something in between says nothing about whether an approval was recorded.
 */
export function isRefusedBeforeRecording(error: unknown): boolean {
  if (!(error instanceof ProblemError) || error.status >= 500) return false;
  const code = error.problem.code;
  return typeof code === "string" && (code.startsWith("oauth.") || REFUSED_BEFORE_RECORDING.has(code));
}

/** Translated text for a failed consent request (the page at `/oauth/authorize`). */
export function oauthErrorMessage(error: unknown): MessageDescriptor {
  if (error instanceof NetworkError) {
    return msg`Can't reach the server. Check your connection and try again.`;
  }
  if (error instanceof ProblemError) {
    switch (error.code) {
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
  return msg`Something went wrong. Try again.`;
}
