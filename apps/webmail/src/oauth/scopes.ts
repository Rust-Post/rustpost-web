import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

export interface ScopeText {
  /** What the app may do, as a checkbox label. */
  label: MessageDescriptor;
  description: MessageDescriptor;
  /** A few words, for lists of scopes. */
  short: MessageDescriptor;
}

/** The scope that acts outside the mailbox; asked for apart and never pre-ticked. */
export const SEND_SCOPE = "mail:send";

/** The scopes this webmail can describe (docs/mcp.md 5.3). Others show by their raw name. */
const SCOPES: Readonly<Record<string, ScopeText>> = {
  "mail:read": {
    label: msg`Read your mail`,
    description: msg`See your folders, and search and read your messages.`,
    short: msg`Read mail`,
  },
  "mail:write": {
    label: msg`Organize your mail and save drafts`,
    description: msg`Mark, flag and move messages, and save drafts. It can move messages to Deleted items, but it cannot delete them permanently.`,
    short: msg`Organize mail and save drafts`,
  },
  [SEND_SCOPE]: {
    label: msg`Send mail as you`,
    description: msg`Send messages from your address, to anyone.`,
    short: msg`Send mail as you`,
  },
  // docs/virtual-folders.md 6: notes land in the notes folder only, and need no other scope.
  "folders:write": {
    label: msg`Write notes for you`,
    description: msg`Leave briefs, summaries, notes and task lists in your AI folder. On its own, this does not let it read your mail.`,
    short: msg`Write notes`,
  },
};

export function scopeText(scope: string): ScopeText | null {
  return Object.hasOwn(SCOPES, scope) ? (SCOPES[scope] ?? null) : null;
}

/**
 * Ticked when the page opens: the scopes that stay inside the mailbox. Sending
 * and any scope this webmail cannot describe wait for the user to tick them.
 */
export function tickedByDefault(scope: string): boolean {
  return scope !== SEND_SCOPE && scopeText(scope) !== null;
}
