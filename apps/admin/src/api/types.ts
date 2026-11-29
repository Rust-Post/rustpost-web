/** Types of the admin API contract (server docs/admin-api.md). */

export type Role = "server_admin" | "domain_admin";

export interface Grant {
  role: Role;
  /** `*` for server_admin, a domain name for domain_admin. */
  scope: string;
}

export interface AdminMe {
  accountId: string;
  username: string;
  displayName: string;
  grants: Grant[];
}

export interface Overview {
  version: string;
  uptimeSeconds: number;
  domains: number;
  users: number;
  messages: number;
  storageBytes: number;
}

export interface Domain {
  name: string;
  users: number;
  aliases: number;
  createdAt: string;
}

/**
 * `dnssec` is a `DS` entry with an empty `value`: there is nothing to copy,
 * the zone's signer makes the DS record (docs/dane.md 5).
 */
export type DnsPurpose = "mx" | "spf" | "dmarc" | "dkim" | "autoconfig" | "srv" | "dnssec";

export interface DnsRecord {
  type: string;
  name: string;
  value: string;
  purpose: DnsPurpose | (string & {});
  required: boolean;
}

/** Purposes that only appear in the `server` part of a DNS check. */
export type ServerDnsPurpose = "host" | "ptr" | "dnssec" | "dane";

export type DnsStatus = "ok" | "warning" | "missing" | "mismatch" | "error";

/** A record with what a live lookup found for it. */
export interface DnsRecordCheck extends DnsRecord {
  status: DnsStatus | (string & {});
  /**
   * What DNS answered, in zone-file syntax; empty when nothing. For `dnssec`
   * entries one word instead: `secure`, `insecure` or `bogus`.
   */
  found: string[];
  /** A stable code that says what is wrong, or null. */
  detail: string | null;
}

export interface DnsCheck {
  checkedAt: string;
  /** The domain's records, in the order of `GET .../dns`. */
  records: DnsRecordCheck[];
  /** Checks of the server's own name; the same for every domain. */
  server: DnsRecordCheck[];
}

export type DkimAlgorithm = "rsa" | "ed25519";
export type DkimState = "pending" | "active" | "retired";

export interface DkimKey {
  selector: string;
  algorithm: DkimAlgorithm | (string & {});
  state: DkimState | (string & {});
  createdAt: string;
  /** null while pending. */
  activatedAt: string | null;
  record: DnsRecord;
}

/** What the directory (global address list) shows of a user (contacts.md 6.1). */
export interface UserDirectory {
  /** Hidden users are left out of the directory; they still receive mail and sign in. */
  hidden: boolean;
  givenName: string | null;
  surname: string | null;
  title: string | null;
  department: string | null;
  workPhone: string | null;
  mobilePhone: string | null;
}

export interface User {
  id: string;
  address: string;
  displayName: string;
  disabled: boolean;
  /** null means unlimited. */
  quotaBytes: number | null;
  usedBytes: number;
  aliases: string[];
  grants: Grant[];
  createdAt: string;
  lastLoginAt: string | null;
  directory: UserDirectory;
}

export interface Alias {
  address: string;
  userId: string;
  userAddress: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  total: number;
}

export interface ListQuery {
  q?: string;
  domain?: string;
  limit?: number;
  cursor?: string | null;
  /** Users: only those hidden from, or shown in, the directory. */
  directory?: "hidden" | "visible";
}

export interface NewUser {
  address: string;
  displayName: string;
  password: string;
  quotaBytes?: number | null;
  grants?: Grant[];
  directory?: Partial<UserDirectory>;
}

export interface UserPatch {
  displayName?: string;
  password?: string;
  disabled?: boolean;
  quotaBytes?: number | null;
  grants?: Grant[];
  /** Fields left out keep their value; null or "" clears a text field. */
  directory?: Partial<UserDirectory>;
}

/** One entry of a 422 `request.invalid` problem. */
export interface FieldError {
  field: string;
  code: string;
}
