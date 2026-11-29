import type { ContactCard, EmailAddressEntry, NameComponent } from "@rustpost/jmap-client";
import type { PeopleNameOrder, PeopleSort } from "../settings/store.ts";

/**
 * How People shows and sorts names (contacts.md 7.8). The server sorts; the
 * client only picks which sort key to ask for and how to show a name.
 */

/** Locales whose names are written family name first. */
const FAMILY_FIRST = new Set(["hu", "ja", "ko", "zh", "vi"]);

function language(locale: string): string {
  return locale.toLowerCase().split(/[-_]/)[0] ?? "";
}

export function isFamilyFirst(locale: string): boolean {
  return FAMILY_FIRST.has(language(locale));
}

/** The server sort key: first name, except in family-first locales. */
export function resolveSort(setting: PeopleSort, locale: string): "given" | "surname" {
  if (setting !== "auto") return setting;
  return isFamilyFirst(locale) ? "surname" : "given";
}

export interface NameOrder {
  order: "givenFirst" | "surnameFirst";
  /** True when the user picked the order: it then wins over a card's own display name. */
  explicit: boolean;
}

export function resolveNameOrder(setting: PeopleNameOrder, locale: string): NameOrder {
  if (setting !== "auto") return { order: setting, explicit: true };
  return { order: isFamilyFirst(locale) ? "surnameFirst" : "givenFirst", explicit: false };
}

export interface NameParts {
  title: string;
  given: string;
  given2: string;
  surname: string;
  surname2: string;
  credential: string;
  generation: string;
}

export function nameParts(card: Pick<ContactCard, "name">): NameParts {
  const parts: NameParts = { title: "", given: "", given2: "", surname: "", surname2: "", credential: "", generation: "" };
  for (const component of card.name?.components ?? []) {
    const kind = component.kind as keyof NameParts;
    if (kind in parts && component.value) parts[kind] = parts[kind] ? `${parts[kind]} ${component.value}` : component.value;
  }
  return parts;
}

/** A name built from its parts, in the given order. Empty when there are none. */
export function joinName(parts: Pick<NameParts, "given" | "given2" | "surname" | "surname2">, order: NameOrder["order"]): string {
  const given = [parts.given, parts.given2].filter(Boolean).join(" ");
  const surname = [parts.surname, parts.surname2].filter(Boolean).join(" ");
  if (order === "surnameFirst") return given && surname ? `${surname}, ${given}` : surname || given;
  return [given, surname].filter(Boolean).join(" ");
}

/** The address a contact is written to: `pref` 1 first, else the first one. */
export function preferredEmail(card: Pick<ContactCard, "emails">): string | null {
  const entries = sortedEntries(card.emails);
  return entries[0]?.[1].address ?? null;
}

/** Map entries in card order, the preferred one first. */
export function sortedEntries<T extends { pref?: number | null }>(map: Record<string, T> | null | undefined): [string, T][] {
  return Object.entries(map ?? {})
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => (a.entry[1].pref ?? 100) - (b.entry[1].pref ?? 100) || a.index - b.index)
    .map(({ entry }) => entry);
}

export function organizationName(card: Pick<ContactCard, "organizations">): string {
  return Object.values(card.organizations ?? {})[0]?.name?.trim() ?? "";
}

export function jobTitle(card: Pick<ContactCard, "titles">): string {
  return Object.values(card.titles ?? {}).find((title) => title.kind !== "role")?.name?.trim() ?? "";
}

/**
 * The name People shows for a card: the card's own display name (`FN`)
 * unless the user chose an order, then the parts in that order; else the
 * organization, else the preferred address.
 */
export function contactName(card: Pick<ContactCard, "name" | "organizations" | "emails">, order: NameOrder): string {
  const full = card.name?.full?.trim() ?? "";
  const built = joinName(nameParts(card), order.order);
  if (full && (!order.explicit || !built)) return full;
  return built || full || organizationName(card) || preferredEmail(card) || "";
}

/** One secondary line: the organization, else the preferred address; never the shown name again. */
export function contactSecondary(card: Pick<ContactCard, "name" | "organizations" | "emails">, shown = card.name?.full?.trim() ?? ""): string {
  const organization = organizationName(card);
  const email = preferredEmail(card) ?? "";
  const line = (organization && organization !== shown ? organization : "") || email;
  return line === shown ? "" : line;
}

export function memberCount(card: Pick<ContactCard, "members">): number {
  return Object.keys(card.members ?? {}).length;
}

export function isGroup(card: Pick<ContactCard, "kind">): boolean {
  return card.kind === "group";
}

/** Up to two letters for an avatar. */
export function initialsOf(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : [words[0]];
  return letters
    .map((word) => (word ? Array.from(word)[0] : ""))
    .join("")
    .toLocaleUpperCase();
}

/** Splits "Ana María García" at the last space: first "Ana María", last "García". */
export function splitName(name: string): { given: string; surname: string } {
  const trimmed = name.trim().replace(/\s+/g, " ");
  const at = trimmed.lastIndexOf(" ");
  if (at < 0) return { given: trimmed, surname: "" };
  return { given: trimmed.slice(0, at), surname: trimmed.slice(at + 1) };
}

export function nameComponents(parts: Partial<Record<"title" | "given" | "given2" | "surname" | "credential", string>>): NameComponent[] {
  const order = ["title", "given", "given2", "surname", "credential"] as const;
  return order.flatMap((kind) => {
    const value = parts[kind]?.trim();
    return value ? [{ kind, value }] : [];
  });
}

export function emailEntries(card: Pick<ContactCard, "emails">): [string, EmailAddressEntry][] {
  return sortedEntries(card.emails);
}
