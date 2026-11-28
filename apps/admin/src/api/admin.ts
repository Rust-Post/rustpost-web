import { AuthApi } from "@rustpost/jmap-client";
import { request } from "./http.ts";
import type {
  AdminMe,
  Alias,
  DkimAlgorithm,
  DkimKey,
  DnsCheck,
  DnsRecord,
  Domain,
  ListQuery,
  NewUser,
  Overview,
  Page,
  User,
  UserPatch,
} from "./types.ts";

function query(params: ListQuery): string {
  const search = new URLSearchParams();
  if (params.q) search.set("q", params.q);
  if (params.domain) search.set("domain", params.domain);
  if (params.limit) search.set("limit", String(params.limit));
  if (params.cursor) search.set("cursor", params.cursor);
  if (params.directory) search.set("directory", params.directory);
  const text = search.toString();
  return text ? `?${text}` : "";
}

const enc = encodeURIComponent;

/** Lists answer `{ items, nextCursor, total }`; accept a bare array too. */
function asPage<T>(answer: T[] | Page<T>): Page<T> {
  return Array.isArray(answer) ? { items: answer, nextCursor: null, total: answer.length } : answer;
}

/** The admin endpoints under `/api/admin` (docs/admin-api.md). */
export const adminApi = {
  me: (signal?: AbortSignal) => request<AdminMe>("GET", "/api/admin/me", undefined, signal),
  overview: (signal?: AbortSignal) => request<Overview>("GET", "/api/admin/overview", undefined, signal),

  domains: (params: ListQuery = {}, signal?: AbortSignal) =>
    request<Domain[] | Page<Domain>>("GET", `/api/admin/domains${query({ limit: 500, ...params })}`, undefined, signal).then(asPage),
  domain: (name: string, signal?: AbortSignal) => request<Domain>("GET", `/api/admin/domains/${enc(name)}`, undefined, signal),
  createDomain: (name: string) => request<Domain>("POST", "/api/admin/domains", { name }),
  deleteDomain: (name: string) => request<void>("DELETE", `/api/admin/domains/${enc(name)}`),
  dns: (name: string, signal?: AbortSignal) =>
    request<DnsRecord[] | Page<DnsRecord>>("GET", `/api/admin/domains/${enc(name)}/dns`, undefined, signal).then((answer) => asPage(answer).items),
  dnsCheck: (name: string, signal?: AbortSignal) =>
    request<DnsCheck>("GET", `/api/admin/domains/${enc(name)}/dns/check`, undefined, signal),
  dkimKeys: (name: string, signal?: AbortSignal) =>
    request<DkimKey[] | Page<DkimKey>>("GET", `/api/admin/domains/${enc(name)}/dkim`, undefined, signal).then((answer) => asPage(answer).items),
  createDkimKey: (name: string, algorithm: DkimAlgorithm) =>
    request<DkimKey>("POST", `/api/admin/domains/${enc(name)}/dkim`, { algorithm }),
  activateDkimKey: (name: string, selector: string, force = false) =>
    request<DkimKey>("POST", `/api/admin/domains/${enc(name)}/dkim/${enc(selector)}/activate`, force ? { force: true } : {}),
  deleteDkimKey: (name: string, selector: string) => request<void>("DELETE", `/api/admin/domains/${enc(name)}/dkim/${enc(selector)}`),

  users: (params: ListQuery = {}, signal?: AbortSignal) =>
    request<Page<User>>("GET", `/api/admin/users${query(params)}`, undefined, signal),
  user: (id: string, signal?: AbortSignal) => request<User>("GET", `/api/admin/users/${enc(id)}`, undefined, signal),
  createUser: (user: NewUser) => request<User>("POST", "/api/admin/users", user),
  updateUser: (id: string, patch: UserPatch) => request<User>("PATCH", `/api/admin/users/${enc(id)}`, patch),
  deleteUser: (id: string) => request<void>("DELETE", `/api/admin/users/${enc(id)}`),

  aliases: (params: ListQuery = {}, signal?: AbortSignal) =>
    request<Page<Alias>>("GET", `/api/admin/aliases${query(params)}`, undefined, signal),
  createAlias: (address: string, userId: string) => request<Alias>("POST", "/api/admin/aliases", { address, userId }),
  deleteAlias: (address: string) => request<void>("DELETE", `/api/admin/aliases/${enc(address)}`),
};

/** Sign-in is the webmail's cookie session (`/api/auth/*`). */
export const auth = new AuthApi();
