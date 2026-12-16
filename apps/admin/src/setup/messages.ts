import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { NetworkError, ProblemError } from "@rustpost/jmap-client";
import { fieldErrors } from "../api/http.ts";

/** The setup API's problem codes, with what the wizard says for each. */
export const SETUP_PROBLEMS: Record<string, MessageDescriptor> = {
  "setup.token": msg`This page needs the setup link from the server's log. Open that link, or paste its token below.`,
  "setup.rate_limited": msg`Too many wrong setup tokens came from this address. Wait a few minutes and try again.`,
  "setup.done": msg`This server is already set up. Sign in to the admin console instead.`,
  "database.failed": msg`Couldn't use the database. Check the address, the user name and the password.`,
  "storage.failed": msg`The test write to the message storage failed.`,
  "storage.invalid": msg`The storage settings aren't valid.`,
  "tls.failed": msg`The certificate or its key couldn't be loaded.`,
  "dns.failed": msg`Looking the host name up in DNS failed. Try again in a moment.`,
  "acme.unreachable": msg`The server couldn't read the authority's directory. Check the address, and that the server can reach it.`,
  "acme.eab_required": msg`This authority needs an external account key. Finish with a self-signed certificate and choose it in the admin console.`,
  "config.unwritable": msg`The configuration file couldn't be written.`,
  "request.invalid": msg`Some of the values aren't valid. Check the fields marked below.`,
  "server.error": msg`The server had a problem. Try again; the details below may say why.`,
};

/** Field error codes, shown under the field. */
export const SETUP_FIELDS: Record<string, MessageDescriptor> = {
  "value.required": msg`This field is required.`,
  "url.invalid": msg`Use a PostgreSQL address that starts with postgres://`,
  "hostname.invalid": msg`Enter a full host name, such as mail.example.org.`,
  "domain.invalid": msg`Enter a domain name, such as example.org.`,
  "path.relative": msg`Use a full path that starts with /.`,
  "address.invalid": msg`Enter a valid address, such as admin@example.org.`,
  "address.domain": msg`The address must be in the mail domain of the previous step.`,
  "address.taken": msg`An account with this address exists already. Choose another address.`,
  "password.weak": msg`Too short for a password.`,
  "password.long": msg`Too long for a password.`,
  "acme.terms": msg`Accept the authority's terms of service to go on.`,
};

/** The wizard's text for a failed call. */
export function setupProblem(error: unknown): MessageDescriptor {
  if (error instanceof NetworkError) return msg`Can't reach the server. If it restarted, open the new setup link from its log.`;
  if (error instanceof ProblemError) {
    return SETUP_PROBLEMS[error.code] ?? (error.status >= 500 ? SETUP_PROBLEMS["server.error"]! : msg`Something went wrong. Try again.`);
  }
  return msg`Something went wrong. Try again.`;
}

/** Field messages by the server's field name (`server.hostname`). */
export function setupFieldErrors(error: unknown): Record<string, MessageDescriptor> {
  const result: Record<string, MessageDescriptor> = {};
  for (const entry of fieldErrors(error)) {
    result[entry.field] ??= SETUP_FIELDS[entry.code] ?? msg`This value isn't valid.`;
  }
  return result;
}
