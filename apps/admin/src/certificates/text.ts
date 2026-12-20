import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { ProblemError } from "@rustpost/jmap-client";
import { problemMessage } from "../api/problems.ts";
import { formatDateTime } from "../format.ts";
import { RequestTimeout } from "./controller.ts";

/** Where the served certificate comes from. */
export const SOURCES: Record<string, MessageDescriptor> = {
  acme: msg`Automatic (ACME)`,
  uploaded: msg`Uploaded in the console`,
  files: msg`Files named in the configuration file`,
  selfSigned: msg`Self-signed`,
  none: msg`None`,
};

export const KEY_TYPES: Record<string, MessageDescriptor> = {
  "ecdsa-p256": msg`ECDSA P-256`,
  "rsa-2048": msg`RSA 2048`,
  // Uploaded or imported certificates only: the ACME settings offer the two above.
  "ecdsa-p384": msg`ECDSA P-384`,
  "rsa-3072": msg`RSA 3072`,
  "rsa-4096": msg`RSA 4096`,
};

/** What the server is doing about the certificate right now. */
export const PHASES: Record<string, MessageDescriptor> = {
  idle: msg`Waiting for the next renewal`,
  ordering: msg`Placing an order with the authority`,
  authorizing: msg`Proving to the authority that the names point here`,
  finalizing: msg`Asking the authority to issue the certificate`,
  downloading: msg`Downloading the new certificate`,
  installing: msg`Installing the new certificate`,
  backoff: msg`Waiting before trying again`,
};

/** The last error of an order, in plain words. The authority's own words come below. */
export const LAST_ERRORS: Record<string, MessageDescriptor> = {
  "acme.validation": msg`The authority couldn't confirm that the names point to this server. Check that their DNS records point here and that port 443 (or 80 for HTTP-01) is reachable from the internet.`,
  "acme.rate_limited": msg`The authority refused because of its rate limits. The server waits until it is allowed to try again.`,
  "acme.terms": msg`The authority's terms of service changed and must be accepted again. Accept them in the form below and save.`,
  "acme.unreachable": msg`The authority couldn't be reached. Check the directory address and that this server can open HTTPS connections to the internet.`,
  "acme.timeout": msg`The authority took too long to answer. The server tries again later.`,
  "acme.order_expired": msg`The order took too long and expired. The server starts a new one.`,
  "acme.unauthorized": msg`The authority refused to issue for these names, for example because of a CAA record that names another authority.`,
  "acme.rejected_identifier": msg`The authority doesn't issue certificates for one of these names.`,
  "acme.external_account": msg`The authority requires an external account binding (EAB). Enter the key ID and HMAC key it gave you.`,
  "acme.server": msg`The authority had a problem of its own. The server tries again later.`,
  "dns.hostname": msg`The server's host name doesn't resolve to this server's address, so nothing could be ordered. Fix its A or AAAA record.`,
};

export const UNKNOWN_LAST_ERROR = msg`The last attempt failed. The details below say why.`;

/** Why a name was left out of the certificate. */
export const LEFT_OUT: Record<string, MessageDescriptor> = {
  "dns.elsewhere": msg`Its DNS points to another server.`,
  "dns.missing": msg`It doesn't exist in DNS.`,
  "dns.failed": msg`Its DNS lookup failed.`,
  "validation.failed": msg`The authority couldn't validate it.`,
  "identifier.refused": msg`The authority refuses to issue a certificate for it.`,
};

export const UNKNOWN_LEFT_OUT = msg`Left out for a reason this version of the console doesn't know.`;

/** The DNS check of one name. */
export const PREFLIGHT: Record<string, { label: MessageDescriptor; tone: "success" | "warning" | "error" | "neutral" }> = {
  ok: { label: msg`Points here`, tone: "success" },
  "dns.elsewhere": { label: msg`Points elsewhere`, tone: "warning" },
  "dns.missing": { label: msg`Not in DNS`, tone: "neutral" },
  "dns.failed": { label: msg`Lookup failed`, tone: "error" },
};

/**
 * When each failure arrived, so a `Retry-After` (seconds) becomes a time
 * that does not move while the page stays open.
 */
export const receivedAt = new WeakMap<object, number>();

/** Notes the arrival time of a failure, then throws it on. */
export function noteFailure(error: unknown): never {
  if (error && typeof error === "object") receivedAt.set(error, Date.now());
  throw error;
}

/** When the server allows the request again, from its `Retry-After`. */
export function retryAt(error: unknown): number | null {
  if (!(error instanceof ProblemError) || error.retryAfter === null) return null;
  const at = (receivedAt.get(error) ?? Date.now()) + error.retryAfter * 1000;
  // Beyond what a Date can hold (year 275760): no time to show.
  return Number.isFinite(new Date(at).getTime()) ? at : null;
}

/** The server's own explanation (English), for a box below the message. */
export function problemDetail(error: unknown): string | null {
  if (!(error instanceof ProblemError)) return null;
  const { detail, reason } = error.problem as { detail?: unknown; reason?: unknown };
  const text = [reason, detail].filter((part): part is string => typeof part === "string" && part.length > 0);
  return text.length > 0 ? [...new Set(text)].join(": ") : null;
}

/** Translated text for a failed certificate request; `change` for one that changes something. */
export function tlsProblem(error: unknown, i18n: I18n, intl: string, change = true): string {
  if (error instanceof RequestTimeout) {
    return change
      ? i18n._(msg`The server took too long to answer. It may still have done it: the page now shows the latest state.`)
      : i18n._(msg`The server took too long to answer. Try again in a moment.`);
  }
  const text = i18n._(problemMessage(error));
  const at = retryAt(error);
  if (at === null) return text;
  const when = formatDateTime(new Date(at).toISOString(), intl);
  return `${text} ${i18n._(msg`Try again after ${when}.`)}`;
}
