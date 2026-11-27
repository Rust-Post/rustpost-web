import type { EmailAddress } from "@rustmail/jmap-client";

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
 * Where recipient suggestions come from. Today: addresses seen in loaded mail.
 * The directory (GAL) arrives later as another source, with no change to the
 * fields that use the book.
 */
export interface AddressSource {
  readonly id: string;
  search(query: string, limit: number): EmailAddress[] | Promise<EmailAddress[]>;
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

  async search(query: string, limit = 8): Promise<EmailAddress[]> {
    const answers = await Promise.all(
      this.#sources.map(async (source) => {
        try {
          return await source.search(query, limit);
        } catch {
          return []; // one failing source (a directory that is down) must not hide the others
        }
      }),
    );
    return dedupeAddresses(answers.flat()).slice(0, limit);
  }
}
