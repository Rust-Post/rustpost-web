import { RUSTPOST_CONTACTS_CAPABILITY, contactsAccounts, type ContactSource, type EmailAddress, type Id, type JmapClient } from "@rustpost/jmap-client";

/**
 * A practical address check: one `@`, a dotted domain, no spaces or angle
 * brackets. The server has the final word (RFC 5321 is far looser).
 */
const EMAIL = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:".]{2,}$/;

export function isValidEmail(email: string): boolean {
  return EMAIL.test(email.trim());
}

/** A recipient as the fields hold it: the address plus whether it looks valid. */
export interface Recipient extends EmailAddress {
  valid: boolean;
}

export function recipient(address: EmailAddress): Recipient {
  const email = address.email.trim();
  const name = address.name?.trim() || null;
  return { name, email, valid: isValidEmail(email) };
}

/**
 * Splits pasted or typed text into addresses: `a@x.org, "Ana López"
 * <ana@y.es>; b@z.dev`. Separators inside quotes or angle brackets do not split.
 */
export function parseAddresses(text: string): Recipient[] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  let angle = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (char === "<" && !quoted) angle = true;
    else if (char === ">" && !quoted) angle = false;
    if ((char === "," || char === ";" || char === "\n") && !quoted && !angle) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = /^(.*?)<([^>]*)>\s*$/.exec(part);
      if (match) {
        const name = match[1]!.trim().replace(/^"(.*)"$/, "$1").trim();
        return recipient({ name: name || null, email: match[2]!.trim() });
      }
      return recipient({ name: null, email: part.replace(/^mailto:/i, "") });
    });
}

/** `Name <email>` or just the email, for chips' tooltips and option labels. */
export function formatAddress(address: EmailAddress): string {
  return address.name ? `${address.name} <${address.email}>` : address.email;
}

/** Removes repeats (case-insensitive on the address), keeping the first. */
export function dedupeAddresses<T extends EmailAddress>(addresses: T[], exclude: Iterable<string> = []): T[] {
  const seen = new Set([...exclude].map((email) => email.toLowerCase()));
  return addresses.filter((address) => {
    const key = address.email.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * A suggestion as the fields show it: an address, plus where it came from
 * (contacts.md 7.5). Groups have no address; `email` is empty for them.
 */
export interface AddressOption extends EmailAddress {
  source?: ContactSource;
  isGroup?: boolean;
  memberCount?: number | null;
  contactId?: Id | null;
  accountId?: Id | null;
  /** Shared books: the owner's name, for the source mark. */
  ownerName?: string;
  /** The source that answered, for forgetting and expanding. */
  sourceId?: string;
}

/** A group's members as addresses, and how many could not be resolved. */
export interface GroupMembers {
  members: EmailAddress[];
  unresolved: number;
}

/**
 * Where recipient suggestions come from: the contacts suggestions of the
 * server, then addresses seen in the mail loaded in this session.
 */
export interface AddressSource {
  readonly id: string;
  search(query: string, limit: number): AddressOption[] | Promise<AddressOption[]>;
  /** Removes a recent address from the suggestions. */
  forget?(option: AddressOption): Promise<void>;
  /** Resolves a group suggestion into its members. */
  expand?(option: AddressOption): Promise<GroupMembers>;
}

/** The server's submission limit: a message goes to at most this many recipients. */
export const MAX_RECIPIENTS = 100;

/**
 * Adds a group's members to a field. If that would make more than `max`
 * recipients with the other fields, nothing is added (section 7.5).
 */
export function addGroupMembers(current: Recipient[], members: EmailAddress[], others: number, max = MAX_RECIPIENTS): { ok: true; value: Recipient[] } | { ok: false; count: number } {
  const value = dedupeAddresses([...current, ...members.map(recipient)]);
  if (value.length + others > max) return { ok: false, count: members.length };
  return { ok: true, value };
}

/** The key that tells options apart: groups by card, everything else by address. */
export function optionKey(option: AddressOption): string {
  return option.isGroup ? `group:${option.accountId ?? ""}/${option.contactId ?? ""}` : option.email.toLowerCase();
}

/** Ranks prefix matches of a name word or the address above other matches. */
export function scoreAddress(address: EmailAddress, query: string): number {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return 1;
  const email = address.email.toLocaleLowerCase();
  const name = (address.name ?? "").toLocaleLowerCase();
  const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "");
  const n = plain(needle);
  if (plain(email).startsWith(n)) return 4;
  if (plain(name).startsWith(n)) return 4;
  if (plain(name).split(/\s+/).some((word) => word.startsWith(n))) return 3;
  if (plain(email).includes(n) || plain(name).includes(n)) return 1;
  return 0;
}

/** Addresses from a list that is cheap to read (the loaded mail). */
export class SeenAddressSource implements AddressSource {
  readonly id = "seen";
  readonly #read: () => EmailAddress[];

  constructor(read: () => EmailAddress[]) {
    this.#read = read;
  }

  search(query: string, limit: number): EmailAddress[] {
    const counts = new Map<string, { address: EmailAddress; count: number }>();
    for (const address of this.#read()) {
      if (!address?.email) continue;
      const key = address.email.toLowerCase();
      const entry = counts.get(key);
      if (entry) {
        entry.count++;
        if (!entry.address.name && address.name) entry.address = address;
      } else {
        counts.set(key, { address, count: 1 });
      }
    }
    return [...counts.values()]
      .map((entry) => ({ ...entry, score: scoreAddress(entry.address, query) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || b.count - a.count || a.address.email.localeCompare(b.address.email))
      .slice(0, limit)
      .map((entry) => entry.address);
  }
}

/** Asks every source and merges the answers, earlier sources first. */
export class AddressBook {
  readonly #sources: AddressSource[];

  constructor(sources: AddressSource[]) {
    this.#sources = sources;
  }

  async search(query: string, limit = 8): Promise<AddressOption[]> {
    const answers = await Promise.all(
      this.#sources.map(async (source) => {
        try {
          return (await source.search(query, limit)).map((option) => ({ ...option, sourceId: option.sourceId ?? source.id }));
        } catch {
          return []; // one failing source (a directory that is down) must not hide the others
        }
      }),
    );
    const seen = new Set<string>();
    return answers
      .flat()
      .filter((option) => {
        const key = optionKey(option);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, limit);
  }

  #source(option: AddressOption): AddressSource | undefined {
    return this.#sources.find((source) => source.id === option.sourceId);
  }

  canForget(option: AddressOption): boolean {
    return option.source === "recent" && Boolean(this.#source(option)?.forget);
  }

  async forget(option: AddressOption): Promise<void> {
    await this.#source(option)?.forget?.(option);
  }

  async expand(option: AddressOption): Promise<GroupMembers> {
    const source = this.#source(option);
    if (!source?.expand) throw new Error("cannot expand");
    return source.expand(option);
  }
}

/**
 * Suggestions from the server (`Recipient/suggest`): personal and shared
 * contacts, the directory and recently used addresses, ranked there. Calls
 * wait 150 ms after the last keystroke, and a newer search cancels an older
 * one. Without the contacts capability it suggests nothing (section 3.5).
 */
export class ContactsSource implements AddressSource {
  readonly id = "contacts";
  readonly #client: JmapClient;
  readonly #debounceMs: number;
  #token = 0;
  #controller: AbortController | null = null;

  constructor(client: JmapClient, options: { debounceMs?: number } = {}) {
    this.#client = client;
    this.#debounceMs = options.debounceMs ?? 150;
  }

  async #ownAccount(): Promise<Id | null> {
    const session = await this.#client.session();
    if (!session.capabilities[RUSTPOST_CONTACTS_CAPABILITY]) return null;
    return contactsAccounts(session).find((account) => account.kind === "own")?.id ?? null;
  }

  async search(query: string, limit: number): Promise<AddressOption[]> {
    const token = ++this.#token;
    this.#controller?.abort();
    const text = query.trim().slice(0, 100);
    if (!text) return [];
    if (this.#debounceMs > 0) await new Promise((resolve) => setTimeout(resolve, this.#debounceMs));
    if (token !== this.#token) return [];
    const accountId = await this.#ownAccount();
    if (!accountId || token !== this.#token) return [];
    const controller = new AbortController();
    this.#controller = controller;
    let list;
    try {
      list = (await this.#client.call("Recipient/suggest", { accountId, text, limit: Math.max(1, Math.min(limit, 20)) }, controller.signal)).list;
    } catch (error) {
      if (controller.signal.aborted || token !== this.#token) return [];
      throw error;
    }
    if (token !== this.#token) return [];
    const session = await this.#client.session();
    return list.map((suggestion) => ({
      name: suggestion.name,
      email: suggestion.email ?? "",
      source: suggestion.source,
      isGroup: suggestion.isGroup,
      memberCount: suggestion.memberCount,
      contactId: suggestion.contactId,
      accountId: suggestion.accountId,
      ownerName: suggestion.source === "shared" && suggestion.accountId ? session.accounts[suggestion.accountId]?.name : undefined,
    }));
  }

  async forget(option: AddressOption): Promise<void> {
    const accountId = await this.#ownAccount();
    if (!accountId || !option.email) return;
    await this.#client.call("Recipient/forget", { accountId, addresses: [option.email] });
  }

  async expand(option: AddressOption): Promise<GroupMembers> {
    if (!option.accountId || !option.contactId) return { members: [], unresolved: 0 };
    const expansion = await this.#client.call("ContactGroup/expand", { accountId: option.accountId, id: option.contactId });
    return { members: expansion.members.map((member) => ({ name: member.name, email: member.email })), unresolved: expansion.unresolved };
  }
}
