import type { AddressBookRights, ContactCard, Suggestion } from "@rustpost/jmap-client";
import { USERS } from "./calendarData.ts";
import {
  AVATAR_COLORS,
  BOOK_SEEDS,
  DIRECTORY_ACCOUNT_ID,
  DIRECTORY_DOMAIN,
  RECENT_SEEDS,
  cardSeeds,
  directorySeeds,
  fakeUuid,
  type CardFields,
  type DirectorySeed,
} from "./contactsData.ts";
import { ACCOUNT_ID } from "./data.ts";
import { canDraw, initialsPng } from "./png.ts";
import { parseVcf, writeVcard, type VcardVersion } from "./vcard.ts";

/**
 * The contacts half of the mock server: every method of section 5 of
 * docs/contacts.md, answered from memory for the signed-in demo user, with
 * books shared by two colleagues (one read-write, one read-only), a
 * directory of 2,000 entries, recent recipients fed by mock sends, and
 * `.vcf` import and export.
 */

type Json = Record<string, unknown>;
type SetError = { type: string; description?: string; properties?: string[]; existingId?: string };

export const CONTACTS = "urn:ietf:params:jmap:contacts";
export const RUSTPOST_CONTACTS = "https://rustpost.org/ns/jmap/contacts";
const PRINCIPALS_OWNER = "urn:ietf:params:jmap:principals:owner";
export const DIRECTORY_ACCOUNT = DIRECTORY_ACCOUNT_ID;
const DIRECTORY_BOOK = "AD";

const MAX_BOOKS = 50;
const MAX_CARDS = 50_000;
const MAX_SHARES = 100;
const MAX_MEMBERS = 5000;
const MAX_PHOTO = 256 * 1024;
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_CARDS = 5000;
const MAX_QUERY = 500;
const MAX_RECENT = 500;
const DAY = 86_400_000;

class Failure extends Error {
  readonly error: SetError;
  constructor(error: SetError) {
    super(error.type);
    this.error = error;
  }
}

const fail = (type: string, properties?: string[], description?: string): never => {
  throw new Failure({ type, ...(properties ? { properties } : {}), ...(description ? { description } : {}) });
};

const clone = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

// Folding and tokens (section 2.9) ------------------------------------------------

/** NFKD, combining marks removed, lowercase, ß as ss. */
export function fold(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/ß/g, "ss");
}

function words(text: string): string[] {
  return fold(text)
    .split(/[\s\-'.,]+/)
    .filter(Boolean);
}

const cut = (token: string) => token.slice(0, 64);

interface CardIndex {
  display: string;
  sortGiven: string;
  sortSurname: string;
  tokens: Set<string>;
  /** Tokens that start the display name, the given name, the surname or an email (short queries). */
  startTokens: Set<string>;
  nameTokens: Set<string>;
  nameStartTokens: Set<string>;
  orgTokens: Set<string>;
  emails: string[];
  emailTokens: Set<string>;
  phones: string[];
}

function emailPieces(address: string): string[] {
  const lower = address.toLowerCase();
  const local = lower.split("@")[0] ?? lower;
  return [lower, local, ...local.split(/[._\-+]/).filter(Boolean)];
}

function component(card: Pick<ContactCard, "name">, kind: string): string {
  return (card.name?.components ?? []).filter((part) => part.kind === kind).map((part) => part.value).join(" ").trim();
}

/** FN, or the name built from its parts, else the organization, else the first email (section 5.3). */
export function displayNameOf(card: Partial<ContactCard>): string {
  const full = card.name?.full?.trim();
  if (full) return full;
  const built = [component(card, "title"), component(card, "given"), component(card, "given2"), component(card, "surname"), component(card, "credential")].filter(Boolean).join(" ");
  if (built) return built;
  const org = Object.values(card.organizations ?? {})[0]?.name?.trim();
  if (org) return org;
  return Object.values(card.emails ?? {})[0]?.address ?? "";
}

function indexCard(card: Partial<ContactCard>): CardIndex {
  const display = displayNameOf(card);
  const given = component(card, "given");
  const surname = component(card, "surname");
  const personal = card.kind !== "group" && (given || surname);
  const sortGiven = fold(personal ? [given, surname].filter(Boolean).join(" ") : display);
  const sortSurname = fold(personal ? [surname, given].filter(Boolean).join(" ") : display);
  const nameWords = [...words(display), ...(card.name?.components ?? []).flatMap((part) => words(part.value)), ...Object.values(card.nicknames ?? {}).flatMap((nick) => words(nick.name))];
  const org = Object.values(card.organizations ?? {})[0];
  const orgWords = org ? [...words(org.name ?? ""), ...(org.units ?? []).flatMap((unit) => words(unit.name))] : [];
  const emails = Object.values(card.emails ?? {}).map((email) => email.address.toLowerCase());
  const emailTokens = emails.flatMap(emailPieces);
  const phones = Object.values(card.phones ?? {}).map((phone) => phone.number.replace(/\D/g, "")).filter(Boolean);
  const tokens = [...nameWords, cut(fold(display)), ...orgWords, ...emailTokens, ...phones].map(cut).slice(0, 200);
  const first = (text: string) => words(text)[0];
  const starts = [first(display), cut(fold(display)), first(given), first(surname)].filter((token): token is string => Boolean(token));
  return {
    display,
    sortGiven,
    sortSurname,
    tokens: new Set(tokens),
    startTokens: new Set([...starts, ...emails]),
    nameTokens: new Set(nameWords.map(cut)),
    nameStartTokens: new Set(starts),
    orgTokens: new Set(orgWords.map(cut)),
    emails,
    emailTokens: new Set(emailTokens),
    phones,
  };
}

/** Word-prefix matching: every query word starts some token; 1–2 character queries only match starting tokens. */
function matches(tokens: Set<string>, startTokens: Set<string>, query: string): boolean {
  const wanted = words(query);
  if (wanted.length === 0) return false;
  const short = fold(query).replace(/\s/g, "").length <= 2;
  const pool = short ? startTokens : tokens;
  return wanted.every((word) => [...pool].some((token) => token.startsWith(word)));
}

/** "#" for anything that does not start with a letter; such keys sort first. */
function letterOf(key: string): string {
  const first = [...key][0];
  return first && /\p{L}/u.test(first) ? first.toUpperCase() : "#";
}

function compareKeys(a: string, b: string): number {
  const rank = (key: string) => (letterOf(key) === "#" ? 0 : 1);
  return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
}

/** JPEG, PNG, GIF or WebP by their first bytes. */
export function imageType(bytes: Uint8Array): string | null {
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value);
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}

// Storage -------------------------------------------------------------------------

interface BookShare {
  access: "read" | "write";
  name: string | null;
  sortOrder: number;
  isSubscribed: boolean;
}

interface StoredBook {
  id: string;
  owner: string;
  name: string;
  description: string | null;
  sortOrder: number;
  isDefault: boolean;
  shares: Map<string, BookShare>;
}

type Photo = { kind: "generated"; letters: string; color: string } | { kind: "upload"; type: string; data: Uint8Array };

interface StoredCard {
  /** The JSContact fields as stored, with `id`, `addressBookIds`, `uid`, times; no `media` or `rustpost:hasKey`. */
  card: ContactCard;
  owner: string;
  version: VcardVersion;
  photo: Photo | null;
  keys: { mediaType: string; data: string }[];
  index: CardIndex;
}

interface DirectoryEntry extends DirectorySeed {
  id: number;
  updated: string;
  index: CardIndex;
  card: ContactCard;
}

export interface RecentRecipient {
  address: string;
  name: string | null;
  sendCount: number;
  firstSentAt: number;
  lastSentAt: number;
}

export interface MockContactsOptions {
  now: () => number;
  /** Uploaded blobs of the mock server (photos, `.vcf` files). */
  blob: (id: string) => { type: string; data: ArrayBuffer } | undefined;
  /** Accounts the session lists for other reasons (calendars), for `accountNotSupportedByMethod`. */
  sessionAccounts?: () => string[];
}

const READ_RIGHTS: AddressBookRights = { mayRead: true, mayWrite: false, mayShare: false, mayDelete: false };
const WRITE_RIGHTS: AddressBookRights = { mayRead: true, mayWrite: true, mayShare: false, mayDelete: false };

/** Properties a client may write on a card (section 5.3). */
const WRITABLE = new Set([
  "addressBookIds", "uid", "kind", "name", "nicknames", "organizations", "titles", "emails", "phones", "addresses", "anniversaries", "notes",
  "links", "keywords", "media", "members",
]);
const SERVER_SET = new Set(["id", "created", "updated", "rustpost:hasKey"]);
const IGNORED = new Set(["@type", "version"]);
const ALL_PROPERTIES = [
  "@type", "version", "id", "addressBookIds", "uid", "kind", "created", "updated", "name", "nicknames", "organizations", "titles", "emails", "phones",
  "addresses", "anniversaries", "notes", "links", "keywords", "media", "members", "rustpost:hasKey",
] as const;
const MAP_PREFIX: Record<string, string> = { emails: "e", phones: "p", addresses: "a", links: "l" };

function rekey<T>(map: Record<string, T> | null | undefined, prefix: string): Record<string, T> {
  return Object.fromEntries(Object.values(map ?? {}).map((value, index) => [`${prefix}${index + 1}`, value]));
}

function isoDate(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function pick(object: Json, properties: unknown): Json {
  if (!Array.isArray(properties)) return object;
  const wanted = new Set(["id", ...properties.filter((property): property is string => typeof property === "string")]);
  return Object.fromEntries(Object.entries(object).filter(([key]) => wanted.has(key)));
}

function unescapePointer(segment: string): string {
  return segment.replace(/~1/g, "/").replace(/~0/g, "~");
}

const principalId = (accountId: string) => `P${accountId}`;

interface SetResult {
  created: Record<string, Json>;
  updated: Record<string, Json | null>;
  destroyed: string[];
  notCreated: Record<string, SetError>;
  notUpdated: Record<string, SetError>;
  notDestroyed: Record<string, SetError>;
}

export class MockContacts {
  #options: MockContactsOptions;
  #books: StoredBook[] = [];
  #cards = new Map<string, StoredCard>();
  #directory: DirectoryEntry[] = [];
  #directorySorted: Record<"given" | "surname", DirectoryEntry[]> = { given: [], surname: [] };
  #recent = new Map<string, RecentRecipient>();
  #bookCounter = 0;
  #cardCounter = 0;
  #uidCounter = 0;
  #bookState = new Map<string, number>();
  #cardState = new Map<string, number>();

  constructor(options: MockContactsOptions) {
    this.#options = options;
    this.#seed();
  }

  // Session ---------------------------------------------------------------------

  ownCapabilities(): Json {
    return {
      [CONTACTS]: { maxAddressBooksPerCard: 1, mayCreateAddressBook: true },
      [RUSTPOST_CONTACTS]: {
        directoryAccountId: DIRECTORY_ACCOUNT,
        maxPhotoSize: MAX_PHOTO,
        maxImportSize: MAX_IMPORT_BYTES,
        maxImportCards: MAX_IMPORT_CARDS,
        maxSuggestions: 20,
        maxKeyAddresses: 100,
        davUrl: "/dav/",
      },
    };
  }

  /** Owners who share at least one book with the demo user. */
  sharers(): string[] {
    return [...new Set(this.#books.filter((book) => book.shares.has(ACCOUNT_ID)).map((book) => book.owner))];
  }

  /** One session account per sharer, to merge with the calendar's. */
  sharedAccounts(): Record<string, { name: string; isReadOnly: boolean; accountCapabilities: Json }> {
    return Object.fromEntries(
      this.sharers().map((owner) => {
        const user = USERS.find((candidate) => candidate.accountId === owner);
        const shares = this.#books.filter((book) => book.owner === owner).flatMap((book) => book.shares.get(ACCOUNT_ID) ?? []);
        return [
          owner,
          {
            name: user?.login ?? owner,
            isReadOnly: shares.every((share) => share.access === "read"),
            accountCapabilities: {
              [CONTACTS]: { maxAddressBooksPerCard: 1, mayCreateAddressBook: false },
              [PRINCIPALS_OWNER]: { accountIdForPrincipal: owner, principalId: principalId(owner) },
            },
          },
        ];
      }),
    );
  }

  directoryAccount(): Json {
    return {
      [DIRECTORY_ACCOUNT]: {
        name: "Directory",
        isPersonal: false,
        isReadOnly: true,
        accountCapabilities: { [CONTACTS]: { maxAddressBooksPerCard: 1, mayCreateAddressBook: false } },
      },
    };
  }

  handles(name: string): boolean {
    return /^(AddressBook|ContactCard|ContactIndex|ContactGroup|ContactKey|Recipient)\//.test(name);
  }

  // Test hooks --------------------------------------------------------------------

  booksOf(accountId: string): StoredBook[] {
    return this.#books.filter((book) => book.owner === accountId);
  }

  cardsOf(accountId: string, bookId?: string): ContactCard[] {
    return [...this.#cards.values()].filter((stored) => stored.owner === accountId && (!bookId || stored.card.addressBookIds[bookId])).map((stored) => this.#project(stored));
  }

  card(id: string): ContactCard | undefined {
    const stored = this.#cards.get(id);
    return stored ? this.#project(stored) : undefined;
  }

  /** The card with this exact name in a book of the account (for tests). */
  cardByName(accountId: string, name: string): ContactCard | undefined {
    const stored = [...this.#cards.values()].find((candidate) => candidate.owner === accountId && candidate.index.display === name);
    return stored ? this.#project(stored) : undefined;
  }

  recent(): RecentRecipient[] {
    return [...this.#recent.values()].sort((a, b) => b.lastSentAt - a.lastSentAt);
  }

  directoryEntries(): readonly DirectorySeed[] {
    return this.#directory;
  }

  /** The stored vCard version of a card, and for groups their stored form. */
  storedVersion(id: string): VcardVersion | undefined {
    return this.#cards.get(id)?.version;
  }

  /** Records the envelope recipients of a sent message (section 2.10). */
  recordSent(recipients: { address: string; name: string | null }[]): void {
    const now = this.#options.now();
    for (const { address, name } of recipients) {
      const key = address.trim().toLowerCase();
      if (!key) continue;
      const row = this.#recent.get(key);
      if (row) {
        row.sendCount++;
        row.lastSentAt = now;
        if (name) row.name = name;
      } else {
        this.#recent.set(key, { address: key, name: name || null, sendCount: 1, firstSentAt: now, lastSentAt: now });
      }
    }
    if (this.#recent.size > MAX_RECENT) {
      const oldest = [...this.#recent.values()].sort((a, b) => a.lastSentAt - b.lastSentAt).slice(0, this.#recent.size - MAX_RECENT);
      for (const row of oldest) this.#recent.delete(row.address);
    }
  }

  /** May the demo user upload into this account (photos, imports)? */
  mayUploadTo(accountId: string): boolean {
    if (accountId === ACCOUNT_ID) return true;
    return this.#books.some((book) => book.owner === accountId && book.shares.get(ACCOUNT_ID)?.access === "write");
  }

  // Seeds -----------------------------------------------------------------------

  #nextBookId(): string {
    return `A${++this.#bookCounter}`;
  }

  #newUid(): string {
    return `urn:uuid:${fakeUuid(++this.#uidCounter, 0x5eed)}`;
  }

  #seed() {
    const now = this.#options.now();
    const keyToBook = new Map<string, StoredBook>();
    for (const [index, seed] of BOOK_SEEDS.entries()) {
      const book: StoredBook = {
        id: this.#nextBookId(),
        owner: seed.owner,
        name: seed.name,
        description: seed.description ?? null,
        sortOrder: seed.isDefault ? 0 : index,
        isDefault: seed.isDefault ?? false,
        shares: new Map(Object.entries(seed.shares ?? {}).map(([grantee, access]) => [grantee, { access, name: null, sortOrder: 0, isSubscribed: true }])),
      };
      keyToBook.set(seed.key, book);
      this.#books.push(book);
    }
    const seeds = cardSeeds();
    const uids = new Map<string, string>();
    for (const seed of seeds) if (seed.key) uids.set(seed.key, this.#newUid());
    for (const seed of seeds) {
      const book = keyToBook.get(seed.book)!;
      const id = `N${++this.#cardCounter}`;
      const stamp = isoDate(now - (seed.age ?? 30) * DAY);
      const members = seed.fields.kind === "group" ? Object.fromEntries([...(seed.memberKeys ?? []).map((key) => uids.get(key)!), ...(seed.extraMembers ?? [])].map((member) => [member, true as const])) : undefined;
      const card: ContactCard = {
        ...clone(seed.fields),
        id,
        addressBookIds: { [book.id]: true },
        uid: (seed.key ? uids.get(seed.key) : undefined) ?? this.#newUid(),
        kind: seed.fields.kind,
        created: stamp,
        updated: stamp,
        ...(members ? { members } : {}),
      };
      const index = indexCard(card);
      const given = component(card, "given");
      const surname = component(card, "surname");
      const letters = fold(`${[...given][0] ?? ""}${[...surname][0] ?? ""}`).toUpperCase();
      const photo: Photo | null = seed.photo && letters && canDraw(letters) ? { kind: "generated", letters, color: AVATAR_COLORS[this.#cardCounter % AVATAR_COLORS.length]! } : null;
      this.#cards.set(id, { card, owner: book.owner, version: seed.version ?? "3.0", photo, keys: seed.keys ?? [], index });
    }
    for (const [index, seed] of directorySeeds().entries()) {
      const id = index + 1;
      const updated = isoDate(now - ((index * 37) % 400) * DAY);
      const card = this.#directoryCard(seed, id, updated);
      this.#directory.push({ ...seed, id, updated, card, index: indexCard(card) });
    }
    const visible = this.#directory.filter((entry) => !entry.hidden && !entry.disabled);
    this.#directorySorted = {
      given: [...visible].sort((a, b) => compareKeys(a.index.sortGiven, b.index.sortGiven) || a.id - b.id),
      surname: [...visible].sort((a, b) => compareKeys(a.index.sortSurname, b.index.sortSurname) || a.id - b.id),
    };
    for (const seed of RECENT_SEEDS) {
      const last = now - seed.lastSentDaysAgo * DAY;
      this.#recent.set(seed.address, { address: seed.address, name: seed.name, sendCount: seed.sendCount, firstSentAt: last - 200 * DAY, lastSentAt: last });
    }
  }

  #directoryCard(seed: DirectorySeed, id: number, updated: string): ContactCard {
    const components = [
      ...(seed.givenName ? [{ kind: "given", value: seed.givenName }] : []),
      ...(seed.surname ? [{ kind: "surname", value: seed.surname }] : []),
    ];
    const phones: NonNullable<ContactCard["phones"]> = {};
    if (seed.workPhone) phones.p1 = { number: seed.workPhone, features: { voice: true }, contexts: { work: true } };
    if (seed.mobilePhone) phones[seed.workPhone ? "p2" : "p1"] = { number: seed.mobilePhone, features: { mobile: true } };
    return {
      "@type": "Card",
      version: "1.0",
      id: `G${id}`,
      addressBookIds: { [DIRECTORY_BOOK]: true },
      uid: `urn:uuid:${seed.accountId}`,
      kind: "individual",
      updated,
      name: { ...(components.length ? { components } : {}), full: seed.displayName, isOrdered: false },
      emails: Object.fromEntries(seed.emails.map((address, index) => [`e${index + 1}`, { address, contexts: { work: true }, ...(index === 0 ? { pref: 1 } : {}) }])),
      phones,
      titles: seed.title ? { t1: { name: seed.title, kind: "title" } } : null,
      organizations: seed.department ? { o1: { name: DIRECTORY_DOMAIN, units: [{ name: seed.department }] } } : null,
      nicknames: null,
      addresses: null,
      anniversaries: null,
      notes: null,
      links: null,
      keywords: null,
      media: null,
      members: null,
      "rustpost:hasKey": seed.hasKeys,
    };
  }

  // Access -------------------------------------------------------------------------

  #account(accountId: string): { kind: "own" } | { kind: "shared"; owner: string } | { kind: "directory" } {
    if (accountId === ACCOUNT_ID) return { kind: "own" };
    if (accountId === DIRECTORY_ACCOUNT) return { kind: "directory" };
    if (this.sharers().includes(accountId)) return { kind: "shared", owner: accountId };
    if (this.#options.sessionAccounts?.().includes(accountId)) throw new Error("accountNotSupportedByMethod");
    throw new Error("accountNotFound");
  }

  /** The books of an account as the demo user sees them. */
  #visibleBooks(accountId: string): StoredBook[] {
    if (accountId === ACCOUNT_ID) return this.#books.filter((book) => book.owner === ACCOUNT_ID);
    return this.#books.filter((book) => book.owner === accountId && book.shares.has(ACCOUNT_ID));
  }

  #rights(book: StoredBook): AddressBookRights {
    if (book.owner === ACCOUNT_ID) return { mayRead: true, mayWrite: true, mayShare: true, mayDelete: !book.isDefault };
    return book.shares.get(ACCOUNT_ID)?.access === "write" ? { ...WRITE_RIGHTS } : { ...READ_RIGHTS };
  }

  #readable(stored: StoredCard): boolean {
    const bookId = Object.keys(stored.card.addressBookIds)[0];
    const book = this.#books.find((candidate) => candidate.id === bookId);
    return Boolean(book && (book.owner === ACCOUNT_ID || book.shares.has(ACCOUNT_ID)));
  }

  #bookOf(stored: StoredCard): StoredBook {
    const bookId = Object.keys(stored.card.addressBookIds)[0];
    return this.#books.find((candidate) => candidate.id === bookId)!;
  }

  #cardsInAccount(accountId: string): StoredCard[] {
    const books = new Set(this.#visibleBooks(accountId).map((book) => book.id));
    return [...this.#cards.values()].filter((stored) => books.has(Object.keys(stored.card.addressBookIds)[0] ?? ""));
  }

  #state(map: Map<string, number>, owner: string): string {
    return String(map.get(owner) ?? 1);
  }

  #bump(map: Map<string, number>, owner: string) {
    map.set(owner, (map.get(owner) ?? 1) + 1);
  }

  // Dispatch -----------------------------------------------------------------------

  call(name: string, args: Json, created: Map<string, string>, using: ReadonlySet<string>): [string, Json][] {
    const rustpostMethod = /^(ContactIndex|ContactGroup|ContactKey|Recipient)\//.test(name) || name === "ContactCard/import";
    if (!using.has(rustpostMethod ? RUSTPOST_CONTACTS : CONTACTS)) throw new Error("unknownMethod");
    if (["AddressBook/changes", "ContactCard/changes", "ContactCard/queryChanges"].includes(name)) throw new Error("cannotCalculateChanges");
    const known = [
      "AddressBook/get", "AddressBook/set", "ContactCard/get", "ContactCard/query", "ContactCard/set", "ContactCard/import", "ContactIndex/get",
      "ContactGroup/expand", "ContactKey/get", "Recipient/suggest", "Recipient/forget",
    ];
    if (!known.includes(name)) throw new Error("unknownMethod");
    const accountId = String(args.accountId ?? "");
    const account = this.#account(accountId);
    if (account.kind === "directory" && !["AddressBook/get", "AddressBook/set", "ContactCard/get", "ContactCard/query", "ContactCard/set", "ContactIndex/get"].includes(name)) {
      throw new Error("accountNotSupportedByMethod");
    }
    if (account.kind !== "own" && ["Recipient/suggest", "Recipient/forget", "ContactKey/get"].includes(name)) throw new Error("accountNotSupportedByMethod");
    switch (name) {
      case "AddressBook/get":
        return [[name, this.#bookGet(accountId, args)]];
      case "AddressBook/set":
        return [[name, this.#bookSet(accountId, args, created)]];
      case "ContactCard/get":
        return [[name, this.#cardGet(accountId, args, created)]];
      case "ContactCard/query":
        return [[name, this.#cardQuery(accountId, args)]];
      case "ContactCard/set":
        return [[name, this.#cardSet(accountId, args, created)]];
      case "ContactCard/import":
        return [[name, this.#import(accountId, args)]];
      case "ContactIndex/get":
        return [[name, this.#index(accountId, args)]];
      case "ContactGroup/expand":
        return [[name, this.#expand(accountId, args)]];
      case "ContactKey/get":
        return [[name, this.#keys(args)]];
      case "Recipient/suggest":
        return [[name, this.#suggest(args)]];
      case "Recipient/forget":
        return [[name, this.#forget(args)]];
    }
    throw new Error("unknownMethod");
  }

  // Address books --------------------------------------------------------------------

  #bookView(book: StoredBook): Json {
    if (book.owner === ACCOUNT_ID) {
      const shareWith = book.shares.size
        ? Object.fromEntries([...book.shares].map(([grantee, share]) => [principalId(grantee), share.access === "write" ? { ...WRITE_RIGHTS } : { ...READ_RIGHTS }]))
        : null;
      return { id: book.id, name: book.name, description: book.description, sortOrder: book.sortOrder, isDefault: book.isDefault, isSubscribed: true, shareWith, myRights: this.#rights(book) };
    }
    const share = book.shares.get(ACCOUNT_ID)!;
    return { id: book.id, name: share.name ?? book.name, description: book.description, sortOrder: share.sortOrder, isDefault: false, isSubscribed: share.isSubscribed, shareWith: null, myRights: this.#rights(book) };
  }

  #bookGet(accountId: string, args: Json): Json {
    if (accountId === DIRECTORY_ACCOUNT) {
      const book = { id: DIRECTORY_BOOK, name: "Directory", description: null, sortOrder: 0, isDefault: false, isSubscribed: true, shareWith: null, myRights: { ...READ_RIGHTS } };
      const ids = args.ids as string[] | null | undefined;
      const list = !ids || ids.includes(DIRECTORY_BOOK) ? [pick(book, args.properties)] : [];
      return { accountId, state: "1", list, notFound: (ids ?? []).filter((id) => id !== DIRECTORY_BOOK) };
    }
    const books = this.#visibleBooks(accountId);
    const ids = args.ids as string[] | null | undefined;
    const list = books.filter((book) => !ids || ids.includes(book.id)).map((book) => pick(this.#bookView(book), args.properties));
    const notFound = (ids ?? []).filter((id) => !books.some((book) => book.id === id));
    const owner = accountId;
    return { accountId, state: this.#state(this.#bookState, owner), list, notFound };
  }

  #parseRights(value: unknown, field: string): "read" | "write" {
    if (!value || typeof value !== "object") fail("invalidProperties", [field]);
    const rights = value as Partial<AddressBookRights>;
    if (rights.mayRead !== true || rights.mayShare === true || rights.mayDelete === true) fail("invalidProperties", [field]);
    return rights.mayWrite === true ? "write" : "read";
  }

  #grantee(principal: string, field: string): string {
    const user = USERS.find((candidate) => principalId(candidate.accountId) === principal);
    if (!user) fail("invalidProperties", [field], "Unknown principal");
    if (user!.accountId === ACCOUNT_ID) fail("invalidProperties", [field], "A book cannot be shared with its owner");
    return user!.accountId;
  }

  #checkBookName(name: unknown): string {
    if (typeof name !== "string" || !name.trim() || new TextEncoder().encode(name).length > 255 || /\p{Cc}/u.test(name)) fail("invalidProperties", ["name"]);
    return (name as string).trim();
  }

  #bookSet(accountId: string, args: Json, created: Map<string, string>): Json {
    const directory = accountId === DIRECTORY_ACCOUNT;
    const owner = accountId;
    const oldState = directory ? "1" : this.#state(this.#bookState, owner);
    if (typeof args.ifInState === "string" && args.ifInState !== oldState) throw new Error("stateMismatch");
    const result = this.#emptySet();
    let changed = false;
    const resolve = (id: string) => (id.startsWith("#") ? (created.get(id.slice(1)) ?? id) : id);
    const books = directory ? [] : this.#visibleBooks(accountId);
    const find = (id: string) => books.find((book) => book.id === id) ?? fail("notFound");
    for (const [creationId, raw] of Object.entries((args.create ?? {}) as Record<string, Json>)) {
      try {
        if (directory || accountId !== ACCOUNT_ID) fail("forbidden");
        const unknown = Object.keys(raw).filter((key) => !["name", "description", "sortOrder", "shareWith"].includes(key));
        if (unknown.length) fail("invalidProperties", unknown);
        if (this.booksOf(ACCOUNT_ID).length >= MAX_BOOKS) fail("overQuota");
        const name = this.#checkBookName(raw.name);
        const shares = new Map<string, BookShare>();
        for (const [principal, rights] of Object.entries((raw.shareWith ?? {}) as Json)) {
          shares.set(this.#grantee(principal, "shareWith"), { access: this.#parseRights(rights, "shareWith"), name: null, sortOrder: 0, isSubscribed: true });
        }
        const book: StoredBook = {
          id: this.#nextBookId(),
          owner: ACCOUNT_ID,
          name,
          description: typeof raw.description === "string" ? raw.description : null,
          sortOrder: typeof raw.sortOrder === "number" ? raw.sortOrder : this.#books.length,
          isDefault: false,
          shares,
        };
        this.#books.push(book);
        created.set(creationId, book.id);
        result.created[creationId] = { id: book.id, isDefault: false, isSubscribed: true, myRights: this.#rights(book) };
        changed = true;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        result.notCreated[creationId] = error.error;
      }
    }
    for (const [rawId, patch] of Object.entries((args.update ?? {}) as Record<string, Json>)) {
      try {
        if (directory) fail("forbidden");
        const book = find(resolve(rawId));
        const answer: Json = {};
        if (book.owner === ACCOUNT_ID) {
          const next = { name: book.name, description: book.description, sortOrder: book.sortOrder, shares: new Map(book.shares) };
          let sharesChanged = false;
          for (const [path, value] of Object.entries(patch)) {
            const [top, ...rest] = path.split("/").map(unescapePointer);
            if (top === "shareWith" && rest.length === 1) {
              const grantee = this.#grantee(rest[0]!, "shareWith");
              if (value === null) next.shares.delete(grantee);
              else next.shares.set(grantee, { ...(next.shares.get(grantee) ?? { name: null, sortOrder: 0, isSubscribed: true }), access: this.#parseRights(value, "shareWith") });
              sharesChanged = true;
            } else if (rest.length > 0) fail("invalidPatch", [path]);
            else if (top === "name") next.name = this.#checkBookName(value);
            else if (top === "description") next.description = typeof value === "string" ? value : value === null ? null : fail("invalidProperties", ["description"]);
            else if (top === "sortOrder") next.sortOrder = typeof value === "number" ? value : fail("invalidProperties", ["sortOrder"]);
            else if (top === "shareWith") {
              next.shares = new Map();
              for (const [principal, rights] of Object.entries((value ?? {}) as Json)) {
                const grantee = this.#grantee(principal, "shareWith");
                next.shares.set(grantee, { ...(book.shares.get(grantee) ?? { name: null, sortOrder: 0, isSubscribed: true }), access: this.#parseRights(rights, "shareWith") });
              }
              sharesChanged = true;
            } else if (top === "isSubscribed" && value === true) {
              // Always true for the owner.
            } else fail("invalidProperties", [top ?? path]);
          }
          if (next.shares.size > MAX_SHARES) fail("invalidProperties", ["shareWith"]);
          book.name = next.name;
          book.description = next.description;
          book.sortOrder = next.sortOrder;
          book.shares = next.shares;
          if (sharesChanged) answer.shareWith = this.#bookView(book).shareWith;
        } else {
          const share = book.shares.get(ACCOUNT_ID)!;
          const next = { ...share };
          for (const [path, value] of Object.entries(patch)) {
            if (path === "name") next.name = value === null ? null : this.#checkBookName(value);
            else if (path === "sortOrder") next.sortOrder = typeof value === "number" ? value : fail("invalidProperties", ["sortOrder"]);
            else if (path === "isSubscribed") next.isSubscribed = typeof value === "boolean" ? value : fail("invalidProperties", ["isSubscribed"]);
            else fail("forbidden", [path]);
          }
          book.shares.set(ACCOUNT_ID, next);
        }
        result.updated[rawId] = Object.keys(answer).length ? answer : null;
        changed = true;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        result.notUpdated[rawId] = error.error;
      }
    }
    for (const rawId of (args.destroy ?? []) as string[]) {
      try {
        if (directory) fail("forbidden");
        const book = find(resolve(rawId));
        if (book.owner !== ACCOUNT_ID || book.isDefault) fail("forbidden");
        const cards = [...this.#cards.values()].filter((stored) => stored.card.addressBookIds[book.id]);
        if (cards.length > 0 && args.onDestroyRemoveContents !== true) fail("addressBookHasContents");
        for (const stored of cards) this.#cards.delete(stored.card.id);
        if (cards.length > 0) this.#bump(this.#cardState, ACCOUNT_ID);
        this.#books = this.#books.filter((candidate) => candidate !== book);
        result.destroyed.push(rawId);
        changed = true;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        result.notDestroyed[rawId] = error.error;
      }
    }
    if (typeof args.onSuccessSetIsDefault === "string" && accountId === ACCOUNT_ID) {
      const target = this.booksOf(ACCOUNT_ID).find((book) => book.id === resolve(args.onSuccessSetIsDefault as string));
      if (target) {
        for (const book of this.booksOf(ACCOUNT_ID)) book.isDefault = book === target;
        changed = true;
      }
    }
    if (changed) this.#bump(this.#bookState, owner);
    return { accountId, oldState, newState: directory ? "1" : this.#state(this.#bookState, owner), ...this.#finishSet(result) };
  }

  #emptySet(): SetResult {
    return { created: {}, updated: {}, destroyed: [], notCreated: {}, notUpdated: {}, notDestroyed: {} };
  }

  #finishSet(result: SetResult): Json {
    const orNull = (value: Record<string, unknown>) => (Object.keys(value).length ? value : null);
    return {
      created: orNull(result.created),
      updated: orNull(result.updated),
      destroyed: result.destroyed.length ? result.destroyed : null,
      notCreated: orNull(result.notCreated),
      notUpdated: orNull(result.notUpdated),
      notDestroyed: orNull(result.notDestroyed),
    };
  }

  // Cards: reading -------------------------------------------------------------------

  #project(stored: StoredCard): ContactCard {
    const card = clone(stored.card) as unknown as Json;
    for (const property of ALL_PROPERTIES) if (!(property in card)) card[property] = null;
    card["@type"] = "Card";
    card.version = "1.0";
    const number = stored.card.id.slice(1);
    card.media = stored.photo ? { photo: { "@type": "Media", kind: "photo", blobId: `Y${number}`, mediaType: stored.photo.kind === "upload" ? stored.photo.type : "image/png" } } : null;
    card["rustpost:hasKey"] = stored.keys.length > 0;
    if (stored.card.kind !== "group") card.members = null;
    return card as unknown as ContactCard;
  }

  #cardGet(accountId: string, args: Json, created: Map<string, string>): Json {
    const ids = args.ids as string[] | null | undefined;
    if (Array.isArray(ids) && ids.length > MAX_QUERY) throw new Error("requestTooLarge");
    if (accountId === DIRECTORY_ACCOUNT) {
      const visible = this.#directorySorted.given;
      const list = ids ? ids.flatMap((id) => visible.find((entry) => `G${entry.id}` === id)?.card ?? []) : visible.map((entry) => entry.card);
      return { accountId, state: "1", list: list.map((card) => pick(clone(card) as unknown as Json, args.properties)), notFound: (ids ?? []).filter((id) => !list.some((card) => card.id === id)) };
    }
    const inAccount = this.#cardsInAccount(accountId);
    const resolve = (id: string) => (id.startsWith("#") ? (created.get(id.slice(1)) ?? id) : id);
    const list: Json[] = [];
    const notFound: string[] = [];
    for (const rawId of ids ?? inAccount.map((stored) => stored.card.id)) {
      const stored = inAccount.find((candidate) => candidate.card.id === resolve(rawId));
      if (stored) list.push(pick(this.#project(stored) as unknown as Json, args.properties));
      else notFound.push(rawId);
    }
    return { accountId, state: this.#state(this.#cardState, accountId), list, notFound };
  }

  /** One filter over the index of a card (own, shared or directory). */
  #matchFilter(filter: unknown, card: ContactCard, index: CardIndex, directory: boolean, depth = 0): boolean {
    if (!filter || typeof filter !== "object") return true;
    const value = filter as Json;
    if ("operator" in value) {
      if (depth >= 3) throw new Error("unsupportedFilter");
      const conditions = (value.conditions ?? []) as unknown[];
      if (!Array.isArray(conditions)) throw new Error("invalidArguments");
      switch (value.operator) {
        case "AND":
          return conditions.every((condition) => this.#matchFilter(condition, card, index, directory, depth + 1));
        case "OR":
          return conditions.some((condition) => this.#matchFilter(condition, card, index, directory, depth + 1));
        case "NOT":
          return !conditions.some((condition) => this.#matchFilter(condition, card, index, directory, depth + 1));
        default:
          throw new Error("unsupportedFilter");
      }
    }
    const allowed = directory ? ["inAddressBook", "uid", "text", "name", "email", "phone", "kind"] : ["inAddressBook", "uid", "hasMember", "kind", "text", "name", "organization", "email", "phone"];
    for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error("unsupportedFilter");
    for (const [key, raw] of Object.entries(value)) {
      if (typeof raw !== "string") throw new Error("invalidArguments");
      switch (key) {
        case "inAddressBook":
          if (!card.addressBookIds[raw]) return false;
          break;
        case "uid":
          if (card.uid !== raw) return false;
          break;
        case "hasMember":
          if (!card.members?.[raw]) return false;
          break;
        case "kind":
          if (card.kind !== raw) return false;
          break;
        case "text":
          if (!matches(index.tokens, index.startTokens, raw)) return false;
          break;
        case "name":
          if (!matches(index.nameTokens, index.nameStartTokens, raw)) return false;
          break;
        case "organization":
          if (!matches(index.orgTokens, index.orgTokens, raw)) return false;
          break;
        case "email": {
          const needle = raw.trim().toLowerCase();
          if (needle.includes("@") ? !index.emails.includes(needle) : ![...index.emailTokens].some((token) => token.startsWith(fold(needle)))) return false;
          break;
        }
        case "phone": {
          const digits = raw.replace(/\D/g, "");
          if (!digits || !index.phones.some((phone) => phone.startsWith(digits))) return false;
          break;
        }
      }
    }
    return true;
  }

  #sortOf(args: Json): { by: "given" | "surname" | "created" | "updated"; ascending: boolean } {
    const sort = args.sort as { property?: string; isAscending?: boolean }[] | undefined;
    if (sort === undefined || sort === null) return { by: "given", ascending: true };
    if (!Array.isArray(sort) || sort.length !== 1) throw new Error("unsupportedSort");
    const map: Record<string, "given" | "surname" | "created" | "updated"> = { "name/given": "given", "name/surname": "surname", created: "created", updated: "updated" };
    const by = map[sort[0]?.property ?? ""];
    if (!by) throw new Error("unsupportedSort");
    return { by, ascending: sort[0]?.isAscending !== false };
  }

  /** The sorted matches of a query: `[card, index]` pairs. */
  #run(accountId: string, filter: unknown, sort: { by: "given" | "surname" | "created" | "updated"; ascending: boolean }): ContactCard[] {
    if (accountId === DIRECTORY_ACCOUNT) {
      const base = sort.by === "surname" ? this.#directorySorted.surname : this.#directorySorted.given;
      let list = base.filter((entry) => this.#matchFilter(filter, entry.card, entry.index, true));
      if (sort.by === "created" || sort.by === "updated") list = [...list].sort((a, b) => a.updated.localeCompare(b.updated) || a.id - b.id);
      if (!sort.ascending) list = [...list].reverse();
      return list.map((entry) => entry.card);
    }
    const key = (stored: StoredCard) => (sort.by === "surname" ? stored.index.sortSurname : stored.index.sortGiven);
    const number = (stored: StoredCard) => Number(stored.card.id.slice(1));
    const list = this.#cardsInAccount(accountId)
      .filter((stored) => this.#matchFilter(filter, stored.card, stored.index, false))
      .sort((a, b) =>
        sort.by === "created" || sort.by === "updated"
          ? (a.card[sort.by] ?? "").localeCompare(b.card[sort.by] ?? "") || number(a) - number(b)
          : compareKeys(key(a), key(b)) || number(a) - number(b),
      );
    if (!sort.ascending) list.reverse();
    return list.map((stored) => stored.card);
  }

  #sortKeyOf(card: ContactCard, by: "given" | "surname"): string {
    if (card.id.startsWith("G")) {
      const entry = this.#directory[Number(card.id.slice(1)) - 1]!;
      return by === "surname" ? entry.index.sortSurname : entry.index.sortGiven;
    }
    const stored = this.#cards.get(card.id)!;
    return by === "surname" ? stored.index.sortSurname : stored.index.sortGiven;
  }

  #cardQuery(accountId: string, args: Json): Json {
    if (args.anchor !== undefined) throw new Error("invalidArguments");
    const sort = this.#sortOf(args);
    const list = this.#run(accountId, args.filter, sort);
    const position = Math.max(0, Number(args.position ?? 0) || 0);
    const limit = Math.min(MAX_QUERY, Math.max(0, Number(args.limit ?? MAX_QUERY) || 0));
    const ids = list.slice(position, position + limit).map((card) => card.id);
    return {
      accountId,
      queryState: accountId === DIRECTORY_ACCOUNT ? "1" : this.#state(this.#cardState, accountId),
      canCalculateChanges: false,
      position,
      ids,
      ...(args.calculateTotal ? { total: list.length } : {}),
    };
  }

  #index(accountId: string, args: Json): Json {
    const sortName = args.sort ?? "name/given";
    if (sortName !== "name/given" && sortName !== "name/surname") throw new Error("unsupportedSort");
    const by = sortName === "name/surname" ? "surname" : "given";
    const list = this.#run(accountId, args.filter, { by, ascending: true });
    const letters: { letter: string; position: number; count: number }[] = [];
    list.forEach((card, position) => {
      const letter = letterOf(this.#sortKeyOf(card, by));
      const last = letters[letters.length - 1];
      if (last?.letter === letter) last.count++;
      else letters.push({ letter, position, count: 1 });
    });
    return { accountId, total: list.length, letters };
  }

  // Cards: writing --------------------------------------------------------------------

  #photoFrom(value: unknown, current: Photo | null, cardNumber: string | null): Photo | null {
    if (value === null || value === undefined) return null;
    if (typeof value !== "object") fail("invalidProperties", ["media"]);
    const entries = Object.entries(value as Json);
    if (entries.length === 0) return null;
    if (entries.length !== 1 || entries[0]![0] !== "photo") fail("invalidProperties", ["media"]);
    const media = entries[0]![1] as Json | null;
    if (!media || typeof media.blobId !== "string" || (media.kind !== undefined && media.kind !== "photo")) fail("invalidProperties", ["media"]);
    const blobId = (media as Json).blobId as string;
    if (cardNumber && blobId === `Y${cardNumber}`) return current;
    const blob = this.#options.blob(blobId);
    if (!blob) fail("invalidProperties", ["media"], "Unknown blob");
    const bytes = new Uint8Array(blob!.data);
    const type = imageType(bytes);
    if (!type) fail("invalidProperties", ["media"], "The photo must be JPEG, PNG, GIF or WebP");
    if (bytes.length > MAX_PHOTO) fail("tooLarge", ["media"], "The photo is over 256 KiB");
    return { kind: "upload", type: type!, data: bytes };
  }

  /** Checks the fields a card ends up with (section 5.3 limits). */
  #validate(card: ContactCard, owner: string) {
    const count = (map: Record<string, unknown> | null | undefined) => Object.keys(map ?? {}).length;
    if (count(card.emails) > 20 || Object.values(card.emails ?? {}).some((email) => typeof email?.address !== "string")) fail("invalidProperties", ["emails"]);
    if (count(card.phones) > 20 || Object.values(card.phones ?? {}).some((phone) => typeof phone?.number !== "string")) fail("invalidProperties", ["phones"]);
    if (count(card.addresses) > 10) fail("invalidProperties", ["addresses"]);
    if (count(card.links) > 10 || Object.values(card.links ?? {}).some((link) => typeof link?.uri !== "string" || !/^https?:\/\//i.test(link.uri))) fail("invalidProperties", ["links"]);
    if (Object.values(card.notes ?? {}).some((note) => typeof note?.note !== "string" || note.note.length > 32_768)) fail("invalidProperties", ["notes"]);
    if (card.anniversaries && Object.entries(card.anniversaries).some(([key, value]) => key !== "birth" || value?.kind !== "birth")) fail("invalidProperties", ["anniversaries"]);
    if (card.name !== undefined && card.name !== null && typeof card.name !== "object") fail("invalidProperties", ["name"]);
    if (card.nicknames && count(card.nicknames) > 1) card.nicknames = Object.fromEntries(Object.entries(card.nicknames).slice(0, 1));
    if (card.kind === "group") {
      const members = Object.keys(card.members ?? {});
      if (members.length > MAX_MEMBERS) fail("invalidProperties", ["members"]);
      const bookId = Object.keys(card.addressBookIds)[0];
      const sameBook = [...this.#cards.values()].filter((stored) => stored.owner === owner && stored.card.addressBookIds[bookId ?? ""]);
      for (const member of members) {
        if (/^mailto:/i.test(member)) continue;
        const bare = member.replace(/^urn:uuid:/i, "");
        if (!sameBook.some((stored) => stored.card.uid === member || stored.card.uid === bare || stored.card.uid === `urn:uuid:${bare}`)) fail("invalidProperties", ["members"], "Members must be cards of the same address book");
      }
    } else {
      if (card.members && count(card.members) > 0) fail("invalidProperties", ["members"]);
      const hasName = Boolean(card.name && (card.name.full?.trim() || (card.name.components ?? []).some((part) => part.value.trim())));
      if (!hasName && count(card.organizations) === 0 && count(card.emails) === 0) fail("invalidProperties", ["name", "organizations", "emails"], "A contact needs a name, an organization or an email");
    }
  }

  #writableBook(accountId: string, bookId: string | undefined): StoredBook {
    const book = this.#visibleBooks(accountId).find((candidate) => candidate.id === bookId);
    if (!book) fail("invalidProperties", ["addressBookIds"]);
    if (!this.#rights(book!).mayWrite) fail("forbidden", undefined, "The address book is read-only");
    return book!;
  }

  #byUid(owner: string, uid: string): StoredCard | undefined {
    return [...this.#cards.values()].find((stored) => stored.owner === owner && stored.card.uid === uid);
  }

  #mapsOf(card: ContactCard): Json {
    return { emails: card.emails ?? {}, phones: card.phones ?? {}, addresses: card.addresses ?? {}, links: card.links ?? {} };
  }

  #store(card: ContactCard, owner: string, version: VcardVersion, photo: Photo | null, keys: StoredCard["keys"]) {
    for (const [property, prefix] of Object.entries(MAP_PREFIX)) {
      const key = property as "emails" | "phones" | "addresses" | "links";
      if (card[key]) (card as unknown as Json)[key] = rekey(card[key] as Record<string, unknown>, prefix);
    }
    this.#cards.set(card.id, { card, owner, version, photo, keys, index: indexCard(card) });
  }

  #cardSet(accountId: string, args: Json, created: Map<string, string>): Json {
    const directory = accountId === DIRECTORY_ACCOUNT;
    const owner = accountId;
    const oldState = directory ? "1" : this.#state(this.#cardState, owner);
    if (typeof args.ifInState === "string" && args.ifInState !== oldState) throw new Error("stateMismatch");
    const result = this.#emptySet();
    let changed = false;
    const now = isoDate(this.#options.now());
    const resolve = (id: string) => (id.startsWith("#") ? (created.get(id.slice(1)) ?? id) : id);

    for (const [creationId, raw] of Object.entries((args.create ?? {}) as Record<string, Json>)) {
      try {
        if (directory) fail("forbidden");
        const unknown = Object.keys(raw).filter((key) => !WRITABLE.has(key) && !IGNORED.has(key));
        if (unknown.length) fail("invalidProperties", unknown);
        const bookIds = Object.keys((raw.addressBookIds ?? {}) as Json).map(resolve);
        if (bookIds.length !== 1) fail("invalidProperties", ["addressBookIds"]);
        const book = this.#writableBook(accountId, bookIds[0]);
        if (this.#cardsInAccount(accountId).filter((stored) => stored.card.addressBookIds[book.id]).length >= MAX_CARDS) fail("overQuota");
        const kind = raw.kind ?? "individual";
        if (kind !== "individual" && kind !== "group") fail("invalidProperties", ["kind"]);
        let uid = raw.uid;
        const generated = uid === undefined || uid === null;
        if (generated) uid = this.#newUid();
        else if (typeof uid !== "string" || !uid || uid.length > 512) fail("invalidProperties", ["uid"]);
        const existing = this.#byUid(owner, uid as string);
        if (existing) throw new Failure({ type: "alreadyExists", existingId: existing.card.id });
        const number = ++this.#cardCounter;
        const id = `N${number}`;
        const fields = clone(raw) as Json;
        delete fields["@type"];
        delete fields.version;
        delete fields.media;
        const card = { ...fields, id, addressBookIds: { [book.id]: true }, uid, kind, created: now, updated: now } as ContactCard;
        if (card.kind === "group" && !card.members) card.members = {};
        this.#validate(card, owner);
        const photo = this.#photoFrom(raw.media, null, null);
        this.#store(card, owner, "3.0", photo, []);
        created.set(creationId, id);
        const stored = this.#cards.get(id)!;
        result.created[creationId] = {
          id,
          ...(generated ? { uid } : {}),
          created: now,
          updated: now,
          ...this.#mapsOf(stored.card),
          ...(photo ? { media: this.#project(stored).media } : {}),
        };
        changed = true;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        result.notCreated[creationId] = error.error;
      }
    }

    const inAccount = () => this.#cardsInAccount(accountId);
    for (const [rawId, patch] of Object.entries((args.update ?? {}) as Record<string, Json>)) {
      try {
        if (directory) fail("forbidden");
        const id = resolve(rawId);
        const stored = inAccount().find((candidate) => candidate.card.id === id) ?? fail("notFound");
        const source = this.#bookOf(stored);
        if (!this.#rights(source).mayWrite) fail("forbidden", undefined, "The address book is read-only");
        const next = clone(stored.card) as unknown as Json;
        let photo = stored.photo;
        const replaced = new Set<string>();
        for (const [path, value] of Object.entries(patch)) {
          const segments = path.split("/").map(unescapePointer);
          const top = segments[0] ?? "";
          if (SERVER_SET.has(top) || top === "uid" || top === "kind") fail("invalidProperties", [top]);
          if (IGNORED.has(top)) continue;
          if (!WRITABLE.has(top)) fail("invalidProperties", [top]);
          if (segments.length === 1) {
            replaced.add(top);
            if (top === "media") photo = this.#photoFrom(value, stored.photo, stored.card.id.slice(1));
            else if (value === null) delete next[top];
            else next[top] = clone(value);
          } else if (segments.length === 2 && ["addressBookIds", "members", "keywords"].includes(top)) {
            if (top === "members" && stored.card.kind !== "group") fail("invalidProperties", ["members"]);
            const map = { ...((next[top] ?? {}) as Json) };
            if (value === null || value === false) delete map[resolve(segments[1]!)];
            else if (value === true) map[resolve(segments[1]!)] = true;
            else fail("invalidPatch", [path]);
            next[top] = map;
          } else fail("invalidPatch", [path]);
        }
        const card = next as unknown as ContactCard;
        const bookIds = Object.keys(card.addressBookIds ?? {});
        if (bookIds.length !== 1) fail("invalidProperties", ["addressBookIds"]);
        if (bookIds[0] !== source.id) this.#writableBook(accountId, bookIds[0]);
        if (card.kind !== "group") delete (card as Partial<ContactCard>).members;
        card.updated = now;
        this.#validate(card, owner);
        this.#store(card, owner, stored.version, photo, stored.keys);
        const answer: Json = { updated: now };
        const saved = this.#cards.get(id)!.card;
        for (const key of Object.keys(MAP_PREFIX)) if (replaced.has(key)) answer[key] = (saved as unknown as Json)[key] ?? {};
        if (replaced.has("media")) answer.media = this.#project(this.#cards.get(id)!).media;
        result.updated[rawId] = answer;
        changed = true;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        result.notUpdated[rawId] = error.error;
      }
    }

    for (const rawId of (args.destroy ?? []) as string[]) {
      try {
        if (directory) fail("forbidden");
        const id = resolve(rawId);
        const stored = inAccount().find((candidate) => candidate.card.id === id) ?? fail("notFound");
        if (!this.#rights(this.#bookOf(stored)).mayWrite) fail("forbidden");
        // Groups that list it keep the member; it counts as unresolved (section 5.5).
        this.#cards.delete(id);
        result.destroyed.push(rawId);
        changed = true;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        result.notDestroyed[rawId] = error.error;
      }
    }
    if (changed) this.#bump(this.#cardState, owner);
    return { accountId, oldState, newState: directory ? "1" : this.#state(this.#cardState, owner), ...this.#finishSet(result) };
  }

  // Import -------------------------------------------------------------------------

  #import(accountId: string, args: Json): Json {
    const owner = accountId;
    const book = this.#visibleBooks(accountId).find((candidate) => candidate.id === args.addressBookId);
    if (!book) throw new Error("invalidArguments");
    if (!this.#rights(book).mayWrite) throw new Error("forbidden");
    const onDuplicate = args.onDuplicate ?? "skip";
    if (!["skip", "replace", "copy"].includes(String(onDuplicate))) throw new Error("invalidArguments");
    const blob = typeof args.blobId === "string" ? this.#options.blob(args.blobId) : undefined;
    if (!blob) throw new Error("invalidArguments");
    if (blob.data.byteLength > MAX_IMPORT_BYTES) throw new Error("tooLarge");
    const parsed = parseVcf(new TextDecoder().decode(blob.data));
    if (parsed.length > MAX_IMPORT_CARDS) throw new Error("tooLarge");
    const oldState = this.#state(this.#cardState, owner);
    const report = { created: {} as Record<string, string>, skipped: [] as { index: number; uid: string; existingId: string }[], notCreated: {} as Record<string, SetError> };
    const now = isoDate(this.#options.now());
    parsed.forEach((entry, index) => {
      if (!entry.ok) {
        report.notCreated[String(index)] = { type: "invalidProperties", description: entry.description };
        return;
      }
      const fields: CardFields = clone(entry.fields);
      let uid = fields.uid ?? this.#newUid();
      const existing = this.#byUid(owner, uid);
      if (existing) {
        if (onDuplicate === "skip" || (onDuplicate === "replace" && !existing.card.addressBookIds[book.id])) {
          report.skipped.push({ index, uid, existingId: existing.card.id });
          return;
        }
        if (onDuplicate === "replace") {
          const card = { ...fields, id: existing.card.id, addressBookIds: { [book.id]: true }, uid, kind: fields.kind, created: existing.card.created, updated: now } as ContactCard;
          this.#store(card, owner, entry.version, existing.photo, existing.keys);
          report.created[String(index)] = existing.card.id;
          return;
        }
        uid = this.#newUid();
      }
      const id = `N${++this.#cardCounter}`;
      const card = { ...fields, id, addressBookIds: { [book.id]: true }, uid, kind: fields.kind, created: now, updated: now } as ContactCard;
      this.#store(card, owner, entry.version, null, []);
      report.created[String(index)] = id;
    });
    if (Object.keys(report.created).length > 0) this.#bump(this.#cardState, owner);
    return { accountId, ...report, oldState, newState: this.#state(this.#cardState, owner) };
  }

  // Groups -------------------------------------------------------------------------

  #preferredEmail(card: ContactCard): string | null {
    const emails = Object.values(card.emails ?? {});
    return (emails.find((email) => email.pref === 1) ?? emails[0])?.address ?? null;
  }

  #expand(accountId: string, args: Json): Json {
    const id = String(args.id ?? "");
    const group = this.#cardsInAccount(accountId).find((stored) => stored.card.id === id);
    if (!group) throw new Error("notFound");
    if (group.card.kind !== "group") throw new Error("invalidArguments");
    const groupBook = Object.keys(group.card.addressBookIds)[0];
    const candidates = [...this.#cards.values()].filter((stored) => stored.owner === group.owner && this.#readable(stored));
    const members: { name: string | null; email: string; contactId: string | null }[] = [];
    let unresolved = 0;
    for (const member of Object.keys(group.card.members ?? {})) {
      if (/^mailto:/i.test(member)) {
        const email = decodeURIComponent(member.slice(7)).trim().toLowerCase();
        const card = candidates.find((stored) => stored.index.emails.includes(email));
        members.push({ name: card?.index.display ?? null, email, contactId: card?.card.id ?? null });
        continue;
      }
      if (!/^urn:uuid:/i.test(member)) {
        unresolved++;
        continue;
      }
      const bare = member.slice(9);
      const found = candidates
        .filter((stored) => stored.card.uid === member || stored.card.uid === bare)
        .sort((a, b) => Number(!a.card.addressBookIds[groupBook ?? ""]) - Number(!b.card.addressBookIds[groupBook ?? ""]))[0];
      const email = found && found.card.kind !== "group" ? this.#preferredEmail(found.card) : null;
      if (!found || !email) {
        unresolved++;
        continue;
      }
      members.push({ name: found.index.display || null, email, contactId: found.card.id });
    }
    return { accountId, id, members, unresolved };
  }

  // Keys ---------------------------------------------------------------------------

  #keys(args: Json): Json {
    const addresses = args.addresses;
    if (!Array.isArray(addresses) || addresses.length === 0 || addresses.length > 100) throw new Error("invalidArguments");
    const list: Record<string, Json[]> = {};
    const readable = [...this.#cards.values()].filter((stored) => {
      if (!this.#readable(stored)) return false;
      const book = this.#bookOf(stored);
      return book.owner === ACCOUNT_ID || book.shares.get(ACCOUNT_ID)?.isSubscribed;
    });
    for (const raw of addresses as string[]) {
      const address = String(raw).trim().toLowerCase();
      const keys: Json[] = [];
      for (const stored of readable) {
        if (!stored.index.emails.includes(address)) continue;
        for (const key of stored.keys) {
          keys.push({ source: stored.owner === ACCOUNT_ID ? "personal" : "shared", accountId: stored.owner, contactId: stored.card.id, mediaType: key.mediaType, data: key.data, uri: null });
        }
      }
      const entry = this.#directorySorted.given.find((candidate) => candidate.hasKeys && candidate.emails.includes(address));
      if (entry) keys.push({ source: "directory", accountId: DIRECTORY_ACCOUNT, contactId: `G${entry.id}`, mediaType: "application/pgp-keys", data: btoa(`mock directory key for ${address}`), uri: null });
      list[String(raw)] = keys;
    }
    return { accountId: ACCOUNT_ID, list };
  }

  // Suggestions (section 3.4) --------------------------------------------------------

  #suggest(args: Json): Json {
    const text = args.text;
    if (typeof text !== "string" || text.length < 1 || text.length > 100) throw new Error("invalidArguments");
    const limit = args.limit === undefined ? 8 : Number(args.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error("invalidArguments");
    const query = fold(text).trim();
    const firstWord = words(text)[0];
    if (!query || !firstWord) return { accountId: ACCOUNT_ID, list: [] };
    const now = this.#options.now();
    const sourcePoints = { personal: 40, recent: 30, shared: 20, directory: 10 } as const;
    const nameLevel = (name: string) => {
      const nameWords = words(name);
      if (fold(name).startsWith(query) || nameWords[0]?.startsWith(firstWord)) return 3;
      if (nameWords.slice(1).some((word) => word.startsWith(firstWord))) return 2;
      return 0;
    };
    const addressLevel = (address: string) => {
      if (address === query) return 4;
      if (address.startsWith(query)) return 3;
      if (emailPieces(address).slice(1).some((piece) => piece.startsWith(firstWord)) || (address.split("@")[1] ?? "").split(".").some((piece) => piece.startsWith(firstWord))) return 2;
      return 0;
    };
    const bonus = (address: string | null) => {
      const row = address ? this.#recent.get(address) : undefined;
      return row ? Math.min(row.sendCount, 20) + (now - row.lastSentAt <= 30 * DAY ? 10 : 0) : 0;
    };
    type Candidate = Suggestion & { score: number; names: Partial<Record<Suggestion["source"], string>> };
    const individuals = new Map<string, Candidate>();
    const groups: Candidate[] = [];
    const add = (candidate: Candidate) => {
      if (candidate.isGroup) {
        groups.push(candidate);
        return;
      }
      const key = candidate.email!;
      const existing = individuals.get(key);
      const names = { ...existing?.names, ...candidate.names };
      for (const [source, name] of Object.entries(existing?.names ?? {})) if (name) names[source as Suggestion["source"]] = name;
      if (!existing || candidate.score > existing.score) individuals.set(key, { ...candidate, names });
      else existing.names = names;
    };
    const fromCards = (cards: StoredCard[], source: "personal" | "shared") => {
      const matched = cards.filter((stored) => matches(stored.index.tokens, stored.index.startTokens, text)).sort((a, b) => compareKeys(a.index.sortGiven, b.index.sortGiven)).slice(0, 20);
      for (const stored of matched) {
        const name = stored.index.display;
        if (stored.card.kind === "group") {
          const level = nameLevel(name);
          groups.push({ name, email: null, source, accountId: stored.owner, contactId: stored.card.id, isGroup: true, memberCount: Object.keys(stored.card.members ?? {}).length, score: 100 * level + sourcePoints[source], names: {} });
          continue;
        }
        for (const address of stored.index.emails) {
          const level = Math.max(addressLevel(address), nameLevel(name));
          add({ name, email: address, source, accountId: stored.owner, contactId: stored.card.id, isGroup: false, memberCount: null, score: 100 * level + sourcePoints[source] + bonus(address), names: { [source]: name } });
        }
      }
    };
    const own = [...this.#cards.values()].filter((stored) => stored.owner === ACCOUNT_ID);
    const shared = [...this.#cards.values()].filter((stored) => stored.owner !== ACCOUNT_ID && this.#bookOf(stored).shares.get(ACCOUNT_ID)?.isSubscribed);
    fromCards(own, "personal");
    fromCards(shared, "shared");
    for (const entry of this.#directorySorted.given.filter((candidate) => matches(candidate.index.tokens, candidate.index.startTokens, text)).slice(0, 20)) {
      for (const address of entry.emails) {
        const level = Math.max(addressLevel(address), nameLevel(entry.displayName));
        add({ name: entry.displayName, email: address, source: "directory", accountId: DIRECTORY_ACCOUNT, contactId: `G${entry.id}`, isGroup: false, memberCount: null, score: 100 * level + sourcePoints.directory + bonus(address), names: { directory: entry.displayName } });
      }
    }
    const recent = [...this.#recent.values()]
      .filter((row) => row.address.startsWith(query) || (row.name && (fold(row.name).startsWith(query) || words(row.name).some((word) => word.startsWith(firstWord)))))
      .sort((a, b) => b.lastSentAt - a.lastSentAt)
      .slice(0, 20);
    for (const row of recent) {
      const level = Math.max(addressLevel(row.address), row.name ? nameLevel(row.name) : 0);
      add({ name: row.name, email: row.address, source: "recent", accountId: null, contactId: null, isGroup: false, memberCount: null, score: 100 * level + sourcePoints.recent + bonus(row.address), names: row.name ? { recent: row.name } : {} });
    }
    const order: Suggestion["source"][] = ["personal", "shared", "directory", "recent"];
    const all = [...individuals.values(), ...groups].map((candidate) => ({
      ...candidate,
      name: candidate.isGroup ? candidate.name : (order.map((source) => candidate.names[source]).find(Boolean) ?? null),
    }));
    all.sort((a, b) => b.score - a.score || Number(a.isGroup) - Number(b.isGroup) || fold(a.name ?? "").localeCompare(fold(b.name ?? "")) || (a.email ?? "").localeCompare(b.email ?? ""));
    const list: Suggestion[] = all.slice(0, limit).map(({ name, email, source, accountId, contactId, isGroup, memberCount }) => ({ name, email, source, accountId, contactId, isGroup, memberCount }));
    return { accountId: ACCOUNT_ID, list };
  }

  #forget(args: Json): Json {
    const addresses = args.addresses;
    let forgotten = 0;
    if (addresses === null) {
      forgotten = this.#recent.size;
      this.#recent.clear();
    } else {
      if (!Array.isArray(addresses) || addresses.length === 0 || addresses.length > 100) throw new Error("invalidArguments");
      for (const address of addresses) if (this.#recent.delete(String(address).trim().toLowerCase())) forgotten++;
    }
    return { accountId: ACCOUNT_ID, forgotten };
  }

  // Downloads (section 5.8) ----------------------------------------------------------

  /** Bytes for a contacts blob id, or null when it is not one (or not readable). */
  download(blobId: string): { type: string; body: Uint8Array | string } | null {
    const photo = /^Y(\d+)$/.exec(blobId);
    if (photo) {
      const stored = this.#cards.get(`N${photo[1]}`);
      if (!stored?.photo || !this.#readable(stored)) return null;
      return { type: stored.photo.kind === "upload" ? stored.photo.type : "image/png", body: this.#photoBytes(stored.photo) };
    }
    const one = /^X(\d+)$/.exec(blobId);
    if (one) {
      const stored = this.#cards.get(`N${one[1]}`);
      if (!stored || !this.#readable(stored)) return null;
      return { type: "text/vcard; charset=utf-8", body: this.#vcard(stored) };
    }
    const book = /^XA(\d+)$/.exec(blobId);
    if (book) {
      const target = this.#books.find((candidate) => candidate.id === `A${book[1]}`);
      if (!target || !(target.owner === ACCOUNT_ID || target.shares.has(ACCOUNT_ID))) return null;
      const cards = [...this.#cards.values()].filter((stored) => stored.card.addressBookIds[target.id]);
      return { type: "text/vcard; charset=utf-8", body: cards.map((stored) => this.#vcard(stored)).join("") };
    }
    const entry = /^XG(\d+)$/.exec(blobId);
    if (entry) {
      const found = this.#directorySorted.given.find((candidate) => candidate.id === Number(entry[1]));
      if (!found) return null;
      return { type: "text/vcard; charset=utf-8", body: writeVcard(found.card, { version: "3.0" }) };
    }
    return null;
  }

  #photoBytes(photo: Photo): Uint8Array {
    return photo.kind === "upload" ? photo.data : initialsPng(photo.letters, photo.color);
  }

  #vcard(stored: StoredCard): string {
    const photo = stored.photo ? { type: stored.photo.kind === "upload" ? stored.photo.type : "image/png", data: this.#photoBytes(stored.photo) } : null;
    return writeVcard(stored.card, { version: stored.version, photo, keys: stored.keys });
  }
}
