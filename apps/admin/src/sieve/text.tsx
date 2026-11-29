import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { fieldErrors } from "../api/http.ts";
import { problemMessage } from "../api/problems.ts";
import type { RedirectPolicy } from "../api/sieve.ts";

/** What each forwarding policy allows, as the forms show it. */
export const REDIRECT_LABELS: Record<RedirectPolicy, MessageDescriptor> = {
  any: msg`Any address`,
  local: msg`Only addresses on this server`,
  off: msg`Off: filters can't forward mail`,
};

export function redirectLabel(policy: string, i18n: { _: (descriptor: MessageDescriptor) => string }): string {
  return policy in REDIRECT_LABELS ? i18n._(REDIRECT_LABELS[policy as RedirectPolicy]) : policy;
}

/** Reads a whole number typed in a form; null when it is not one. */
export function parseWhole(text: string): number | null {
  const cleaned = text.trim();
  if (!/^\d+$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * The server's field errors for the fields a form shows (`value.range` gets
 * the field's own range message), and one message for the rest.
 */
export function sieveErrors(
  error: unknown,
  ranges: Record<string, MessageDescriptor>,
): { fields: Record<string, MessageDescriptor>; form: MessageDescriptor | null } {
  const fields: Record<string, MessageDescriptor> = {};
  let unplaced = false;
  for (const entry of fieldErrors(error)) {
    const range = ranges[entry.field];
    if (range) fields[entry.field] ??= entry.code === "value.range" ? range : msg`This value isn't valid.`;
    else unplaced = true;
  }
  const placed = Object.keys(fields).length > 0;
  return { fields, form: placed && !unplaced ? null : problemMessage(error) };
}
