import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { SieveDiagnostic, SieveSetError } from "@rustpost/jmap-client";
import type { Action, ActionType, Condition, ConditionField, Rule, RuleProblem } from "./sieve.ts";
import type { SaveFailure } from "./store.ts";

/**
 * Every text of the rule editor and the rule list. Summaries are built from
 * one translated template per field, operator and action, and joined with
 * `Intl.ListFormat`, never by concatenating English (sieve.md 7.10).
 */

export const FIELD_LABELS: Record<ConditionField, MessageDescriptor> = {
  from: msg({ message: "From", context: "rule condition" }),
  toCc: msg`To or Cc`,
  subject: msg({ message: "Subject", context: "rule condition" }),
  header: msg`Header`,
  listId: msg`Mailing list`,
  body: msg`Message body`,
  size: msg({ message: "Size", context: "rule condition" }),
  attachment: msg`Has attachment`,
  spam: msg`Spam verdict`,
};

export const OP_LABELS = {
  contains: msg`contains`,
  notContains: msg`doesn't contain`,
  is: msg({ message: "is", context: "rule operator" }),
  isNot: msg`isn't`,
  exists: msg`exists`,
  notExists: msg`doesn't exist`,
  over: msg`larger than`,
  under: msg`smaller than`,
} satisfies Record<string, MessageDescriptor>;

export const ACTION_LABELS: Record<ActionType, MessageDescriptor> = {
  move: msg`Move to folder`,
  copy: msg`Copy to folder`,
  delete: msg`Delete (to Deleted items)`,
  markRead: msg`Mark as read`,
  flag: msg({ message: "Flag", context: "rule action" }),
  keyword: msg`Add keyword`,
  forward: msg`Forward to`,
  discard: msg`Discard permanently`,
};

const MB = "MB";
const KB = "KB";

export function formatSize(bytes: number, locale: string): string {
  const mb = bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0;
  const value = mb ? bytes / (1024 * 1024) : Math.round((bytes / 1024) * 10) / 10;
  try {
    return new Intl.NumberFormat(locale, { style: "unit", unit: mb ? "megabyte" : "kilobyte", maximumFractionDigits: 1 }).format(value);
  } catch {
    return `${value} ${mb ? MB : KB}`;
  }
}

/** Isolates user text (addresses, values, folder paths) inside translated sentences. */
const isolate = (text: string) => `⁨${text}⁩`;

export function conditionSummary(i18n: I18n, condition: Condition, locale: string): string {
  switch (condition.field) {
    case "from":
    case "toCc":
    case "subject":
    case "listId":
    case "body": {
      const value = isolate(condition.value);
      const templates: Record<string, Record<string, MessageDescriptor>> = {
        from: { contains: msg`From contains ${value}`, notContains: msg`From doesn't contain ${value}`, is: msg`From is ${value}`, isNot: msg`From isn't ${value}` },
        toCc: { contains: msg`To or Cc contains ${value}`, notContains: msg`To or Cc doesn't contain ${value}`, is: msg`To or Cc is ${value}`, isNot: msg`To or Cc isn't ${value}` },
        subject: { contains: msg`Subject contains ${value}`, notContains: msg`Subject doesn't contain ${value}`, is: msg`Subject is ${value}`, isNot: msg`Subject isn't ${value}` },
        listId: { contains: msg`Mailing list contains ${value}`, notContains: msg`Mailing list doesn't contain ${value}`, is: msg`Mailing list is ${value}`, isNot: msg`Mailing list isn't ${value}` },
        body: { contains: msg`Body contains ${value}`, notContains: msg`Body doesn't contain ${value}` },
      };
      return i18n._(templates[condition.field]![condition.op]!);
    }
    case "header": {
      const name = isolate(condition.name);
      const value = isolate(condition.value ?? "");
      const templates: Record<string, MessageDescriptor> = {
        contains: msg`Header ${name} contains ${value}`,
        notContains: msg`Header ${name} doesn't contain ${value}`,
        is: msg`Header ${name} is ${value}`,
        isNot: msg`Header ${name} isn't ${value}`,
        exists: msg`Header ${name} exists`,
        notExists: msg`Header ${name} doesn't exist`,
      };
      return i18n._(templates[condition.op]!);
    }
    case "size": {
      const size = formatSize(condition.bytes, locale);
      return condition.op === "over" ? i18n._(msg`Larger than ${size}`) : i18n._(msg`Smaller than ${size}`);
    }
    case "attachment":
      return condition.value ? i18n._(msg`Has an attachment`) : i18n._(msg`Has no attachment`);
    case "spam":
      return condition.value ? i18n._(msg`Is spam`) : i18n._(msg`Is not spam`);
  }
}

export function actionSummary(i18n: I18n, action: Action, folderName: (mailboxId: string, path: string) => string): string {
  switch (action.type) {
    case "move": {
      const folder = isolate(folderName(action.mailboxId, action.path));
      return i18n._(msg`Move to ${folder}`);
    }
    case "copy": {
      const folder = isolate(folderName(action.mailboxId, action.path));
      return i18n._(msg`Copy to ${folder}`);
    }
    case "delete":
      return i18n._(msg({ message: "Delete", context: "rule action" }));
    case "markRead":
      return i18n._(msg`Mark as read`);
    case "flag":
      return i18n._(msg({ message: "Flag", context: "rule action" }));
    case "keyword": {
      const keyword = isolate(action.value);
      return i18n._(msg`Add keyword ${keyword}`);
    }
    case "forward": {
      const addresses = action.to.map(isolate).join(", ");
      return action.keepCopy ? i18n._(msg`Forward to ${addresses}`) : i18n._(msg`Forward to ${addresses} without keeping a copy`);
    }
    case "discard":
      return i18n._(msg`Discard permanently`);
  }
}

function list(locale: string, items: string[], type: "conjunction" | "disjunction" | "unit"): string {
  try {
    return new Intl.ListFormat(locale, { type, style: type === "unit" ? "short" : "long" }).format(items);
  } catch {
    return items.join(", ");
  }
}

/** "From contains news@ · Move to Newsletters, Mark as read". */
export function ruleSummary(i18n: I18n, rule: Rule, locale: string, folderName: (mailboxId: string, path: string) => string): string {
  const conditions = list(locale, rule.conditions.map((condition) => conditionSummary(i18n, condition, locale)), rule.match === "all" ? "conjunction" : "disjunction");
  const exceptions = list(locale, rule.exceptions.map((condition) => conditionSummary(i18n, condition, locale)), "disjunction");
  const when = rule.exceptions.length > 0 ? i18n._(msg`${conditions}, except if ${exceptions}`) : conditions;
  const actions = list(locale, rule.actions.map((action) => actionSummary(i18n, action, folderName)), "unit");
  return i18n._(msg`${when} · ${actions}`);
}

/** The name a new rule gets from its first condition ("From news@"). */
export function defaultRuleName(i18n: I18n, condition: Condition | undefined, locale: string): string {
  if (!condition) return "";
  let name: string;
  switch (condition.field) {
    case "from": {
      const value = condition.value.trim();
      name = i18n._(msg`From ${value}`);
      break;
    }
    case "toCc": {
      const value = condition.value.trim();
      name = i18n._(msg`To ${value}`);
      break;
    }
    case "subject": {
      const value = condition.value.trim();
      name = i18n._(msg`Subject ${value}`);
      break;
    }
    case "listId": {
      const value = condition.value.trim();
      name = i18n._(msg`List ${value}`);
      break;
    }
    case "body": {
      const value = condition.value.trim();
      name = i18n._(msg`Body ${value}`);
      break;
    }
    case "header":
      name = condition.name;
      break;
    case "size": {
      const size = formatSize(condition.bytes, locale);
      name = condition.op === "over" ? i18n._(msg`Larger than ${size}`) : i18n._(msg`Smaller than ${size}`);
      break;
    }
    case "attachment":
      name = condition.value ? i18n._(msg`With attachments`) : i18n._(msg`Without attachments`);
      break;
    case "spam":
      name = condition.value ? i18n._(msg`Spam`) : i18n._(msg`Not spam`);
      break;
  }
  return name.slice(0, 100);
}

export const PROBLEM_LABELS: Record<RuleProblem, MessageDescriptor> = {
  nameRequired: msg`Give the rule a name.`,
  nameTooLong: msg`Use at most 100 characters.`,
  noConditions: msg`Add at least one condition.`,
  noActions: msg`Add at least one action.`,
  valueRequired: msg`Enter a value.`,
  headerName: msg`Enter a header name, such as X-Mailer.`,
  sizeValue: msg`Enter a size larger than 0.`,
  folderRequired: msg`Choose a folder.`,
  keyword: msg`Use letters, digits and symbols without spaces or ( ) { ] % * " \\.`,
  forwardRequired: msg`Enter an address.`,
  forwardTooMany: msg`Forward to at most 4 addresses.`,
  forwardAddress: msg`Enter valid addresses, such as ana@example.org.`,
  forwardOwn: msg`Forwarding to your own address would make a loop.`,
  forwardOff: msg`Forwarding is turned off for your account.`,
  oneDestination: msg`Use only one of Move to folder, Delete and Discard permanently.`,
};

/** The quoted name in an English diagnostic (`unknown command "filein"`). */
function quoted(message: string): string {
  return /"([^"]*)"/.exec(message)?.[1] ?? "";
}

/** A diagnostic in words, by its code (sieve.md 5.6). */
export function diagnosticText(i18n: I18n, diagnostic: SieveDiagnostic): string {
  const name = quoted(diagnostic.message);
  switch (diagnostic.code) {
    case "syntax":
      return i18n._(msg`Syntax error`);
    case "unterminated_string":
      return i18n._(msg`A string is not closed`);
    case "unterminated_comment":
      return i18n._(msg`A comment is not closed`);
    case "bad_encoded_character":
      return i18n._(msg`Invalid encoded character`);
    case "unknown_command":
      return i18n._(msg`Unknown command “${name}”`);
    case "unknown_test":
      return i18n._(msg`Unknown test “${name}”`);
    case "unknown_tag":
      return i18n._(msg`Unknown argument “${name}”`);
    case "unknown_comparator":
      return i18n._(msg`Unknown comparator “${name}”`);
    case "missing_require":
      return i18n._(msg`An extension is used without “require”`);
    case "unsupported_extension":
      return i18n._(msg`The extension “${name}” is not supported`);
    case "bad_argument":
      return i18n._(msg`Invalid argument`);
    case "misplaced_command":
      return i18n._(msg`This command is not allowed here`);
    case "incompatible_arguments":
      return i18n._(msg`These arguments cannot be used together`);
    case "too_large":
      return i18n._(msg`Too large`);
    case "too_deep":
      return i18n._(msg`Nested too deeply`);
    case "too_many_nodes":
      return i18n._(msg`Too many commands and tests`);
    case "too_many_variables":
      return i18n._(msg`Too many variables`);
    case "not_allowed_in_run":
      return i18n._(msg`Not allowed when running on a folder`);
    case "redirect_limit":
      return i18n._(msg`More forwards than are done for one message`);
    case "vacation_clamped":
      return i18n._(msg`The reply interval is outside the allowed range and will be adjusted`);
    case "unknown_mailbox":
      return i18n._(msg`The folder “${name}” does not exist`);
    default:
      return diagnostic.message;
  }
}

export function formatNumber(value: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(value);
}

/** "Line 7, column 5: Unknown command “filein”". */
export function diagnosticLine(i18n: I18n, diagnostic: SieveDiagnostic, locale: string): string {
  const line = formatNumber(diagnostic.line, locale);
  const column = formatNumber(diagnostic.column, locale);
  const text = diagnosticText(i18n, diagnostic);
  return i18n._(msg`Line ${line}, column ${column}: ${text}`);
}

/** Why a save failed, in words. */
export function saveFailureText(i18n: I18n, failure: SaveFailure, locale: string, maxSize: number): string {
  if (failure.kind === "stateMismatch") return i18n._(msg`Your rules were changed elsewhere; showing the latest`);
  if (failure.kind === "network") return i18n._(msg`The server could not be reached. Try again.`);
  return setErrorText(i18n, failure.error, locale, maxSize);
}

export function setErrorText(i18n: I18n, error: SieveSetError, locale: string, maxSize: number): string {
  switch (error.type) {
    case "invalidSieve": {
      const first = error.rustpostDiagnostics?.[0];
      if (first) {
        const detail = diagnosticLine(i18n, first, locale);
        return i18n._(msg`The script has an error. ${detail}`);
      }
      return i18n._(msg`The script has an error.`);
    }
    case "tooLarge": {
      const size = formatSize(maxSize, locale);
      return i18n._(msg`The script is larger than the ${size} allowed.`);
    }
    case "overQuota":
      return i18n._(msg`You have as many scripts as allowed. Delete one first.`);
    case "alreadyExists":
      return i18n._(msg`A script with this name exists already.`);
    case "forbidden":
      return i18n._(msg`Your filters are paused by an administrator.`);
    case "sieveIsActive":
      return i18n._(msg`The active script cannot be deleted.`);
    case "notFound":
      return i18n._(msg`The script no longer exists.`);
    default:
      return i18n._(msg`The change could not be saved. Try again.`);
  }
}
