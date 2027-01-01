import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { NetworkError, ProblemError } from "@rustpost/jmap-client";
import { fieldErrors } from "./http.ts";

/**
 * Every problem code of the admin and web API contracts, with the text the
 * console shows for it. `title` in the problem document is English for logs;
 * the user always sees one of these.
 */
export const PROBLEM_MESSAGES: Record<string, MessageDescriptor> = {
  "auth.invalid_credentials": msg`The username or password is incorrect.`,
  "auth.rate_limited": msg`Too many attempts. Wait a few minutes and try again.`,
  "auth.required": msg`Your session has ended. Sign in again.`,
  "csrf.missing_header": msg`A security check blocked the request. Reload the page and try again.`,
  "csrf.bad_origin": msg`A security check blocked the request. Reload the page and try again.`,
  "request.invalid": msg`Some of the values aren't valid. Check the form and try again.`,
  not_found: msg`It no longer exists. Someone may have deleted it.`,
  "server.error": msg`The server had a problem. Try again later.`,
  "admin.forbidden": msg`Your admin role doesn't allow this.`,
  "admin.last_server_admin": msg`This would leave you or the server without a server administrator. Ask another server administrator to do it.`,
  "domain.taken": msg`This domain has already been added.`,
  "domain.invalid": msg`Enter a domain name such as example.org.`,
  "domain.not_empty": msg`The domain still has users or aliases. Delete or move them first.`,
  "domain.unknown": msg`This server doesn't host that domain. Add the domain first.`,
  "address.taken": msg`This address is already used by a user or an alias.`,
  "address.invalid": msg`Enter a valid address, such as name@example.org.`,
  "password.weak": msg`Use at least 10 characters for the password.`,
  "alias.primary": msg`This is the user's primary address, not an alias, so it can't be removed.`,
  "value.required": msg`Fill in the required fields.`,
  "value.invalid": msg`Some of the values aren't in the expected format.`,
  "grant.invalid": msg`One of the admin roles isn't valid.`,
  "user.unknown": msg`That user no longer exists.`,
  "phone.invalid": msg`A phone number can only have digits, spaces and + ( ) - . /, at most 40 characters.`,
  "dkim.pending_exists": msg`There is already a pending key of this kind. Activate or delete it before creating another one.`,
  "dkim.not_published": msg`The key's record isn't in DNS yet, so it can't be activated.`,
  "dkim.not_pending": msg`This key isn't pending any more. Reload the page to see its current state.`,
  "dkim.active": msg`This is the key mail is signed with, so it can't be deleted. Activate another key first.`,
  "branding.changed": msg`Someone else changed the branding since you opened this page.`,
  "settings.changed": msg`Someone else changed the settings since you opened this page.`,
  "image.invalid": msg`The server couldn't read one of the images. Choose it again.`,
  "image.too_large": msg`One of the images is too large.`,
  // The server's certificate (docs/acme.md, section 11).
  "tls.managed_by_file": msg`The configuration file names the certificate files, so the certificate can't be changed here. To manage it here, replace the cert and key lines of the [tls] section with managed = true and restart the server.`,
  "tls.invalid": msg`The server refused the certificate.`,
  "tls.dane_key_change": msg`No published TLSA record accepts this certificate. DANE senders may defer mail until the records are updated.`,
  "tls.dns_failed": msg`Couldn't look up the TLSA records; nothing was staged. Try again.`,
  "tls.key_switch_early": msg`It is too early to switch to the new key: its TLSA record hasn't been in DNS for its TTL yet. The page asks the server again every minute and turns "Switch now" on once it has.`,
  "tls.changed": msg`Other certificates kept arriving while the server tried to install this one, so nothing was changed. Try again.`,
  "tls.settings_changed": msg`Another administrator changed these settings meanwhile, so nothing was saved.`,
  "tls.key_changed": msg`The new key changed meanwhile (another one was staged, or it was switched to or discarded), so nothing was done. The page now shows the current state.`,
  "tls.not_acme": msg`The certificate isn't automatic now. Renewing it and changing its key are part of automatic certificates: set them up first.`,
  "acme.rate_limited": msg`Too many attempts: the limits of the server and of the authority allow no new order now.`,
  "acme.terms": msg`Accept the authority's terms of service to go on.`,
  "acme.unreachable": msg`The server couldn't read the authority's directory. Check the address, and that the server can reach it.`,
};

/** Text for a field error code, shown under the form field. */
export const FIELD_MESSAGES: Record<string, MessageDescriptor> = {
  "address.taken": msg`Already used by a user or an alias.`,
  "address.invalid": msg`Enter a valid address, such as name@example.org.`,
  "domain.unknown": msg`This server doesn't host this domain.`,
  "password.weak": msg`Too short: use at least 10 characters.`,
  "domain.taken": msg`This domain has already been added.`,
  "domain.invalid": msg`Enter a domain name such as example.org.`,
  "request.invalid": msg`This value isn't valid.`,
  "value.required": msg`This field is required.`,
  "value.invalid": msg`This value isn't valid.`,
  "grant.invalid": msg`This admin role isn't valid for that scope.`,
  "user.unknown": msg`This user no longer exists. Choose another one.`,
  "phone.invalid": msg`Use digits, spaces and + ( ) - . / only, at most 40 characters.`,
  // The server's certificate (docs/acme.md, section 11).
  "url.invalid": msg`Enter an address that starts with https://.`,
  "name.invalid": msg`One of the names isn't a valid host name.`,
  "name.unknown": msg`One of the names isn't in a domain this server hosts.`,
  "names.too_many": msg`Too many names: a certificate holds at most 100, the host name included.`,
  "challenge.unavailable": msg`This way of checking isn't available on this server.`,
};

const FALLBACK = msg`Something went wrong. Try again.`;

/** Translated text for any failed request. */
export function problemMessage(error: unknown): MessageDescriptor {
  if (error instanceof NetworkError) return msg`Can't reach the server. Check your connection and try again.`;
  if (error instanceof ProblemError) {
    return PROBLEM_MESSAGES[error.code] ?? (error.status >= 500 ? PROBLEM_MESSAGES["server.error"]! : FALLBACK);
  }
  return FALLBACK;
}

export function fieldMessage(code: string): MessageDescriptor {
  return FIELD_MESSAGES[code] ?? FIELD_MESSAGES["request.invalid"]!;
}

/**
 * Splits a failure into per-field messages (for the fields the form has) and
 * one form-level message for everything else.
 */
export function formErrors(
  error: unknown,
  fields: readonly string[],
): { fields: Record<string, MessageDescriptor>; form: MessageDescriptor | null } {
  const result: Record<string, MessageDescriptor> = {};
  let unplaced = false;
  for (const entry of fieldErrors(error)) {
    // A form can name a nested field (`directory.workPhone`); otherwise nested
    // names such as `grants[0].role` belong to their top-level field.
    const field = fields.includes(entry.field) ? entry.field : (entry.field.split(/[[.]/)[0] ?? entry.field);
    if (fields.includes(field)) result[field] ??= fieldMessage(entry.code);
    else unplaced = true;
  }
  const placed = Object.keys(result).length > 0;
  return { fields: result, form: placed && !unplaced ? null : problemMessage(error) };
}
