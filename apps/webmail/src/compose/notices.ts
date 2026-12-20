import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

/**
 * The notice on sending when the parts are too large (rule 10 of
 * DraftController): it names the limit the controller says holds the message
 * back, that of the message or that of the one upload of a signed or
 * encrypted message.
 */
export function tooLargeNotice(passes: "message" | "upload" | null, limits: { message: string; upload: string }): MessageDescriptor {
  if (passes === "upload") {
    const limit = limits.upload;
    return msg`Signed or encrypted, the message would be larger than ${limit}. Remove some attachments or images.`;
  }
  const limit = limits.message;
  return msg`Some attachments or images do not fit in the ${limit} limit per message. Remove some of them.`;
}
