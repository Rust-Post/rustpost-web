import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { NetworkError, ProblemError, type SetError } from "@rustpost/jmap-client";
import { requestErrorMessage } from "../auth/problems.ts";

/** Translated text for a refused `Mailbox/set` (create, rename, move, delete). */
export function folderErrorMessage(error: SetError): MessageDescriptor {
  switch (error.type) {
    case "mailboxHasEmail":
      return msg`This folder still contains messages.`;
    case "mailboxHasChild":
      return msg`This folder has subfolders. Delete or move them first.`;
    case "forbidden":
      return msg`Special folders can't be renamed, moved or deleted.`;
    case "notFound":
      return msg`This folder no longer exists.`;
    case "invalidProperties":
      if (error.properties?.includes("parentId")) return msg`The folder can't be moved there.`;
      return msg`A folder with this name already exists here.`;
    case "overQuota":
      return msg`You have reached the folder limit.`;
    default:
      return msg`The folder could not be changed. Try again.`;
  }
}

export type RefusalReason = "type" | "encrypted" | "unchecked";

/**
 * Why the server refused a message for one of its files: the data of
 * `forbiddenToSend` (server docs/attachments.md section 3). `path` names the
 * file, outermost first (the attachment, then entries of archives in it);
 * `""` is a part or entry without a name; `[]` is the message itself.
 */
export interface AttachmentRefusal {
  reason: RefusalReason;
  path: string[];
}

const REASONS: readonly RefusalReason[] = ["type", "encrypted", "unchecked"];

/** The refusal's data, when the error carries it in the expected shape. */
export function attachmentRefusal(error: SetError): AttachmentRefusal | null {
  if (error.type !== "forbiddenToSend") return null;
  const data = (error as SetError & { attachmentRefusal?: unknown }).attachmentRefusal;
  if (!data || typeof data !== "object") return null;
  const { reason, path } = data as { reason?: unknown; path?: unknown };
  if (typeof reason !== "string" || !REASONS.includes(reason as RefusalReason)) return null;
  if (!Array.isArray(path) || !path.every((name) => typeof name === "string")) return null;
  return { reason: reason as RefusalReason, path: [...path] };
}

// The server's texts (docs/attachments.md section 3): only recognised, never parsed for names.
const REFUSAL_TEXT = /^(?:5\.7\.1\s+)?(?:attachment type not allowed|password-protected archive not allowed|attachment could not be checked):/;

/** The message itself could not be read through: no one attachment to remove. */
const MESSAGE_UNCHECKED = msg`The message was not sent: it couldn't be checked for dangerous files, for example because it has too many parts. Remove some attachments and send again.`;
// The server's whole text for that case (docs/attachments.md section 3), compared as it is, never parsed.
const MESSAGE_UNCHECKED_TEXT = /^(?:5\.7\.1\s+)?attachment could not be checked: the message$/;
/** A refusal for an attachment without the data that names it (an older server). */
const GENERIC_REFUSAL = msg`The message was not sent because of one of its attachments: a type of file that isn't allowed, a password-protected archive, or a file that couldn't be checked. Remove the attachment and send again.`;

/**
 * What can't be seen in a name: controls, format characters (U+200B, U+FEFF…), separators, combining
 * marks, default-ignorable code points (assigned or not: U+2065, U+FFF0, tags, variation selectors…),
 * and the fillers that render blank (Hangul U+3164, U+115F, U+1160, U+FFA0, Braille U+2800).
 */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Z}\p{Mn}\p{Me}\p{Default_Ignorable_Code_Point}\u3164\u115F\u1160\uFFA0\u2800]/gu;

/** Embeddings and overrides, isolates, and the directional marks (LRM, RLM, ALM). */
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;

/**
 * Double quotation marks a name may hold, each with the single one of the same style. The sentence
 * quotes a name with double marks ("…", «…»): one inside the name would read as the end of the quote,
 * and the rest of the name as part of the sentence.
 */
const DOUBLE_QUOTES: Readonly<Record<string, string>> = {
  '"': "'",
  "\u201C": "\u2018",
  "\u201D": "\u2019",
  "\u201E": "\u201A",
  "\u201F": "\u201B",
  "\u00AB": "\u2039",
  "\u00BB": "\u203A",
  "\uFF02": "\uFF07",
};
const DOUBLE_QUOTE = /["\u201C\u201D\u201E\u201F\u00AB\u00BB\uFF02]/g;

/** What the composer says for a refusal: which file, and why, in the user's language. */
export function refusalText(refusal: AttachmentRefusal, i18n: I18n): string {
  const { path } = refusal;
  if (path.length === 0) {
    return refusal.reason === "unchecked" ? i18n._(MESSAGE_UNCHECKED) : i18n._(GENERIC_REFUSAL);
  }
  // Each name in its own direction (U+2068 … U+2069), without the direction controls it may carry: an override
  // or a stray isolate end in a name can't reorder the sentence or leave the isolate. A name left empty or blank
  // is said as having no name.
  const named = (name: string, unnamed: string) => {
    const clean = name.replace(BIDI_CONTROLS, "").replace(DOUBLE_QUOTE, (mark) => DOUBLE_QUOTES[mark]!);
    // Nothing visible left: no name (the name itself, joiners included, is kept as it is).
    if (clean.replace(INVISIBLE, "") === "") return unnamed;
    const isolated = `\u2068${clean}\u2069`;
    return i18n._(msg`"${isolated}"`);
  };
  const attachment = named(path[0]!, i18n._(msg`an attachment without a name`));
  if (path.length === 1) {
    const file = attachment;
    switch (refusal.reason) {
      case "type":
        return i18n._(msg`The message was not sent: ${file} is a type of file that isn't allowed, such as a program or a script. Remove it and send again.`);
      case "encrypted":
        return i18n._(
          msg`The message was not sent: ${file} is a password-protected archive, which isn't allowed because its contents can't be checked. Remove it, or attach the files without a password, and send again.`,
        );
      case "unchecked":
        return i18n._(
          msg`The message was not sent: ${file} couldn't be checked for dangerous files, for example because it is a damaged or unusual archive. Remove it, or attach the files another way, and send again.`,
        );
    }
  }
  const entry = named(path.at(-1)!, i18n._(msg`a file without a name`));
  // The attachment to remove, named with the article a sentence needs there.
  const toRemove = named(path[0]!, i18n._(msg`the attachment without a name`));
  // Every archive of the chain, innermost first: "b.zip", inside "a.zip".
  let archive = named(path.at(-2)!, path.length === 2 ? i18n._(msg`an attachment without a name`) : i18n._(msg`an archive without a name`));
  for (let index = path.length - 3; index >= 0; index -= 1) {
    const inner = archive;
    const outer = named(path[index]!, index === 0 ? i18n._(msg`an attachment without a name`) : i18n._(msg`an archive without a name`));
    archive = i18n._(msg`${inner}, inside ${outer}`);
  }
  switch (refusal.reason) {
    case "type":
      return i18n._(
        msg`The message was not sent: ${entry}, inside ${archive}, is a type of file that isn't allowed, such as a program or a script. Remove ${toRemove} and send again.`,
      );
    case "encrypted":
      return i18n._(
        msg`The message was not sent: ${entry}, inside ${archive}, is a password-protected archive, which isn't allowed because its contents can't be checked. Remove ${toRemove}, or attach the files without a password, and send again.`,
      );
    case "unchecked":
      return i18n._(
        msg`The message was not sent: ${entry}, inside ${archive}, couldn't be checked for dangerous files, for example because it is damaged or an unusual kind of archive. Remove ${toRemove}, or attach the files another way, and send again.`,
      );
  }
}

/** Translated text for a refused submission: the file and the reason when the server names them. */
export function sendErrorText(error: SetError, i18n: I18n): string {
  const refusal = attachmentRefusal(error);
  if (refusal) return refusalText(refusal, i18n);
  // Data this client can't read (a reason added later): still about an attachment, never "may not send".
  if (error.type === "forbiddenToSend" && (error as SetError & { attachmentRefusal?: unknown }).attachmentRefusal != null) return i18n._(GENERIC_REFUSAL);
  return i18n._(sendErrorMessage(error));
}

/** Translated text for a refused submission (`EmailSubmission/set`) or draft (`Email/set`). */
export function sendErrorMessage(error: SetError): MessageDescriptor {
  // Without the data, a description the server writes for attachments still gets the right words; the
  // message itself unchecked is told not to remove an attachment.
  if (error.type === "forbiddenToSend" && typeof error.description === "string") {
    const description = error.description.trim();
    if (MESSAGE_UNCHECKED_TEXT.test(description)) return MESSAGE_UNCHECKED;
    if (REFUSAL_TEXT.test(description)) return GENERIC_REFUSAL;
  }
  switch (error.type) {
    case "forbiddenFrom":
      return msg`You are not allowed to send from this address. Choose another one in From.`;
    case "noRecipients":
      return msg`Add at least one recipient.`;
    case "tooManyRecipients":
      return msg`This message has too many recipients. The limit is 100.`;
    case "forbiddenToSend":
      return msg`Your account is not allowed to send mail. Contact your administrator.`;
    case "forbiddenMailFrom":
      return msg`The server does not accept this sender address. Choose another one in From.`;
    case "invalidEmail":
      return msg`The message could not be prepared for sending. Check the recipients and attachments, then try again.`;
    case "forbidden":
      return error.properties?.includes("from")
        ? msg`You are not allowed to send from this address. Choose another one in From.`
        : msg`The server refused this message.`;
    case "blobNotFound":
      return msg`An attachment is no longer available. Remove it and attach it again.`;
    case "tooLarge":
      return msg`The message is too large to send.`;
    case "overQuota":
      return msg`Your mailbox is full. Delete some messages and try again.`;
    default:
      return msg`The message could not be sent. Try again.`;
  }
}

/** Translated text for a send whose request failed. Without an answer, the message may be out: sending it again can repeat it. */
export function sendRequestErrorMessage(error: unknown): MessageDescriptor {
  if (error instanceof NetworkError || (error instanceof ProblemError && error.status >= 500)) {
    return msg`The server did not answer, so the message may have been sent. Look in Sent before you send it again.`;
  }
  return requestErrorMessage(error);
}

/** Translated text for a draft that could not be saved. */
export function draftErrorMessage(error: SetError): MessageDescriptor {
  switch (error.type) {
    case "forbidden":
      return msg`The draft could not be saved: the From address is not yours.`;
    case "blobNotFound":
      return msg`The draft could not be saved: an attachment is no longer available.`;
    case "overQuota":
      return msg`The draft could not be saved: your mailbox is full.`;
    case "tooLarge":
      return msg`The draft could not be saved: the attachments are over the size limit. Remove some of them.`;
    case "crypto.noOwnKey":
      return msg`The draft could not be saved: an encrypted draft needs your own key. Turn off Encrypt, or add a key.`;
    default:
      return msg`The draft could not be saved.`;
  }
}
