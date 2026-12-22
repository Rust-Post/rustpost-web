import { CSRF_HEADER, NetworkError } from "@rustpost/jmap-client";
import { problemFrom, request } from "./http.ts";

/**
 * The content filter of the admin contract (server docs/admin-api.md,
 * "Content filter: settings, test, quarantine", "Content filter: reputation
 * and campaigns" and "Content filter: Rspamd"; docs/spam-engine.md). The
 * settings document's shape is `rp_spam::settings::Settings`; the console
 * edits the fields it knows and sends every other field back untouched, so a
 * section added by a newer server survives a save.
 */

export type EngineMode = "native" | "rspamd" | "hybrid" | "shadow";
export type FailurePolicy = "native" | "accept" | "tempfail";

export interface AnalyzerSettings {
  enabled: boolean;
  multiplier: number;
  observe: boolean;
}

export interface RuleOverride {
  enabled?: boolean;
  weight?: number;
}

export interface CategoryCap {
  maxPositive: number;
  maxNegative: number;
}

export interface Brand {
  name: string;
  domains: string[];
}

export interface UrlList {
  zone: string;
  enabled: boolean;
  ips: boolean;
}

/** What a link on a downloaded list does: Junk at least, or only its weight. */
export type FeedAction = "junk" | "score";

/** A downloaded list of dangerous host names (`urls.feeds`). */
export interface UrlFeed {
  name: string;
  /** https:// only. */
  url: string;
  enabled: boolean;
  action: FeedAction;
  refreshMinutes: number;
}

export interface EngineDocument {
  mode: EngineMode | (string & {});
  primary: "native" | "rspamd" | (string & {});
  observe: boolean;
  contentReject: boolean;
  quarantineThreshold: number | null;
  quarantineDays: number;
  headers: { status: boolean; score: boolean; flag: boolean; report: boolean; stripIncoming: boolean };
  limits: {
    maxMessageBytes: number;
    maxMimeParts: number;
    maxMimeDepth: number;
    maxUrls: number;
    maxTextBytes: number;
    maxHtmlBytes: number;
    maxAttachments: number;
    analyzerTimeoutMs: number;
    totalTimeoutMs: number;
    maxConcurrent: number;
  };
  analyzers: Record<string, AnalyzerSettings>;
  rules: Record<string, RuleOverride>;
  categories: Record<string, CategoryCap>;
  phishing: { protectedDomains: string[]; brands: Brand[]; includeLocalDomains: boolean; freeMailDomains: string[] };
  urls: {
    dnsbl: UrlList[];
    feeds: UrlFeed[];
    blocklist: string[];
    allowlist: string[];
    shorteners: string[];
    maxLookups: number;
    cacheSize: number;
    cacheTtlSeconds: number;
  };
  bayes: {
    minSpam: number;
    minHam: number;
    scopes: { user: boolean; domain: boolean; global: boolean };
    globalFromFeedback: boolean;
    spamThreshold: number;
    hamThreshold: number;
    maxTokens: number;
    tokenTtlDays: number;
    dailyUserLimit: number;
  };
  ml: {
    dimensionBits: number;
    minSamples: number;
    learnFromFeedback: boolean;
    retrainHours: number;
    maxCorpus: number;
    spamThreshold: number;
    hamThreshold: number;
    epochs: number;
    learningRate: number;
    l2: number;
  };
  campaign: { maxDistance: number; ttlDays: number; minReports: number; shareReports: boolean; burstSenders: number };
  reputation: {
    halfLifeDays: number;
    minMessages: number;
    badRatio: number;
    goodMessages: number;
    useContacts: boolean;
    useCorrespondents: boolean;
    spikeFactor: number;
  };
  rspamd: {
    url: string;
    controllerUrl: string;
    /** `********` when one is saved; never the password itself. */
    password: string;
    timeoutMs: number;
    failurePolicy: FailurePolicy | (string & {});
    breaker: { failures: number; openSeconds: number };
    weight: number;
    suppress: string[];
    learn: boolean;
    insecureTls: boolean;
  };
  /** Sections this console does not edit (`classify`, newer ones). */
  [section: string]: unknown;
}

/** What the API shows instead of a saved Rspamd password. */
export const REDACTED = "********";

export interface EngineSettings {
  settings: EngineDocument;
  /** Pass back as `expectedVersion`; 0 before the first save. */
  version: number;
  source: "default" | "database" | (string & {});
  updatedAt: string | null;
  /** The analyzers this node runs. */
  analyzers: string[];
}

export interface EngineRule {
  id: string;
  analyzer: string;
  category: string;
  description: string;
  defaultWeight: number;
  weight: number;
  enabled: boolean;
  group: string | null;
  customized: boolean;
}

export interface ImportResult {
  version: number;
  domainPolicies: number;
  skippedDomains: string[];
  /** The document's Rspamd is another host's: no password was kept for it. */
  rspamdPasswordCleared?: boolean;
  /** Allowed and blocked senders of the document, to add one by one. */
  senders: unknown[];
}

export interface AnalyzeRequest {
  raw: string;
  envelope?: { clientIp?: string; helo?: string; mailFrom?: string; rcpt?: string[] };
  verifySender?: boolean;
  compare?: boolean;
}

/** One signal of a trace or a test (`rp_spam::score::Signal`). */
export interface EngineSignal {
  rule: string;
  analyzer: string;
  category: string;
  score: number;
  explanation: string;
  evidence?: string[];
  durationMs?: number;
  /** group | observe; absent when the signal counted. */
  suppressed?: string | null;
}

export interface EnginePolicy {
  junkThreshold: number;
  rejectThreshold: number;
  quarantineThreshold: number | null;
  contentReject: boolean;
}

export interface EngineDecision {
  disposition: string;
  reason: string;
  authScore: number;
  contentScore: number;
  total: number;
  policy: EnginePolicy;
}

export interface EngineRecipient {
  rcpt: string;
  disposition: string;
  decision: EngineDecision;
  contentScore: number;
  positive: number;
  negative: number;
  categories: Record<string, number>;
  capped?: Record<string, number>;
  /** When recipients differ. */
  signals?: EngineSignal[];
  shadow?: { side: string; disposition: string; total: number; contentScore: number; signals: EngineSignal[] };
}

export interface EngineAnalyzerReport {
  analyzer: string;
  /** `{ status: "ok" }`, `{ status: "error", detail }`; older traces may carry a plain string. */
  status: string | { status: string; detail?: string };
  durationMs: number;
  facts?: Record<string, unknown> | null;
}

/** `verdict.engine` of a trace and `engine` of a test. */
export interface EngineTrace {
  mode: string;
  observe?: boolean;
  plan?: { primary?: string; shadow?: string | null; tempfail?: boolean; rspamd_failed?: boolean; rspamdFailed?: boolean };
  elapsedMs?: number;
  truncated?: boolean;
  rspamdScore?: number | null;
  analyzers?: EngineAnalyzerReport[];
  /** When every recipient has the same signals. */
  signals?: EngineSignal[] | null;
  recipients?: EngineRecipient[];
  disagreements?: number[];
}

export interface Analysis {
  auth: {
    verified: boolean;
    action: string;
    reason: string | null;
    score: number;
    tests: string[];
    spf: string;
    dmarc: string;
    dkimPass: boolean;
  };
  engine: EngineTrace;
  message: {
    size: number;
    truncated: boolean;
    subject: string;
    parts: number;
    links: string[];
    attachments: { name: string | null; type: string; size: number; sniffed: string }[];
    authenticatedDomain: string | null;
  };
}

export interface AnalyzerStats {
  analyzer: string;
  runs: number;
  errors: number;
  timeouts: number;
  skipped: number;
  p50Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
}

export interface EngineStats {
  node: string;
  messages: Record<string, number>;
  analyzers: AnalyzerStats[];
  analysisP50Ms: number | null;
  analysisP95Ms: number | null;
  analysisP99Ms: number | null;
  feedback: Record<string, number>;
  training: Record<string, number>;
  disagreements: number;
  /** 0 closed, 1 half-open, 2 open. */
  rspamdBreaker: number;
  caches: Record<string, unknown>;
  modelVersion: number;
}

export interface Disagreement {
  id: string;
  traceId: string | null;
  at: string;
  sender: string;
  subject: string | null;
  native: string;
  rspamd: string;
  nativeScore: number;
  rspamdScore: number;
  primary: string;
  detail: unknown;
}

export interface DomainPolicy {
  junkThreshold?: number;
  rejectThreshold?: number;
  /** null turns quarantine off for the domain; absent follows the server. */
  quarantineThreshold?: number | null;
  contentReject?: boolean;
  allowUserPreferences?: boolean;
}

export interface DomainPolicyView {
  domain: string;
  policy: DomainPolicy;
}

export interface QuarantineEntry {
  id: string;
  rcpt: string;
  sender: string;
  subject: string | null;
  score: number;
  reason: string;
  traceId: string | null;
  size: number;
  createdAt: string;
  expiresAt: string;
  /** held, or releasing while a release delivers it. */
  state: string;
}

export interface CursorPage<T> {
  items: T[];
  next: string | null;
}

export interface RspamdTest {
  ok: boolean;
  latencyMs: number;
  version?: string | null;
  error?: string | null;
  controller?: { ok: boolean; error?: string | null } | null;
}

export type ReputationKind = "address" | "domain" | "ip";

export interface ReputationEntry {
  org: string | null;
  messages: number;
  spamReports: number;
  hamReports: number;
  recentMessages: number;
  spamRatio: number;
  bad: boolean;
  good: boolean;
  firstSeen: string | null;
  updatedAt: string | null;
}

export interface SenderReputation {
  kind: string;
  key: string;
  items: ReputationEntry[];
}

export interface SpamCampaign {
  fingerprint: string;
  firstSeen: string;
  lastSeen: string;
  sightings: number;
  senders: number;
  burstSenders: number;
  burstDay: string | null;
  spamReports: number;
  hamReports: number;
}

export const ENGINE_BASE = "/api/admin/antispam/engine";
const enc = encodeURIComponent;

function query(params: Record<string, string | number | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") search.set(name, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

/**
 * Downloads a file the server answers with. A failed answer is never the
 * file: it fails with the problem, and the request is never sent twice.
 */
export async function fetchFile(path: string, signal?: AbortSignal): Promise<Blob> {
  let response: Response;
  try {
    response = await globalThis.fetch(path, { credentials: "same-origin", signal, headers: { Accept: "*/*" } });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new NetworkError(error);
  }
  if (!response.ok) throw await problemFrom(response);
  return response.blob();
}

export const engineApi = {
  settings: (signal?: AbortSignal) => request<EngineSettings>("GET", `${ENGINE_BASE}/settings`, undefined, signal),
  saveSettings: (settings: EngineDocument, expectedVersion: number, signal?: AbortSignal) =>
    request<EngineSettings>("PUT", `${ENGINE_BASE}/settings`, { settings, expectedVersion }, signal),
  resetWeights: (expectedVersion: number, signal?: AbortSignal) =>
    request<EngineSettings>("POST", `${ENGINE_BASE}/settings/reset-weights`, { expectedVersion }, signal),
  rules: (signal?: AbortSignal) => request<{ items: EngineRule[] }>("GET", `${ENGINE_BASE}/rules`, undefined, signal).then((answer) => answer.items),
  exportDocument: (signal?: AbortSignal) => fetchFile(`${ENGINE_BASE}/export`, signal),
  importDocument: (document: unknown, expectedVersion: number, signal?: AbortSignal) =>
    request<ImportResult>("POST", `${ENGINE_BASE}/import`, { document, expectedVersion }, signal),
  analyze: (body: AnalyzeRequest, signal?: AbortSignal) => request<Analysis>("POST", `${ENGINE_BASE}/analyze`, body, signal),
  stats: (signal?: AbortSignal) => request<EngineStats>("GET", `${ENGINE_BASE}/stats`, undefined, signal),
  metricsUrl: `${ENGINE_BASE}/metrics`,
  disagreements: (after: string | null, limit: number, signal?: AbortSignal) =>
    request<CursorPage<Disagreement>>("GET", `${ENGINE_BASE}/disagreements${query({ after, limit })}`, undefined, signal),
  domainPolicy: (domain: string, signal?: AbortSignal) =>
    request<DomainPolicyView>("GET", `${ENGINE_BASE}/domains/${enc(domain)}`, undefined, signal),
  saveDomainPolicy: (domain: string, policy: DomainPolicy, signal?: AbortSignal) =>
    request<DomainPolicyView>("PUT", `${ENGINE_BASE}/domains/${enc(domain)}`, policy, signal),
  deleteDomainPolicy: (domain: string, signal?: AbortSignal) => request<void>("DELETE", `${ENGINE_BASE}/domains/${enc(domain)}`, undefined, signal),
  quarantine: (params: { domain?: string; after?: string | null; limit?: number }, signal?: AbortSignal) =>
    request<CursorPage<QuarantineEntry>>("GET", `${ENGINE_BASE}/quarantine${query(params)}`, undefined, signal),
  quarantineRawUrl: (id: string) => `${ENGINE_BASE}/quarantine/${enc(id)}/raw`,
  quarantineRaw: (id: string, signal?: AbortSignal) => fetchFile(`${ENGINE_BASE}/quarantine/${enc(id)}/raw`, signal),
  release: (id: string, signal?: AbortSignal) => request<QuarantineEntry>("POST", `${ENGINE_BASE}/quarantine/${enc(id)}/release`, {}, signal),
  deleteQuarantined: (id: string, signal?: AbortSignal) => request<void>("DELETE", `${ENGINE_BASE}/quarantine/${enc(id)}`, undefined, signal),
  testRspamd: (rspamd: EngineDocument["rspamd"] | undefined, signal?: AbortSignal) =>
    request<RspamdTest>("POST", `${ENGINE_BASE}/rspamd/test`, rspamd ? { rspamd } : {}, signal),
  reputation: (kind: ReputationKind, key: string, signal?: AbortSignal) =>
    request<SenderReputation>("GET", `${ENGINE_BASE}/reputation${query({ kind, key })}`, undefined, signal),
  resetReputation: (kind: ReputationKind, key: string, signal?: AbortSignal) =>
    request<{ removed: number }>("DELETE", `${ENGINE_BASE}/reputation`, { kind, key }, signal),
  campaigns: (limit: number, order: "sightings" | "reports", signal?: AbortSignal) =>
    request<{ items: SpamCampaign[] }>("GET", `${ENGINE_BASE}/campaigns${query({ limit, order })}`, undefined, signal).then((answer) => answer.items),
};

/** The CSRF header for the few requests that do not go through `request`. */
export const CSRF = { [CSRF_HEADER]: "1" } as const;
