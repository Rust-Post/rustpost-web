/**
 * The per-response CSP nonce. The server replaces `__CSP_NONCE__` in
 * `index.html`; browsers hide the attribute value from `getAttribute` after
 * parsing, so read the `nonce` property first.
 */
export function cspNonce(): string | undefined {
  if (typeof document === "undefined") return undefined;
  const meta = document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]');
  const nonce = meta?.nonce || meta?.getAttribute("nonce") || undefined;
  // An unreplaced placeholder (a file opened without the server) is no nonce.
  return nonce && !nonce.startsWith("__") ? nonce : undefined;
}
