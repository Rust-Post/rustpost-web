import type { MessageDescriptor } from "@lingui/core";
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

/** Why the server refused a message for one of its files (server docs/attachments.md section 3). */
export interface AttachmentRefusal {
  reason: RefusalReason;
  /** The attachment as sent, or null for one without a name (the server says "unnamed attachment"). */
  attachment: string | null;
  /** The file inside it (the innermost one, for archives in archives) when the refusal is about an entry. */
  entry: string | null;
  /** The message itself could not be read through (the server says "the message"). */
  message: boolean;
}

// The server's texts (docs/attachments.md section 3): read, never shown.
const TYPE_TEXT = "attachment type not allowed: ";
const ENCRYPTED_TEXT = "password-protected archive not allowed: ";
const UNCHECKED_TEXT = "attachment could not be checked: ";
const UNNAMED = "unnamed attachment";
const WHOLE_MESSAGE = "the message";
const REASONS: readonly [string, RefusalReason][] = [
  [TYPE_TEXT, "type"],
  [ENCRYPTED_TEXT, "encrypted"],
  [UNCHECKED_TEXT, "unchecked"],
];
const CONTAINS = " (contains ";

/** "a.zip (contains b.zip (contains run.js))" as ["a.zip", "b.zip", "run.js"]. */
function chainOf(name: string): string[] {
  const at = name.indexOf(CONTAINS);
  if (at <= 0 || !name.endsWith(")")) return [name];
  return [name.slice(0, at), ...chainOf(name.slice(at + CONTAINS.length, -1))];
}

/**
 * Reads the server's reason for refusing a message for one of its files:
 * `forbiddenToSend` whose description is one of the three texts of
 * docs/attachments.md section 3 (an SMTP code may come first), with the
 * `(contains …)` chain of an entry inside archives and the names the server
 * uses for an attachment without a name and for the message itself.
 */
export function attachmentRefusal(error: SetError): AttachmentRefusal | null {
  if (error.type !== "forbiddenToSend" || typeof error.description !== "string") return null;
  const text = error.description.trim().replace(/^5\.7\.1\s+/, "");
  const known = REASONS.find(([prefix]) => text.startsWith(prefix));
  if (!known) return null;
  const [prefix, reason] = known;
  const name = text.slice(prefix.length).trim();
  if (!name) return null;
  if (name === WHOLE_MESSAGE) return { reason, attachment: null, entry: null, message: true };
  const chain = chainOf(name);
  const outer = chain[0]!;
  return { reason, attachment: outer === UNNAMED ? null : outer, entry: chain.length > 1 ? chain.at(-1)! : null, message: false };
}

/** What the composer says for a refusal: which file, and why, in the user's language. */
export function refusalMessage(refusal: AttachmentRefusal): MessageDescriptor {
  const { attachment, entry } = refusal;
  switch (refusal.reason) {
    case "type":
      if (entry !== null && attachment !== null)
        return msg`The message was not sent: "${entry}", inside "${attachment}", is a type of file that isn't allowed, such as a program or a script. Remove "${attachment}" and send again.`;
      if (entry !== null)
        return msg`The message was not sent: "${entry}", inside an attachment without a name, is a type of file that isn't allowed, such as a program or a script. Remove that attachment and send again.`;
      if (attachment !== null)
        return msg`The message was not sent: "${attachment}" is a type of file that isn't allowed, such as a program or a script. Remove it and send again.`;
      return msg`The message was not sent: an attachment without a name is a type of file that isn't allowed, such as a program or a script. Remove it and send again.`;
    case "encrypted":
      if (entry !== null && attachment !== null)
        return msg`The message was not sent: "${entry}", inside "${attachment}", is a password-protected archive, which isn't allowed because its contents can't be checked. Remove "${attachment}", or attach the files without a password, and send again.`;
      if (entry !== null)
        return msg`The message was not sent: "${entry}", inside an attachment without a name, is a password-protected archive, which isn't allowed because its contents can't be checked. Remove that attachment, or attach the files without a password, and send again.`;
      if (attachment !== null)
        return msg`The message was not sent: "${attachment}" is a password-protected archive, which isn't allowed because its contents can't be checked. Remove it, or attach the files without a password, and send again.`;
      return msg`The message was not sent: an attachment without a name is a password-protected archive, which isn't allowed because its contents can't be checked. Remove it, or attach the files without a password, and send again.`;
    case "unchecked":
      if (refusal.message)
        return msg`The message was not sent: it couldn't be checked for dangerous files, for example because it has too many parts. Remove some attachments and send again.`;
      if (entry !== null && attachment !== null)
        return msg`The message was not sent: "${entry}", inside "${attachment}", couldn't be checked for dangerous files, for example because it is damaged or an unusual kind of archive. Remove "${attachment}", or attach the files another way, and send again.`;
      if (entry !== null)
        return msg`The message was not sent: "${entry}", inside an attachment without a name, couldn't be checked for dangerous files, for example because it is damaged or an unusual kind of archive. Remove that attachment and send again.`;
      if (attachment !== null)
        return msg`The message was not sent: "${attachment}" couldn't be checked for dangerous files, for example because it is a damaged or unusual archive. Remove it, or attach the files another way, and send again.`;
      return msg`The message was not sent: an attachment without a name couldn't be checked for dangerous files, for example because it is a damaged or unusual archive. Remove it and send again.`;
  }
}

/** Translated text for a refused submission (`EmailSubmission/set`) or draft (`Email/set`). */
export function sendErrorMessage(error: SetError): MessageDescriptor {
  const refusal = attachmentRefusal(error);
  if (refusal) return refusalMessage(refusal);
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
    case "crypto.noOwnKey":
      return msg`The draft could not be saved: an encrypted draft needs your own key. Turn off Encrypt, or add a key.`;
    default:
      return msg`The draft could not be saved.`;
  }
}
