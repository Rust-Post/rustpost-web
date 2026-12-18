import type { AttachmentPolicy, UpdateAttachmentPolicy } from "../api/attachments.ts";

/** What the form shows and the administrator edits. */
export interface Draft {
  enabled: boolean;
  useDefaults: boolean;
  /**
   * The custom list. Kept while the default list is chosen, so switching back
   * and forth before saving loses nothing; it starts as the list in force.
   * The server stores no custom list with the defaults, so saving them drops it.
   */
  custom: string[];
  blockEncrypted: boolean;
}

/** What an administrator changed from one policy, to apply on another (after a 409). */
export interface Changes {
  enabled?: boolean;
  useDefaults?: boolean;
  blockEncrypted?: boolean;
  /** Extensions added to and removed from the list in force. */
  added: string[];
  removed: string[];
}

const sorted = (list: readonly string[]) => [...new Set(list)].sort();

export function toDraft(policy: AttachmentPolicy): Draft {
  return { enabled: policy.enabled, useDefaults: policy.useDefaults, custom: sorted(policy.extensions), blockEncrypted: policy.blockEncrypted };
}

/** Same meaning: the custom list only counts when it is the one chosen. */
export function sameDraft(a: Draft, b: Draft): boolean {
  if (a.enabled !== b.enabled || a.useDefaults !== b.useDefaults || a.blockEncrypted !== b.blockEncrypted) return false;
  if (a.useDefaults) return true;
  const left = sorted(a.custom);
  const right = sorted(b.custom);
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** The list a draft would put in force. */
export function listOf(draft: Draft, defaults: readonly string[]): string[] {
  return draft.useDefaults ? sorted(defaults) : sorted(draft.custom);
}

export function changesOf(from: AttachmentPolicy, mine: Draft): Changes {
  const before = toDraft(from);
  const changes: Changes = { added: [], removed: [] };
  if (mine.enabled !== before.enabled) changes.enabled = mine.enabled;
  if (mine.useDefaults !== before.useDefaults) changes.useDefaults = mine.useDefaults;
  if (mine.blockEncrypted !== before.blockEncrypted) changes.blockEncrypted = mine.blockEncrypted;
  if (!mine.useDefaults) {
    const was = new Set(from.extensions);
    const now = new Set(mine.custom);
    changes.added = sorted(mine.custom.filter((extension) => !was.has(extension)));
    changes.removed = sorted(from.extensions.filter((extension) => !now.has(extension)));
  }
  return changes;
}

/**
 * Of what an administrator changed, what a policy does not have yet: every change that applying them
 * (`applyChanges`) would still make to it, and nothing else. Turned on or off, and the list chosen,
 * compared with the policy's; a type added that the policy already blocks, or removed that it doesn't,
 * is in it already. A type still to add or remove on a policy that uses the default list makes it a
 * custom list: that is a change too.
 */
export function missingChanges(changes: Changes, policy: AttachmentPolicy): Changes {
  const blocked = new Set(policy.extensions);
  const missing: Changes = {
    added: changes.added.filter((extension) => !blocked.has(extension)),
    removed: changes.removed.filter((extension) => blocked.has(extension)),
  };
  if (changes.enabled !== undefined && changes.enabled !== policy.enabled) missing.enabled = changes.enabled;
  if (changes.useDefaults !== undefined && changes.useDefaults !== policy.useDefaults) missing.useDefaults = changes.useDefaults;
  if (changes.blockEncrypted !== undefined && changes.blockEncrypted !== policy.blockEncrypted) missing.blockEncrypted = changes.blockEncrypted;
  if (policy.useDefaults && (missing.added.length > 0 || missing.removed.length > 0)) missing.useDefaults = false;
  return missing;
}

/** No change at all. */
export function noChanges(changes: Changes): boolean {
  return changes.enabled === undefined && changes.useDefaults === undefined && changes.blockEncrypted === undefined && changes.added.length === 0 && changes.removed.length === 0;
}

/** Applies what an administrator changed on top of another draft. */
export function applyChanges(onto: Draft, changes: Changes, defaults: readonly string[]): Draft {
  const next: Draft = { ...onto, custom: [...onto.custom] };
  if (changes.enabled !== undefined) next.enabled = changes.enabled;
  if (changes.blockEncrypted !== undefined) next.blockEncrypted = changes.blockEncrypted;
  if (changes.useDefaults !== undefined) next.useDefaults = changes.useDefaults;
  if (changes.added.length > 0 || changes.removed.length > 0) {
    // Edits to the list make it a custom one, starting from the list in force.
    const base = listOf(onto, defaults);
    const removed = new Set(changes.removed);
    next.custom = sorted([...base.filter((extension) => !removed.has(extension)), ...changes.added]);
    next.useDefaults = false;
  }
  return next;
}

export function toUpdate(draft: Draft, expectedRevision: number, saveId: string): UpdateAttachmentPolicy {
  return {
    enabled: draft.enabled,
    useDefaults: draft.useDefaults,
    // The server ignores the list with the defaults: send none.
    extensions: draft.useDefaults ? [] : sorted(draft.custom),
    blockEncrypted: draft.blockEncrypted,
    expectedRevision,
    saveId,
  };
}
