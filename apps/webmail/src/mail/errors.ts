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

/** Translated text for a refused submission (`EmailSubmission/set`) or draft (`Email/set`). */
export function sendErrorMessage(error: SetError): MessageDescriptor {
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
