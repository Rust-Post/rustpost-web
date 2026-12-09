import type { OAuthRequest } from "@rustpost/jmap-client";

/**
 * The OAuth authorization endpoint is a webmail path: the server answers it
 * with `index.html` and the app routes on it (docs/mcp.md 2).
 */
export const AUTHORIZE_PATH = "/oauth/authorize";

export function isAuthorizePath(pathname: string): boolean {
  return pathname.replace(/\/+$/, "") === AUTHORIZE_PATH;
}

/**
 * The page's query parameters as strings, to send to the server unchanged.
 * Null when a parameter comes twice: OAuth forbids it (RFC 6749 3.1), and an
 * object cannot carry both values for the server to refuse.
 */
export function authorizeRequest(search: string): OAuthRequest | null {
  // A Map, so that a parameter named like an Object.prototype member is just a name.
  const request = new Map<string, string>();
  for (const [name, value] of new URLSearchParams(search)) {
    if (request.has(name)) return null;
    request.set(name, value);
  }
  return Object.fromEntries(request);
}

/** Schemes that run or show content in this origin instead of leaving it. */
const LOCAL_SCHEME = /^(javascript|data|vbscript|blob|file|about):$/;

/**
 * Whether the page may navigate to a redirect the server answered with. The
 * server only redirects to a registered URI (https, loopback http or an
 * app's own scheme); this refuses what could never be one.
 */
export function isSafeRedirect(redirect: unknown): redirect is string {
  if (typeof redirect !== "string") return false;
  try {
    return !LOCAL_SCHEME.test(new URL(redirect).protocol);
  } catch {
    return false; // relative, or not a URL
  }
}

/**
 * Where a redirect leads, for the user to read before going there: the host
 * of a web address, the scheme of an app's own (`com.example.app:`). Null
 * when the page must not navigate to it at all.
 */
export function redirectTarget(redirect: unknown): string | null {
  if (!isSafeRedirect(redirect)) return null;
  const url = new URL(redirect);
  return /^https?:$/.test(url.protocol) && url.host ? url.host : url.protocol;
}
