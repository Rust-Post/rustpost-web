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
