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
