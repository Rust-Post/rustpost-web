/**
 * The contacts subset of JMAP that the RustPost server implements: JMAP for
 * Contacts (RFC 9610) with JSContact cards (RFC 9553), sharing as RFC 9670
 * describes it, and six RustPost methods. See section 5 of
 * `docs/contacts.md` in the server repository.
 */
import type { Comparator, GetArgs, Id, SetArgs, SetError, UTCDate } from "./types.ts";

/** Needed in `using` for `AddressBook/*` and `ContactCard/*`. */
export const CONTACTS_CAPABILITY = "urn:ietf:params:jmap:contacts";
/**
 * Needed in `using` for `Recipient/*`, `ContactGroup/expand`,
 * `ContactCard/import`, `ContactIndex/get` and `ContactKey/get`.
 */
export const RUSTPOST_CONTACTS_CAPABILITY = "https://rustpost.org/ns/jmap/contacts";

/** `accountCapabilities["urn:ietf:params:jmap:contacts"]`. */
export interface ContactsAccountCapability {
  maxAddressBooksPerCard: number;
  mayCreateAddressBook: boolean;
}

/** `accountCapabilities["https://rustpost.org/ns/jmap/contacts"]` of the own account. */
export interface RustPostContactsCapability {
  /** `dir-<org id>`: the organization's directory account. */
  directoryAccountId: Id;
  maxPhotoSize: number;
  maxImportSize: number;
  maxImportCards: number;
  maxSuggestions: number;
  maxKeyAddresses: number;
  /** The CardDAV root, relative to the server's origin. */
  davUrl: string;
}

/** RFC 9610's four booleans; the server uses three combinations (section 5.2). */
export interface AddressBookRights {
  mayRead: boolean;
  mayWrite: boolean;
  mayShare: boolean;
  mayDelete: boolean;
}

export interface AddressBook {
  id: Id;
  /** A sharee sees its own name if it set one. */
  name: string;
  description: string | null;
  sortOrder: number;
  isDefault: boolean;
  isSubscribed: boolean;
  /** Principal id to rights, for the owner; null for a sharee and the directory. */
  shareWith: Record<Id, AddressBookRights> | null;
  myRights: AddressBookRights;
}

export interface AddressBookSetArgs extends SetArgs {
  /** Destroy the cards of a destroyed book too (default false: `addressBookHasContents`). */
  onDestroyRemoveContents?: boolean;
  onSuccessSetIsDefault?: Id | null;
}

export type NameComponentKind = "title" | "given" | "given2" | "surname" | "surname2" | "credential" | "generation";

export interface NameComponent {
  "@type"?: "NameComponent";
  kind: NameComponentKind | (string & {});
  value: string;
}

export interface Name {
  "@type"?: "Name";
  components?: NameComponent[];
  full?: string;
  isOrdered?: boolean;
}

export type ContactContext = "work" | "private";

export interface Nickname {
  name: string;
}

export interface OrgUnit {
  name: string;
}

export interface Organization {
  name?: string;
  units?: OrgUnit[];
}

export interface Title {
  name: string;
  kind?: "title" | "role";
}

/** An entry of `emails` (named so it does not clash with the mail `EmailAddress`). */
export interface EmailAddressEntry {
  address: string;
  contexts?: Partial<Record<ContactContext, true>> | null;
  pref?: number | null;
  label?: string | null;
}

export type PhoneFeature = "mobile" | "voice" | "fax" | "pager" | "text" | "video";

export interface Phone {
  number: string;
  features?: Partial<Record<PhoneFeature, true>> | null;
  contexts?: Partial<Record<ContactContext, true>> | null;
  pref?: number | null;
  label?: string | null;
}

export type AddressComponentKind = "postOfficeBox" | "apartment" | "name" | "locality" | "region" | "postcode" | "country";

export interface AddressComponent {
  kind: AddressComponentKind | (string & {});
  value: string;
}

export interface Address {
  components?: AddressComponent[];
  /** ISO 3166-1 alpha-2. */
  countryCode?: string | null;
  contexts?: Partial<Record<ContactContext, true>> | null;
  pref?: number | null;
  label?: string | null;
}

export interface PartialDate {
  "@type"?: "PartialDate";
  year?: number;
  month?: number;
  day?: number;
}

export interface Anniversary {
  kind: "birth";
  date: PartialDate;
}

export interface Note {
  note: string;
}

export interface Link {
  uri: string;
}

export interface Media {
  "@type"?: "Media";
  kind: "photo";
  /** `Y<card>` when read; an upload's id when written. */
  blobId: Id;
  mediaType?: string;
}

export type ContactKind = "individual" | "group" | "org" | (string & {});

/** A JSContact Card as the server projects it (section 5.3). */
export interface ContactCard {
  "@type"?: "Card";
  version?: "1.0";
  id: Id;
  addressBookIds: Record<Id, true>;
  uid: string;
  kind: ContactKind;
  created?: UTCDate;
  updated?: UTCDate;
  name?: Name | null;
  nicknames?: Record<string, Nickname> | null;
  organizations?: Record<string, Organization> | null;
  titles?: Record<string, Title> | null;
  emails?: Record<string, EmailAddressEntry> | null;
  phones?: Record<string, Phone> | null;
  addresses?: Record<string, Address> | null;
  anniversaries?: Record<string, Anniversary> | null;
  notes?: Record<string, Note> | null;
  links?: Record<string, Link> | null;
  keywords?: Record<string, true> | null;
  media?: Record<string, Media> | null;
  /** Groups only: member URIs as stored (`urn:uuid:…`, `mailto:…`). */
  members?: Record<string, true> | null;
  "rustpost:hasKey"?: boolean;
}

export type ContactCardProperty = keyof ContactCard;

/** One condition of `ContactCard/query` (section 5.4). */
export interface ContactCardFilterCondition {
  inAddressBook?: Id;
  uid?: string;
  hasMember?: string;
  kind?: ContactKind;
  text?: string;
  name?: string;
  organization?: string;
  /** With an `@`, the exact address; without, a prefix of an address token. */
  email?: string;
  phone?: string;
}

export interface ContactCardFilterOperator {
  operator: "AND" | "OR" | "NOT";
  conditions: ContactCardFilter[];
}

export type ContactCardFilter = ContactCardFilterCondition | ContactCardFilterOperator;

export type ContactSortProperty = "name/given" | "name/surname" | "created" | "updated";

export interface ContactCardQueryArgs {
  accountId: Id;
  filter?: ContactCardFilter;
  sort?: (Comparator & { property: ContactSortProperty })[];
  position?: number;
  /** Default and maximum 500. */
  limit?: number;
  calculateTotal?: boolean;
}

export type ContactCardGetArgs = GetArgs<ContactCardProperty>;

export type ContactCardSetArgs = SetArgs;

/** Where a suggestion (or a key) comes from, after the merge of section 3.4. */
export type ContactSource = "personal" | "shared" | "directory" | "recent";

export interface Suggestion {
  name: string | null;
  /** Null for groups. */
  email: string | null;
  source: ContactSource;
  /** The card's account; null for recent addresses. */
  accountId: Id | null;
  contactId: Id | null;
  isGroup: boolean;
  memberCount: number | null;
}

export interface RecipientSuggestArgs {
  accountId: Id;
  /** 1 to 100 characters. */
  text: string;
  /** Default 8, maximum 20. */
  limit?: number;
}

export interface RecipientSuggestResponse {
  accountId: Id;
  list: Suggestion[];
}

export interface RecipientForgetArgs {
  accountId: Id;
  /** 1 to 100 addresses, or null for every recent address. */
  addresses: string[] | null;
}

export interface RecipientForgetResponse {
  accountId: Id;
  forgotten: number;
}

export interface ContactGroupExpandArgs {
  /** The group's account: own or shared. */
  accountId: Id;
  id: Id;
}

export interface ExpandedMember {
  name: string | null;
  email: string;
  contactId: Id | null;
}

export interface Expansion {
  accountId: Id;
  id: Id;
  members: ExpandedMember[];
  unresolved: number;
}

export type OnDuplicate = "skip" | "replace" | "copy";

export interface ContactCardImportArgs {
  accountId: Id;
  addressBookId: Id;
  /** An upload of a `.vcf`, at most 5 MiB. */
  blobId: Id;
  onDuplicate?: OnDuplicate;
}

export interface ImportReport {
  accountId: Id;
  /** The card's 0-based index in the file to its new id. */
  created: Record<string, Id>;
  skipped: { index: number; uid: string; existingId: Id }[];
  notCreated: Record<string, SetError>;
  oldState: string | null;
  newState: string;
}

export interface ContactIndexGetArgs {
  accountId: Id;
  filter?: ContactCardFilter;
  sort?: "name/given" | "name/surname";
}

export interface LetterIndexEntry {
  /** The first character of the sort key, uppercased; `#` for digits and symbols. */
  letter: string;
  /** The query position of the first card with that letter. */
  position: number;
  count: number;
}

export interface LetterIndex {
  accountId: Id;
  total: number;
  letters: LetterIndexEntry[];
}

export interface ContactKeyGetArgs {
  accountId: Id;
  /** 1 to 100. */
  addresses: string[];
}

export interface ContactKey {
  source: Exclude<ContactSource, "recent">;
  accountId: Id;
  contactId: Id;
  mediaType: string | null;
  /** Base64 for inline keys, else null. */
  data: string | null;
  /** Set for keys given by URI; the server never fetches them. */
  uri: string | null;
}

export interface ContactKeyGetResponse {
  accountId: Id;
  /** Keyed by the addresses as asked; `[]` when nothing was found. */
  list: Record<string, ContactKey[]>;
}
