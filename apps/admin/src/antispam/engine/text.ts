import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { NetworkError, ProblemError } from "@rustpost/jmap-client";
import { problemMessage } from "../../api/problems.ts";
import { antispamFieldMessage } from "../text.tsx";
import { TimeoutError } from "./settingsController.ts";

export const VALUE_REQUIRED = "value.required";

/** Field error codes of the content filter's endpoints, as text under the field. */
const FIELD_MESSAGES: Record<string, MessageDescriptor> = {
  "value.range": msg`This value is outside the allowed range.`,
  "threshold.range": msg`Enter a number from 0 to 1000.`,
  "threshold.order": msg`The score for refusing must be above the score for Junk.`,
  "weight.range": msg`Enter a number from -100 to 100.`,
  "rule.unknown": msg`The server doesn't know this rule.`,
  "analyzer.unknown": msg`The server doesn't know this analyzer.`,
  "domain.invalid": msg`Enter domain names such as example.org.`,
  "list.too_long": msg`This list has too many entries.`,
  "url.invalid": msg`Enter an http or https address without a user name, password or query, such as http://127.0.0.1:11333.`,
  "feed.url_invalid": msg`Enter an https address without a user name or password, such as https://hole.cert.pl/domains/v2/domains.txt.`,
  "feed.duplicate": msg`Another list already uses this address.`,
  "value.required": msg`This field is required.`,
  "path.invalid": msg`Enter an absolute path without "..", such as /var/lib/rustpost/models.`,
  "keyword.invalid": msg`A keyword is letters, digits and - _ . only, up to 64, and can't start with $.`,
  "keyword.duplicate": msg`This keyword is already in the list.`,
  "list.empty": msg`The list can't be empty.`,
  "rspamd.unset": msg`The Rspamd mode needs the address of Rspamd.`,
  "field.unknown": msg`This server doesn't know this setting. Reload the page.`,
  "confirm.required": msg`Type RESET to confirm.`,
  "scope.invalid": msg`Choose a scope.`,
  "user.unknown": msg`There is no user with this address.`,
  "account.unknown": msg`There is no account with this address.`,
  "mailbox.unknown": msg`The account has no folder with this name.`,
  "file.empty": msg`The file is empty.`,
  "raw.empty": msg`Paste a message or choose a file.`,
  "raw.too_large": msg`The message is larger than 10 MB.`,
  "ip.invalid": msg`Enter an IP address, such as 192.0.2.7.`,
  "rcpt.unknown": msg`This server has no mailbox with this address.`,
  "format.unknown": msg`This isn't a configuration exported by RustPost.`,
  "value.too_long": msg`This is too long.`,
};

export function engineFieldMessage(code: string): MessageDescriptor {
  return FIELD_MESSAGES[code] ?? antispamFieldMessage(code);
}

const ENGINE_PROBLEMS: Record<string, MessageDescriptor> = {
  "engine.unavailable": msg`This server runs without the content filter.`,
  "engine.settings_changed": msg`Someone else changed the settings meanwhile. Reload them and try again.`,
  "bayes.unavailable": msg`This server runs without the Bayesian classifier.`,
  "antispam.engine_unavailable": msg`This server runs without the content filter's model.`,
  "classify.unavailable": msg`This server runs without the local models.`,
  "train.busy": msg`This server is already learning from as many files as it can hold. Wait for those jobs to finish.`,
  "job.ended": msg`The job had already ended.`,
  "quarantine.busy": msg`The message is being released right now. Reload the list in a moment.`,
  "model.dimension_bits": msg`This version was trained with a different number of features than the settings use. Change "Feature bits" back, or train a new version.`,
  "model.unusable": msg`This version can't be loaded by this server (it is damaged or from another version).`,
  "sender.limit": msg`The list of allowed and blocked senders is full.`,
};

/** Text for a failed request of the content filter. */
export function engineProblem(error: unknown): MessageDescriptor {
  if (error instanceof TimeoutError) return msg`The server took too long to answer. Try again.`;
  if (error instanceof NetworkError) return problemMessage(error);
  if (error instanceof ProblemError && ENGINE_PROBLEMS[error.code]) return ENGINE_PROBLEMS[error.code]!;
  if (error instanceof ProblemError && error.status === 413) return msg`The file is too large (at most 100 MB).`;
  return problemMessage(error);
}

export const ANALYZER_LABELS: Record<string, MessageDescriptor> = {
  heuristics: msg`Heuristics`,
  urls: msg`Links`,
  "url-lists": msg`Link blocklists`,
  "url-feeds": msg`Downloaded link lists`,
  bayes: msg`Bayesian classifier`,
  ml: msg`Statistical model`,
  campaign: msg`Campaigns`,
  reputation: msg`Sender reputation`,
  rspamd: msg`Rspamd`,
  llm: msg`Local AI model`,
};

export const ANALYZER_DESCRIPTIONS: Record<string, MessageDescriptor> = {
  heuristics: msg`Structure, text, headers and attachments of the message.`,
  urls: msg`Links that hide where they go, imitate a protected domain or use shorteners.`,
  "url-lists": msg`Asks DNS lists about the domains of links. The only check that waits on the network.`,
  "url-feeds": msg`Compares the hosts of links with lists of dangerous sites that the server downloads, such as CERT Polska's.`,
  bayes: msg`Learns from what users move into and out of Junk.`,
  ml: msg`A trained statistical model of spam and good mail.`,
  campaign: msg`Recognizes messages sent to many people, by their reports.`,
  reputation: msg`What users reported about the sender before.`,
  rspamd: msg`An Rspamd next to the server. Switched on and off by the mode.`,
  llm: msg`A phishing and scam detector that runs on this server. Off until you turn it on.`,
};

export const CATEGORY_LABELS: Record<string, MessageDescriptor> = {
  structure: msg`Structure`,
  content: msg`Content`,
  url: msg`Links`,
  phishing: msg`Phishing`,
  attachment: msg`Attachments`,
  bayes: msg`Bayes`,
  ml: msg`Model`,
  campaign: msg`Campaign`,
  reputation: msg`Reputation`,
  rspamd: msg`Rspamd`,
};

export const DISPOSITION_LABELS: Record<string, MessageDescriptor> = {
  inbox: msg`Inbox`,
  junk: msg`Junk`,
  quarantine: msg`Quarantine`,
  reject: msg`Refused`,
};

/** Why a recipient got its disposition (`decision.reason`). */
export const DECISION_REASONS: Record<string, MessageDescriptor> = {
  allowed: msg`The sender is on the allowed list.`,
  score: msg`The total score reached the threshold.`,
  "content-reject-disabled": msg`The score reached the refusal threshold, but content never refuses mail here, so it went to Junk or quarantine instead.`,
  "recipients-differ": msg`Other recipients accepted the message, so it could not be refused for this one alone.`,
  none: msg`The score stayed below every threshold.`,
  "dmarc-reject": msg`The message fails DMARC and the sender's domain asks to reject it.`,
  "dmarc-quarantine": msg`The message fails DMARC and the sender's domain asks to treat it as junk.`,
  "spf-fail": msg`The sender's domain doesn't allow the sending server (SPF).`,
  dnsbl: msg`The sending server is on a blocklist.`,
  "url-feed": msg`A link goes to a site on a downloaded list of dangerous sites.`,
  blocked: msg`The sender is on the blocked list.`,
};

export const SUPPRESSED_LABELS: Record<string, MessageDescriptor> = {
  group: msg`Not counted: a stronger signal of the same kind counts instead.`,
  observe: msg`Not counted: observation only.`,
};

export const MODE_LABELS: Record<string, MessageDescriptor> = {
  native: msg`Built-in engine only`,
  rspamd: msg`Rspamd decides the content score`,
  hybrid: msg`Both: Rspamd's findings add to the built-in score`,
  shadow: msg`Shadow: one decides, the other is only compared`,
};

export const QUARANTINE_REASONS: Record<string, MessageDescriptor> = {
  score: msg`Score above the quarantine threshold`,
  "content-reject-disabled": msg`Score above the refusal threshold, held instead of refused`,
};
