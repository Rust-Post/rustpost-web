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

export type DnsPurpose = "mx" | "spf" | "dmarc" | "dkim" | "autoconfig" | "srv";

export interface DnsRecord {
  type: string;
  name: string;
  value: string;
  purpose: DnsPurpose | (string & {});
  required: boolean;
}

/** Purposes that only appear in the `server` part of a DNS check. */
export type ServerDnsPurpose = "host" | "ptr";

export type DnsStatus = "ok" | "warning" | "missing" | "mismatch" | "error";

/** A record with what a live lookup found for it. */
export interface DnsRecordCheck extends DnsRecord {
  status: DnsStatus | (string & {});
  /** What DNS answered, in zone-file syntax; empty when nothing. */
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
}

export interface NewUser {
  address: string;
  displayName: string;
  password: string;
  quotaBytes?: number | null;
  grants?: Grant[];
}

export interface UserPatch {
  displayName?: string;
  password?: string;
  disabled?: boolean;
  quotaBytes?: number | null;
  grants?: Grant[];
}

/** One entry of a 422 `request.invalid` problem. */
export interface FieldError {
  field: string;
  code: string;
}
