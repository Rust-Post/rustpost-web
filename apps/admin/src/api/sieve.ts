import { request } from "./http.ts";

/** Types and endpoints of the "Mail filters" part of the admin API (server docs/sieve.md section 6.1). */

export type RedirectPolicy = "any" | "local" | "off";

export const REDIRECT_POLICIES: readonly RedirectPolicy[] = ["any", "local", "off"];

/** The limits the server accepts for each number (docs/sieve.md 6.1). */
export const SIEVE_LIMITS = {
  maxScriptBytes: { min: 1024, max: 1_048_576 },
  maxScripts: { min: 1, max: 100 },
  maxRedirectsPerMessage: { min: 0, max: 10 },
  maxRedirectsPerDay: { min: 0, max: 10_000 },
} as const;

export interface SieveSettings {
  /** Filters run at delivery. */
  enabled: boolean;
  /** The ManageSieve service accepts connections. */
  manageSieve: boolean;
  maxScriptBytes: number;
  maxScripts: number;
  redirect: RedirectPolicy | (string & {});
  maxRedirectsPerMessage: number;
  /** Per account. */
  maxRedirectsPerDay: number;
  /** Out of office and the `vacation` action are allowed. */
  vacation: boolean;
  /** Read-only: this node's `[managesieve] listen`, or null. */
  listener: string | null;
}

export type SieveSettingsPatch = Partial<Omit<SieveSettings, "listener">>;

export interface DomainSieveSettings {
  domain: string;
  /** null: the server value applies. */
  enabled: boolean | null;
  redirect: RedirectPolicy | null | (string & {});
  maxRedirectsPerDay: number | null;
  vacation: boolean | null;
  effective: { enabled: boolean; redirect: RedirectPolicy | (string & {}); maxRedirectsPerDay: number; vacation: boolean };
}

/** Each value may be null: use the server value. */
export type DomainSieveSettingsPatch = Partial<Pick<DomainSieveSettings, "enabled" | "redirect" | "maxRedirectsPerDay" | "vacation">>;

export interface UserScript {
  name: string;
  active: boolean;
  size: number;
  /** Written by the webmail's rule editor (its marker is intact). */
  generated: boolean;
  updatedAt: string;
}

export interface UserFilters {
  userId: string;
  suspended: boolean;
  /** The admin's login. */
  suspendedBy: string | null;
  suspendedAt: string | null;
  suspendReason: string | null;
  effective: { enabled: boolean; redirect: RedirectPolicy | (string & {}); vacation: boolean };
  scripts: UserScript[];
  /** null when no script is active. */
  active: { name: string; content: string; errorCount: number; lastError: string | null; lastErrorAt: string | null } | null;
  /** The body is not shown to admins. */
  vacation: { enabled: boolean; fromDate: string | null; toDate: string | null; subject: string | null };
}

/** The longest reason a pause can have (docs/sieve.md 6.1). */
export const MAX_SUSPEND_REASON = 200;

const enc = encodeURIComponent;

export const sieveApi = {
  settings: (signal?: AbortSignal) => request<SieveSettings>("GET", "/api/admin/sieve/settings", undefined, signal),
  updateSettings: (patch: SieveSettingsPatch) => request<SieveSettings>("PATCH", "/api/admin/sieve/settings", patch),
  domain: (name: string, signal?: AbortSignal) => request<DomainSieveSettings>("GET", `/api/admin/domains/${enc(name)}/sieve`, undefined, signal),
  updateDomain: (name: string, patch: DomainSieveSettingsPatch) => request<DomainSieveSettings>("PATCH", `/api/admin/domains/${enc(name)}/sieve`, patch),
  user: (id: string, signal?: AbortSignal) => request<UserFilters>("GET", `/api/admin/users/${enc(id)}/sieve`, undefined, signal),
  suspend: (id: string, reason: string) =>
    request<UserFilters>("PUT", `/api/admin/users/${enc(id)}/sieve/suspension`, reason ? { reason } : {}),
  resume: (id: string) => request<UserFilters>("DELETE", `/api/admin/users/${enc(id)}/sieve/suspension`),
};
