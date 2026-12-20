import { request } from "./http.ts";
import type { Page } from "./types.ts";

/** Types and endpoints of the "Antispam" section of docs/admin-api.md. */

export interface SignalWeight {
  name: string;
  weight: number;
  default: number;
}

export interface AntispamSettings {
  enabled: boolean;
  junkThreshold: number;
  rejectThreshold: number;
  source: "file" | "database" | (string & {});
  defaults: { junkThreshold: number; rejectThreshold: number };
  signals: SignalWeight[];
}

export interface AntispamSettingsPatch {
  enabled?: boolean;
  junkThreshold?: number;
  rejectThreshold?: number;
  /** A weight, or null for the signal's default. */
  weights?: Record<string, number | null>;
}

export type BlocklistKind = "ip" | "domain";
export type BlocklistAction = "reject" | "junk" | "score";

export interface ReturnCode {
  first: string;
  last?: string | null;
  meaning?: string | null;
}

export interface BlocklistPreset {
  id: string;
  name: string;
  kind: BlocklistKind;
  zone: string;
  dqsZone: string | null;
  ipv6: boolean;
  action: BlocklistAction;
  weight: number;
  codes: ReturnCode[];
}

export type HealthStatus = "untested" | "ok" | "refused" | "timeout" | "not_found" | "lists_everything" | "no_ipv6";

export interface BlocklistHealth {
  status: HealthStatus | (string & {});
  answer: string | null;
  checkedAt: string | null;
  source: "test" | "traffic" | null | (string & {});
}

export interface Blocklist {
  id: string;
  name: string;
  kind: BlocklistKind | (string & {});
  preset: string | null;
  zone: string;
  dqsKey: string | null;
  queryZone: string;
  enabled: boolean;
  ipv6: boolean;
  action: BlocklistAction | (string & {});
  weight: number;
  codes: ReturnCode[];
  health: BlocklistHealth;
  createdAt: string;
}

export interface NewBlocklist {
  preset?: string;
  name?: string;
  kind?: BlocklistKind;
  zone?: string;
  dqsKey?: string;
  enabled?: boolean;
  ipv6?: boolean;
  action?: BlocklistAction;
  weight?: number;
  codes?: ReturnCode[];
}

export interface BlocklistPatch {
  name?: string;
  zone?: string;
  dqsKey?: string | null;
  enabled?: boolean;
  ipv6?: boolean;
  action?: BlocklistAction;
  weight?: number;
  codes?: ReturnCode[];
}

export interface BlocklistProbe {
  subject: string;
  query: string;
  expect: "listed" | "not_listed" | (string & {});
  outcome: "listed" | "not_listed" | "refused" | "timeout" | (string & {});
  answers: string[];
}

export interface BlocklistTest {
  status: HealthStatus | (string & {});
  answer: string | null;
  checkedAt: string;
  probes: BlocklistProbe[];
  blocklist: Blocklist;
}

export interface LookupResult {
  id: string;
  name: string;
  queryZone: string;
  action: BlocklistAction | (string & {});
  outcome: "listed" | "not_listed" | "ignored" | "refused" | "timeout" | (string & {});
  answers: string[];
  meanings: string[];
}

export type SenderList = "allow" | "block";
export type SenderKind = "address" | "domain" | "ip";

export interface SenderEntry {
  id: string;
  list: SenderList | (string & {});
  kind: SenderKind | (string & {});
  value: string;
  action: "reject" | "junk" | null | (string & {});
  note: string;
  createdAt: string;
}

export interface NewSenderEntry {
  list: SenderList;
  kind: SenderKind;
  value: string;
  action?: "reject" | "junk";
  note?: string;
}

export interface Lookup {
  value: string;
  kind: "ip" | "domain" | "address" | (string & {});
  results: LookupResult[];
  senders: SenderEntry[];
}

const BASE = "/api/admin/antispam";
const enc = encodeURIComponent;

export const antispamApi = {
  settings: (signal?: AbortSignal) => request<AntispamSettings>("GET", `${BASE}/settings`, undefined, signal),
  updateSettings: (patch: AntispamSettingsPatch) => request<AntispamSettings>("PATCH", `${BASE}/settings`, patch),
  presets: (signal?: AbortSignal) =>
    request<{ items: BlocklistPreset[] }>("GET", `${BASE}/blocklist-presets`, undefined, signal).then((answer) => answer.items),
  blocklists: (signal?: AbortSignal) => request<Page<Blocklist>>("GET", `${BASE}/blocklists`, undefined, signal).then((page) => page.items),
  createBlocklist: (blocklist: NewBlocklist) => request<Blocklist>("POST", `${BASE}/blocklists`, blocklist),
  updateBlocklist: (id: string, patch: BlocklistPatch) => request<Blocklist>("PATCH", `${BASE}/blocklists/${enc(id)}`, patch),
  deleteBlocklist: (id: string) => request<void>("DELETE", `${BASE}/blocklists/${enc(id)}`),
  testBlocklist: (id: string) => request<BlocklistTest>("POST", `${BASE}/blocklists/${enc(id)}/test`, {}),
  lookup: (value: string) => request<Lookup>("POST", `${BASE}/lookup`, { value }),
  senders: (signal?: AbortSignal) => request<Page<SenderEntry>>("GET", `${BASE}/senders`, undefined, signal).then((page) => page.items),
  createSender: (entry: NewSenderEntry, signal?: AbortSignal) => request<SenderEntry>("POST", `${BASE}/senders`, entry, signal),
  deleteSender: (id: string) => request<void>("DELETE", `${BASE}/senders/${enc(id)}`),
};
