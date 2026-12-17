import type { Address, AddressComponent, ContactCard, EmailAddressEntry, Id, PatchObject, Phone } from "@rustpost/jmap-client";
import { isValidEmail } from "../compose/addresses.ts";
import { jobTitle, nameComponents, nameParts, sortedEntries, splitName } from "./names.ts";

/**
 * The ContactCard/set requests the webmail sends, built as pure functions so
 * they can be checked against section 5.5 of docs/contacts.md. The editor
 * works on a flat draft; a save writes only the top-level properties that
 * changed, and the four keyed maps (emails, phones, addresses, links) whole.
 */

export type EmailType = "work" | "home" | "other";
export type PhoneType = "mobile" | "work" | "home" | "other" | "fax" | "pager";

export interface EmailRow {
  /** The map key it was read under, kept so labels and pref survive. */
  key?: string;
  value: string;
  type: EmailType;
}

export interface PhoneRow {
  key?: string;
  value: string;
  type: PhoneType;
}

export interface AddressRow {
  key?: string;
  type: EmailType;
  street: string;
  locality: string;
  region: string;
  postcode: string;
  country: string;
}

export interface LinkRow {
  key?: string;
  value: string;
}

export interface ContactDraft {
  prefix: string;
  given: string;
  middle: string;
  surname: string;
  suffix: string;
  /** `name.full`; follows the parts until the user edits it. */
  displayName: string;
  displayNameEdited: boolean;
  organization: string;
  department: string;
  title: string;
  emails: EmailRow[];
  phones: PhoneRow[];
  addresses: AddressRow[];
  links: LinkRow[];
  /** Strings so the fields can be empty; the year is optional. */
  birthday: { day: string; month: string; year: string };
  labels: string[];
  notes: string;
}

export function emptyDraft(): ContactDraft {
  return {
    prefix: "",
    given: "",
    middle: "",
    surname: "",
    suffix: "",
    displayName: "",
    displayNameEdited: false,
    organization: "",
    department: "",
    title: "",
    emails: [],
    phones: [],
    addresses: [],
    links: [],
    birthday: { day: "", month: "", year: "" },
    labels: [],
    notes: "",
  };
}

/** The display name the parts suggest: "Prefix Given Middle Surname, Suffix". */
export function suggestedDisplayName(draft: Pick<ContactDraft, "prefix" | "given" | "middle" | "surname" | "suffix">): string {
  const main = [draft.prefix, draft.given, draft.middle, draft.surname].map((part) => part.trim()).filter(Boolean).join(" ");
  return draft.suffix.trim() ? `${main}, ${draft.suffix.trim()}` : main;
}

/** Applies a change to the name parts; the display name follows until edited. */
export function withNamePart(draft: ContactDraft, patch: Partial<Pick<ContactDraft, "prefix" | "given" | "middle" | "surname" | "suffix">>): ContactDraft {
  const next = { ...draft, ...patch };
  return draft.displayNameEdited ? next : { ...next, displayName: suggestedDisplayName(next) };
}

const contextOf = (contexts: EmailAddressEntry["contexts"]): EmailType => (contexts?.work ? "work" : contexts?.private ? "home" : "other");

export function phoneTypeOf(phone: Phone): PhoneType {
  if (phone.features?.mobile) return "mobile";
  if (phone.features?.fax) return "fax";
  if (phone.features?.pager) return "pager";
  return contextOf(phone.contexts) as PhoneType;
}

function component(address: Address, kind: string): string {
  return (address.components ?? []).filter((part) => part.kind === kind).map((part) => part.value).join(" ");
}

/** The editor's draft of an existing card. */
export function cardToDraft(card: Partial<ContactCard>): ContactDraft {
  const parts = nameParts(card as ContactCard);
  const organization = Object.values(card.organizations ?? {})[0];
  const birth = card.anniversaries?.birth?.date ?? Object.values(card.anniversaries ?? {}).find((entry) => entry.kind === "birth")?.date;
  const draft: ContactDraft = {
    prefix: parts.title,
    given: parts.given,
    middle: parts.given2,
    surname: parts.surname,
    suffix: parts.credential,
    displayName: card.name?.full ?? "",
    displayNameEdited: false,
    organization: organization?.name ?? "",
    department: (organization?.units ?? []).map((unit) => unit.name).join(", "),
    title: jobTitle(card as ContactCard),
    emails: sortedEntries(card.emails).map(([key, entry]) => ({ key, value: entry.address, type: contextOf(entry.contexts) })),
    phones: sortedEntries(card.phones).map(([key, entry]) => ({ key, value: entry.number, type: phoneTypeOf(entry) })),
    addresses: sortedEntries(card.addresses).map(([key, entry]) => ({
      key,
      type: contextOf(entry.contexts),
      street: [component(entry, "postOfficeBox"), component(entry, "apartment"), component(entry, "name")].filter(Boolean).join(" "),
      locality: component(entry, "locality"),
      region: component(entry, "region"),
      postcode: component(entry, "postcode"),
      country: component(entry, "country"),
    })),
    links: Object.entries(card.links ?? {}).map(([key, link]) => ({ key, value: link.uri })),
    birthday: { day: birth?.day ? String(birth.day) : "", month: birth?.month ? String(birth.month) : "", year: birth?.year ? String(birth.year) : "" },
    labels: Object.keys(card.keywords ?? {}),
    notes: Object.values(card.notes ?? {})[0]?.note ?? "",
  };
  // A card whose FN is just its parts keeps following them.
  draft.displayNameEdited = Boolean(draft.displayName) && draft.displayName !== suggestedDisplayName(draft);
  if (!draft.displayName) draft.displayName = suggestedDisplayName(draft);
  return draft;
}

/** Whether a website can be written: `http(s)` only (section 5.3). */
export function normaliseLink(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    return url.protocol === "http:" || url.protocol === "https:" ? withScheme : null;
  } catch {
    return null;
  }
}

/** The birthday as numbers, or null when day and month are not both valid. */
export function birthdayOf(draft: Pick<ContactDraft, "birthday">): { day: number; month: number; year?: number } | null {
  const day = Number(draft.birthday.day);
  const month = Number(draft.birthday.month);
  const year = draft.birthday.year.trim() ? Number(draft.birthday.year) : undefined;
  if (!Number.isInteger(day) || !Number.isInteger(month) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (year !== undefined && (!Number.isInteger(year) || year < 1 || year > 9999)) return null;
  return year === undefined ? { day, month } : { day, month, year };
}

export interface DraftProblems {
  /** No name, organization or email: the server refuses it (section 5.5). */
  empty: boolean;
  /** Rows with an address that does not look valid; marked, still allowed. */
  invalidEmails: number[];
  invalidLinks: number[];
  invalidBirthday: boolean;
}

export function draftProblems(draft: ContactDraft): DraftProblems {
  const hasName = [draft.prefix, draft.given, draft.middle, draft.surname, draft.suffix, draft.displayName].some((part) => part.trim());
  const hasEmail = draft.emails.some((row) => row.value.trim());
  const birthdayTyped = Boolean(draft.birthday.day.trim() || draft.birthday.month.trim() || draft.birthday.year.trim());
  return {
    empty: !hasName && !draft.organization.trim() && !hasEmail,
    invalidEmails: draft.emails.flatMap((row, index) => (row.value.trim() && !isValidEmail(row.value) ? [index] : [])),
    invalidLinks: draft.links.flatMap((row, index) => (row.value.trim() && !normaliseLink(row.value) ? [index] : [])),
    invalidBirthday: birthdayTyped && !birthdayOf(draft),
  };
}

/** Blocks saving: emails that look wrong are only marked. */
export function canSave(problems: DraftProblems): boolean {
  return !problems.empty && problems.invalidLinks.length === 0 && !problems.invalidBirthday;
}

const CONTEXTS: Record<EmailType, EmailAddressEntry["contexts"]> = { work: { work: true }, home: { private: true }, other: undefined };

function phoneShape(type: PhoneType): Pick<Phone, "features" | "contexts"> {
  switch (type) {
    case "mobile":
      return { features: { mobile: true } };
    case "fax":
      return { features: { fax: true } };
    case "pager":
      return { features: { pager: true } };
    case "work":
      return { features: { voice: true }, contexts: { work: true } };
    case "home":
      return { features: { voice: true }, contexts: { private: true } };
    default:
      return { features: { voice: true } };
  }
}

function withoutEmpty<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined && entry !== null && entry !== "")) as T;
}

/**
 * The editable properties of a draft, as JSContact. Entries that kept their
 * key and type keep the fields the editor does not show (label, pref).
 */
export function draftToCard(draft: ContactDraft, original: Partial<ContactCard> = {}): Partial<ContactCard> {
  const components = nameComponents({ title: draft.prefix, given: draft.given, given2: draft.middle, surname: draft.surname, credential: draft.suffix });
  const full = draft.displayName.trim() || suggestedDisplayName(draft);
  const keyed = <T>(rows: { key?: string }[], prefix: string, build: (index: number) => T | null): Record<string, T> => {
    const result: Record<string, T> = {};
    const used = new Set<string>();
    rows.forEach((row, index) => {
      const value = build(index);
      if (!value) return;
      let key = row.key && !used.has(row.key) ? row.key : `${prefix}${index + 1}`;
      while (used.has(key)) key = `${key}x`;
      used.add(key);
      result[key] = value;
    });
    return result;
  };
  const emails = keyed<EmailAddressEntry>(draft.emails, "e", (index) => {
    const row = draft.emails[index]!;
    const address = row.value.trim();
    if (!address) return null;
    const before = row.key ? original.emails?.[row.key] : undefined;
    const same = before && contextOf(before.contexts) === row.type;
    return withoutEmpty({ ...(same ? before : {}), address, contexts: same ? before.contexts : CONTEXTS[row.type] });
  });
  const phones = keyed<Phone>(draft.phones, "p", (index) => {
    const row = draft.phones[index]!;
    const number = row.value.trim();
    if (!number) return null;
    const before = row.key ? original.phones?.[row.key] : undefined;
    const same = before && phoneTypeOf(before) === row.type;
    return withoutEmpty({ ...(same ? before : phoneShape(row.type)), number });
  });
  const addresses = keyed<Address>(draft.addresses, "a", (index) => {
    const row = draft.addresses[index]!;
    const parts: AddressComponent[] = (
      [
        ["name", row.street],
        ["locality", row.locality],
        ["region", row.region],
        ["postcode", row.postcode],
        ["country", row.country],
      ] as const
    ).flatMap(([kind, value]) => (value.trim() ? [{ kind, value: value.trim() }] : []));
    if (parts.length === 0) return null;
    const before = row.key ? original.addresses?.[row.key] : undefined;
    const same = before && contextOf(before.contexts) === row.type;
    return withoutEmpty({ ...(same ? before : {}), components: parts, contexts: same ? before.contexts : CONTEXTS[row.type] });
  });
  const links = keyed(draft.links, "l", (index) => {
    const uri = normaliseLink(draft.links[index]!.value);
    return uri ? { uri } : null;
  });
  const birthday = birthdayOf(draft);
  const units = draft.department
    .split(",")
    .map((unit) => unit.trim())
    .filter(Boolean)
    .map((name) => ({ name }));
  const organizationKey = Object.keys(original.organizations ?? {})[0] ?? "o1";
  const titleKey = Object.entries(original.titles ?? {}).find(([, title]) => title.kind !== "role")?.[0] ?? "t1";
  const noteKey = Object.keys(original.notes ?? {})[0] ?? "n1";
  return {
    name: components.length > 0 || full ? { components, full } : null,
    organizations: draft.organization.trim() || units.length > 0 ? { [organizationKey]: withoutEmpty({ name: draft.organization.trim(), units }) } : null,
    titles: draft.title.trim() ? { [titleKey]: { name: draft.title.trim(), kind: "title" } } : null,
    emails: Object.keys(emails).length > 0 ? emails : null,
    phones: Object.keys(phones).length > 0 ? phones : null,
    addresses: Object.keys(addresses).length > 0 ? addresses : null,
    links: Object.keys(links).length > 0 ? links : null,
    anniversaries: birthday ? { birth: { kind: "birth", date: { "@type": "PartialDate", ...birthday } } } : null,
    keywords: draft.labels.length > 0 ? Object.fromEntries(draft.labels.map((label) => [label, true as const])) : null,
    notes: draft.notes.trim() ? { [noteKey]: { note: draft.notes } } : null,
  };
}

/** What a photo field asks for: keep it, remove it, or a new upload. */
export type PhotoChange = { kind: "keep" } | { kind: "remove" } | { kind: "upload"; blobId: Id; mediaType: string };

function photoValue(change: PhotoChange): ContactCard["media"] | undefined {
  if (change.kind === "keep") return undefined;
  if (change.kind === "remove") return null;
  return { photo: { "@type": "Media", kind: "photo", blobId: change.blobId, mediaType: change.mediaType } };
}

/** The creation object for a new individual (section 5.5). */
export function createCard(draft: ContactDraft, addressBookId: Id, photo: PhotoChange = { kind: "keep" }): Record<string, unknown> {
  const body: Record<string, unknown> = { addressBookIds: { [addressBookId]: true }, kind: "individual" };
  for (const [key, value] of Object.entries(draftToCard(draft))) if (value !== null && value !== undefined) body[key] = value;
  const media = photoValue(photo);
  if (media) body.media = media;
  return body;
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The patch for an edit: each top-level property that changed, written
 * whole. Properties the editor does not show are never sent, so the server
 * keeps every vCard line behind them.
 */
export function updatePatch(original: Partial<ContactCard>, draft: ContactDraft, photo: PhotoChange = { kind: "keep" }): PatchObject {
  const next = draftToCard(draft, original);
  const before = draftToCard(cardToDraft(original), original);
  const patch: PatchObject = {};
  for (const [key, value] of Object.entries(next)) {
    // Compare with the card as the editor would have written it, so an
    // untouched field (read in another shape) is not rewritten.
    if (!equal(before[key as keyof ContactCard], value)) patch[key] = value ?? null;
  }
  const media = photoValue(photo);
  if (media !== undefined) patch.media = media;
  return patch;
}

/** JSON pointer escaping for patch paths (RFC 6901). */
export function pointer(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** The patch path that grants, changes or revokes one share (section 5.2). */
export function sharePath(principalId: string): string {
  return `shareWith/${pointer(principalId)}`;
}

/** The member value a webmail group writes for a card: its `urn:uuid:` UID. */
export function memberUri(card: Pick<ContactCard, "uid">): string {
  return card.uid.startsWith("urn:uuid:") ? card.uid : `urn:uuid:${card.uid}`;
}

/** Values that may name this card in a group's `members` (section 2.7). */
export function memberValuesOf(card: Pick<ContactCard, "uid" | "emails">): string[] {
  const bare = card.uid.replace(/^urn:uuid:/, "");
  const values = new Set([card.uid, `urn:uuid:${bare}`]);
  for (const entry of Object.values(card.emails ?? {})) values.add(`mailto:${entry.address.toLowerCase()}`);
  return [...values];
}

/** Adds and removes group members (section 5.5's `members/<uid>` paths). */
export function membersPatch(add: string[], remove: string[] = []): PatchObject {
  const patch: PatchObject = {};
  for (const member of add) patch[`members/${pointer(member)}`] = true;
  for (const member of remove) patch[`members/${pointer(member)}`] = null;
  return patch;
}

/** A new group (vCard 3.0, Apple form on the server). */
export function createGroup(name: string, addressBookId: Id, members: string[] = []): Record<string, unknown> {
  return {
    addressBookIds: { [addressBookId]: true },
    kind: "group",
    name: { full: name.trim() },
    ...(members.length > 0 ? { members: Object.fromEntries(members.map((member) => [member, true])) } : {}),
  };
}

/**
 * "Add to my contacts" from the directory: name, emails, phones, title and
 * department copied into a new draft (section 7.2). The new card gets its
 * own UID from the server.
 */
export function draftFromDirectory(card: Partial<ContactCard>): ContactDraft {
  const source = cardToDraft(card);
  return { ...emptyDraft(), ...source, organization: "", addresses: [], links: [], labels: [], notes: "", birthday: { day: "", month: "", year: "" } };
}

/** "Copy to my contacts" from a shared book: everything the editor knows. */
export function draftFromCopy(card: Partial<ContactCard>): ContactDraft {
  const draft = cardToDraft(card);
  return { ...draft, emails: draft.emails.map(({ value, type }) => ({ value, type })), phones: draft.phones.map(({ value, type }) => ({ value, type })), addresses: draft.addresses.map((row) => ({ ...row, key: undefined })), links: draft.links.map(({ value }) => ({ value })) };
}

/** "Add to contacts" from a name and address: the name split at its last space. */
export function draftFromAddress(name: string | null, email: string): ContactDraft {
  const { given, surname } = splitName(name ?? "");
  const draft = { ...emptyDraft(), given, surname, emails: [{ value: email, type: "other" as const }] };
  return { ...draft, displayName: suggestedDisplayName(draft) };
}

/** The blob id that downloads a card or book as `.vcf` (section 5.8): `N40` → `X40`, `A7` → `XA7`, `G17` → `XG17`. */
export function exportBlobId(id: Id, kind: "card" | "book"): Id {
  if (kind === "book") return `XA${id.replace(/^A/, "")}`;
  if (id.startsWith("G")) return `XG${id.slice(1)}`;
  return `X${id.replace(/^N/, "")}`;
}

/** Whether the card holds data the editor does not show (section 7.2's note). */
export function hasHiddenData(card: Partial<ContactCard>): boolean {
  const parts = nameParts(card as ContactCard);
  const count = (map: Record<string, unknown> | null | undefined) => Object.keys(map ?? {}).length;
  return (
    Boolean(card["rustpost:hasKey"]) ||
    Boolean(parts.surname2 || parts.generation) ||
    count(card.organizations) > 1 ||
    count(card.titles) > 1 ||
    count(card.nicknames) > 0 ||
    count(card.notes) > 1 ||
    Object.values(card.anniversaries ?? {}).some((entry) => entry.kind !== "birth") ||
    [...Object.values(card.emails ?? {}), ...Object.values(card.phones ?? {}), ...Object.values(card.addresses ?? {})].some((entry) => Boolean(entry.label))
  );
}

/**
 * `labels` with the ones in `typed` added. People type lists with commas or
 * semicolons, so these separate labels and never end up in one (they also
 * separate a vCard's CATEGORIES). Trimmed, without empty or repeated ones.
 */
export function addLabels(labels: string[], typed: string | string[]): string[] {
  const parts = (Array.isArray(typed) ? typed : [typed])
    .flatMap((text) => text.split(/[,;]/))
    .map((label) => label.trim())
    .filter(Boolean);
  return [...new Set([...labels, ...parts])];
}
