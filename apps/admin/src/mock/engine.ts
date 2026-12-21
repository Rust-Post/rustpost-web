import type { Job } from "../api/bayes.ts";
import type { DomainPolicy, EngineDocument, EngineSignal, QuarantineEntry, SpamCampaign } from "../api/engine.ts";
import type { ModelVersion } from "../api/models.ts";
import type { FieldError } from "../api/types.ts";
import { ANALYZERS, CATALOG, CATEGORY_CAPS } from "./engineCatalog.ts";

/**
 * The content filter of the admin contract, in memory: settings with
 * compare-and-set and the server's validation (rp_spam::settings), the rule
 * catalog, export and import, the test of a message, statistics, domain
 * policies, quarantine, Rspamd's connection test, reputation and campaigns,
 * and the lanes not merged yet (Bayes and training jobs, model versions).
 *
 * Jobs advance one step each time the jobs are read, so tests can follow
 * them without waiting. In the Rspamd test, 127.0.0.1 and localhost answer;
 * any other host does not, and the controller refuses the password "wrong".
 * In the message test, telling words fire rules: "password", "urgent",
 * "winner", links to paypa1.example or bit.ly, an .exe attachment, GTUBE.
 */

type Json = Record<string, unknown>;

export interface EngineActor {
  serverAdmin: boolean;
  manages(domain: string): boolean;
}

export interface EngineHost {
  now(): number;
  domains(): string[];
  /** Whether an account (or alias) with this address exists. */
  hasAddress(address: string): boolean;
  /** The inbound filter's thresholds, the global policy's base. */
  thresholds(): { junk: number; reject: number };
  senders(): { list: string; kind: string; value: string; action: string | null; note: string }[];
  traceIds(): string[];
}

const REDACTED = "********";

/** The category keywords of docs/classify.md 4, as configured. */
const CLASSIFY_LABELS = [
  "RP-Finance",
  "RP-Shopping",
  "RP-Personal",
  "RP-Work",
  "RP-Development",
  "RP-Promotions",
  "RP-Travel",
  "RP-Invoices",
  "RP-ActionRequired",
];

/** Words that make the mock's zero-shot model pick a category. */
const CLASSIFY_WORDS: Record<string, RegExp> = {
  "RP-Finance": /bank|account|payment|transfer|banco/i,
  "RP-Shopping": /order|cart|shop|pedido/i,
  "RP-Personal": /mom|dad|family|birthday|familia/i,
  "RP-Work": /meeting|project|deadline|reunión/i,
  "RP-Development": /pull request|commit|build|deploy/i,
  "RP-Promotions": /% off|sale|discount|oferta/i,
  "RP-Travel": /flight|hotel|booking|vuelo/i,
  "RP-Invoices": /invoice|factura|receipt/i,
  "RP-ActionRequired": /confirm|action required|urgent|verify/i,
};

function problem(status: number, code: string, title: string, extra: Json = {}): Response {
  return new Response(JSON.stringify({ type: "about:blank", title, status, code, ...extra }), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });
}
const invalid = (errors: FieldError[]) => problem(422, "request.invalid", "Invalid request", { errors });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const notFound = () => problem(404, "not_found", "Not found");
const forbidden = () => problem(403, "admin.forbidden", "Not allowed for this admin role");
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const isDomain = (value: unknown) => typeof value === "string" && DOMAIN.test(value.toLowerCase().replace(/\.$/, ""));
const isZone = (value: unknown) => typeof value === "string" && DOMAIN.test(value.toLowerCase());

function validUrl(text: unknown): boolean {
  if (typeof text !== "string") return false;
  try {
    const url = new URL(text);
    return (
      (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname) && !url.username && !url.password && !url.search && !url.hash
    );
  } catch {
    return false;
  }
}

export function defaultDocument(): EngineDocument {
  return {
    mode: "native",
    primary: "native",
    observe: false,
    contentReject: false,
    quarantineThreshold: null,
    quarantineDays: 30,
    headers: { status: true, score: true, flag: true, report: false, stripIncoming: true },
    limits: {
      maxMessageBytes: 2 * 1024 * 1024,
      maxMimeParts: 200,
      maxMimeDepth: 12,
      maxUrls: 200,
      maxTextBytes: 512 * 1024,
      maxHtmlBytes: 1024 * 1024,
      maxAttachments: 50,
      analyzerTimeoutMs: 3000,
      totalTimeoutMs: 8000,
      maxConcurrent: 8,
    },
    analyzers: {},
    rules: {},
    categories: {},
    phishing: {
      protectedDomains: [],
      brands: [
        { name: "PayPal", domains: ["paypal.com", "paypal.me", "paypalobjects.com"] },
        { name: "Microsoft", domains: ["microsoft.com", "live.com", "outlook.com", "office.com"] },
        { name: "Apple", domains: ["apple.com", "icloud.com", "me.com"] },
        { name: "Google", domains: ["google.com", "gmail.com", "youtube.com"] },
        { name: "Amazon", domains: ["amazon.com", "amazon.es", "amazonaws.com"] },
        { name: "Correos", domains: ["correos.es", "correos.com"] },
        { name: "BBVA", domains: ["bbva.com", "bbva.es", "bbva.mx"] },
      ],
      includeLocalDomains: true,
      freeMailDomains: [
        "gmail.com",
        "googlemail.com",
        "outlook.com",
        "hotmail.com",
        "hotmail.es",
        "yahoo.com",
        "yahoo.es",
        "icloud.com",
        "proton.me",
        "gmx.com",
      ],
    },
    urls: {
      dnsbl: [],
      feeds: [
        { name: "CERT Polska", url: "https://hole.cert.pl/domains/v2/domains.txt", enabled: true, action: "junk", refreshMinutes: 60 },
      ],
      blocklist: [],
      allowlist: [],
      shorteners: ["bit.ly", "bitly.com", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "cutt.ly", "rb.gy", "t.ly"],
      maxLookups: 20,
      cacheSize: 10_000,
      cacheTtlSeconds: 3600,
    },
    bayes: {
      minSpam: 200,
      minHam: 200,
      scopes: { user: true, domain: true, global: true },
      globalFromFeedback: false,
      spamThreshold: 0.9,
      hamThreshold: 0.1,
      maxTokens: 1000,
      tokenTtlDays: 180,
      dailyUserLimit: 500,
    },
    ml: {
      dimensionBits: 18,
      minSamples: 500,
      learnFromFeedback: false,
      retrainHours: 24,
      maxCorpus: 20_000,
      spamThreshold: 0.9,
      hamThreshold: 0.1,
      epochs: 8,
      learningRate: 0.05,
      l2: 1e-6,
    },
    campaign: { maxDistance: 3, ttlDays: 30, minReports: 3, shareReports: false, burstSenders: 20 },
    reputation: { halfLifeDays: 30, minMessages: 5, badRatio: 0.3, goodMessages: 20, useContacts: true, useCorrespondents: true, spikeFactor: 10 },
    rspamd: {
      url: "http://127.0.0.1:11333",
      controllerUrl: "http://127.0.0.1:11334",
      password: "",
      timeoutMs: 5000,
      failurePolicy: "native",
      breaker: { failures: 5, openSeconds: 30 },
      weight: 1,
      suppress: ["R_SPF_*", "R_DKIM_*", "DMARC_*", "ARC_*", "RBL_*", "RECEIVED_SPAMHAUS_*", "RCVD_IN_DNSWL_*", "BAYES_*"],
      learn: false,
      insecureTls: false,
    },
    // A section the console does not edit (the local models): kept as it is.
    classify: {
      enabled: false,
      modelDir: "/var/lib/rustpost/models",
      zeroShotModel: "multilingual-zeroshot-small",
      phishingModel: "phishing-scam-detector-base",
      quantized: true,
      threads: 1,
      maxConcurrent: 2,
      maxTokens: 256,
      phishingMaxTokens: 256,
      phishingThreshold: 0.9,
      hypothesisLanguage: "en",
      labels: CLASSIFY_LABELS.map((keyword) => ({
        keyword,
        hypothesisEn: `This message is about ${keyword.slice(3).toLowerCase()}.`,
        hypothesisEs: `Este mensaje trata de ${keyword.slice(3).toLowerCase()}.`,
        threshold: 0.8,
      })),
      maxPerMessage: 3,
      batchSize: 20,
    },
  };
}

/** The fields each section may have (`deny_unknown_fields` on the server). */
const SHAPE: Record<string, string[]> = {
  "": Object.keys(defaultDocument()),
  headers: ["status", "score", "flag", "report", "stripIncoming"],
  limits: Object.keys(defaultDocument().limits),
  phishing: ["protectedDomains", "brands", "includeLocalDomains", "freeMailDomains"],
  urls: Object.keys(defaultDocument().urls),
  bayes: Object.keys(defaultDocument().bayes),
  "bayes.scopes": ["user", "domain", "global"],
  ml: Object.keys(defaultDocument().ml),
  campaign: Object.keys(defaultDocument().campaign),
  reputation: Object.keys(defaultDocument().reputation),
  rspamd: Object.keys(defaultDocument().rspamd),
  "rspamd.breaker": ["failures", "openSeconds"],
};

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Fills missing fields with defaults (serde `default`), section by section. */
function withDefaults(input: Json): Json {
  const defaults = defaultDocument() as unknown as Json;
  const merged: Json = { ...defaults, ...input };
  for (const [section, value] of Object.entries(defaults)) {
    // Maps of named entries are taken as they are; sections (classify too) get their missing fields, as serde does.
    if (isObject(value) && isObject(input[section]) && !["analyzers", "rules", "categories"].includes(section)) {
      const inner = { ...value, ...(input[section] as Json) };
      for (const [key, nested] of Object.entries(value)) {
        if (isObject(nested) && isObject((input[section] as Json)[key])) inner[key] = { ...nested, ...((input[section] as Json)[key] as Json) };
      }
      merged[section] = inner;
    }
  }
  // A list's missing fields get their defaults, as serde gives them.
  const urls = merged.urls;
  if (isObject(urls) && Array.isArray(urls.feeds)) {
    merged.urls = { ...urls, feeds: urls.feeds.map((feed) => (isObject(feed) ? { enabled: true, action: "junk", refreshMinutes: 60, ...feed } : feed)) };
  }
  return merged;
}

const RULE_IDS = new Set(CATALOG.map(([id]) => id));
const num = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const between = (value: unknown, low: number, high: number) => num(value) && value >= low && value <= high;
const whole = (value: unknown, low: number, high: number) => Number.isInteger(value) && between(value, low, high);

/** `Settings::validate` and the serde checks, field by field. */
export function validateDocument(input: unknown): FieldError[] {
  const errors: FieldError[] = [];
  const bad = (field: string, code: string) => errors.push({ field, code });
  if (!isObject(input)) return [{ field: "", code: "value.invalid" }];
  for (const [section, allowed] of Object.entries(SHAPE)) {
    const value = section ? section.split(".").reduce<unknown>((at, key) => (isObject(at) ? at[key] : undefined), input) : input;
    if (value === undefined) continue;
    if (!isObject(value)) {
      bad(section, "value.invalid");
      continue;
    }
    for (const key of Object.keys(value)) if (!allowed.includes(key)) return [{ field: key, code: "field.unknown" }];
  }
  const d = withDefaults(input) as unknown as EngineDocument;
  if (!["native", "rspamd", "hybrid", "shadow"].includes(String(d.mode))) return [{ field: "", code: "value.invalid" }];
  if (!["native", "rspamd"].includes(String(d.primary))) return [{ field: "", code: "value.invalid" }];
  if (d.quarantineThreshold !== null && !between(d.quarantineThreshold, 0, 1000)) bad("quarantineThreshold", "threshold.range");
  if (!whole(d.quarantineDays, 1, 3650)) bad("quarantineDays", "value.range");
  const l = d.limits;
  const limits: [keyof typeof l, number, number][] = [
    ["maxMessageBytes", 16 * 1024, 64 * 1024 * 1024],
    ["maxMimeParts", 1, 10_000],
    ["maxMimeDepth", 1, 100],
    ["maxUrls", 1, 10_000],
    ["maxTextBytes", 1024, 16 * 1024 * 1024],
    ["maxHtmlBytes", 1024, 16 * 1024 * 1024],
    ["maxAttachments", 1, 1000],
    ["maxConcurrent", 1, 1024],
    ["analyzerTimeoutMs", 10, 120_000],
    ["totalTimeoutMs", 10, 300_000],
  ];
  for (const [name, low, high] of limits) if (!whole(l[name], low, high)) bad(`limits.${name}`, "value.range");
  for (const [name, analyzer] of Object.entries(d.analyzers ?? {})) {
    if (!ANALYZERS.includes(name)) bad(`analyzers.${name}`, "analyzer.unknown");
    if (!between(analyzer?.multiplier ?? 1, 0, 10)) bad(`analyzers.${name}.multiplier`, "value.range");
  }
  for (const [id, rule] of Object.entries(d.rules ?? {})) {
    if (!RULE_IDS.has(id) && !id.startsWith("RSPAMD:")) bad(`rules.${id}`, "rule.unknown");
    if (rule?.weight !== undefined && !between(rule.weight, -100, 100)) bad(`rules.${id}.weight`, "weight.range");
  }
  for (const [category, cap] of Object.entries(d.categories ?? {})) {
    if (!CATEGORY_CAPS[category]) return [{ field: "", code: "value.invalid" }];
    if (!between(cap?.maxPositive, 0, 100)) bad(`categories.${category}.maxPositive`, "value.range");
    if (!between(cap?.maxNegative, -100, 0)) bad(`categories.${category}.maxNegative`, "value.range");
  }
  const domains = (list: unknown, field: string) => {
    if (!Array.isArray(list)) return bad(field, "value.invalid");
    if (list.length > 5000) bad(field, "list.too_long");
    list.forEach((item, index) => {
      if (!isDomain(item)) bad(`${field}[${index}]`, "domain.invalid");
    });
  };
  domains(d.phishing.protectedDomains, "phishing.protectedDomains");
  domains(d.phishing.freeMailDomains, "phishing.freeMailDomains");
  d.phishing.brands.forEach((brand, index) => {
    const name = String(brand?.name ?? "").trim();
    if ([...name].length < 3 || [...name].length > 64) bad(`phishing.brands[${index}].name`, "value.invalid");
    domains(brand?.domains, `phishing.brands[${index}].domains`);
  });
  if (d.phishing.brands.length > 500) bad("phishing.brands", "list.too_long");
  domains(d.urls.blocklist, "urls.blocklist");
  domains(d.urls.allowlist, "urls.allowlist");
  domains(d.urls.shorteners, "urls.shorteners");
  d.urls.dnsbl.forEach((list, index) => {
    if (!isZone(list?.zone)) bad(`urls.dnsbl[${index}].zone`, "zone.invalid");
  });
  if (d.urls.dnsbl.length > 20) bad("urls.dnsbl", "list.too_long");
  const feedUrls = new Set<string>();
  const feeds: unknown[] = Array.isArray(d.urls.feeds) ? d.urls.feeds : [];
  if (!Array.isArray(d.urls.feeds)) bad("urls.feeds", "value.invalid");
  feeds.forEach((feed, index) => {
    if (!isObject(feed)) {
      bad(`urls.feeds[${index}]`, "value.invalid");
      return;
    }
    // serde refuses any other field (`deny_unknown_fields`).
    const known = ["name", "url", "enabled", "action", "refreshMinutes"];
    if (Object.keys(feed).some((key) => !known.includes(key))) bad(`urls.feeds[${index}]`, "field.unknown");
    const name = typeof feed.name === "string" ? feed.name.trim() : "";
    if (name.length === 0 || [...name].length > 64) bad(`urls.feeds[${index}].name`, "value.invalid");
    if (feed.action !== "junk" && feed.action !== "score") bad(`urls.feeds[${index}].action`, "value.invalid");
    if (typeof feed.enabled !== "boolean") bad(`urls.feeds[${index}].enabled`, "value.invalid");
    const url = typeof feed.url === "string" ? feed.url : "";
    let canonical: string | null = null;
    try {
      const parsed = new URL(url);
      const valid = parsed.protocol === "https:" && parsed.hostname !== "" && !parsed.username && !parsed.password && new TextEncoder().encode(url).length <= 2048;
      if (valid) canonical = parsed.href;
    } catch {
      canonical = null;
    }
    // Compared as the server compares them: HTTPS://X/a is https://x/a.
    if (canonical === null) bad(`urls.feeds[${index}].url`, "feed.url_invalid");
    else if (feedUrls.has(canonical)) bad(`urls.feeds[${index}].url`, "feed.duplicate");
    if (canonical !== null) feedUrls.add(canonical);
    if (!whole(feed.refreshMinutes, 15, 1440)) bad(`urls.feeds[${index}].refreshMinutes`, "value.range");
  });
  if (feeds.length > 10) bad("urls.feeds", "list.too_long");
  if (!whole(d.urls.maxLookups, 0, 200)) bad("urls.maxLookups", "value.range");
  if (!whole(d.urls.cacheSize, 1, 1_000_000)) bad("urls.cacheSize", "value.range");
  if (!whole(d.urls.cacheTtlSeconds, 1, 7 * 86_400)) bad("urls.cacheTtlSeconds", "value.range");
  const b = d.bayes;
  if (!between(b.spamThreshold, 0, 1) || b.spamThreshold <= 0.5) bad("bayes.spamThreshold", "value.range");
  if (!between(b.hamThreshold, 0, 1) || b.hamThreshold >= 0.5) bad("bayes.hamThreshold", "value.range");
  if (!whole(b.minSpam, 1, 1_000_000)) bad("bayes.minSpam", "value.range");
  if (!whole(b.minHam, 1, 1_000_000)) bad("bayes.minHam", "value.range");
  if (!whole(b.maxTokens, 50, 10_000)) bad("bayes.maxTokens", "value.range");
  if (!whole(b.tokenTtlDays, 1, 3650)) bad("bayes.tokenTtlDays", "value.range");
  if (!whole(b.dailyUserLimit, 1, 1_000_000)) bad("bayes.dailyUserLimit", "value.range");
  const m = d.ml;
  if (!whole(m.dimensionBits, 10, 24)) bad("ml.dimensionBits", "value.range");
  if (!whole(m.minSamples, 10, 10_000_000)) bad("ml.minSamples", "value.range");
  if (!whole(m.maxCorpus, 100, 1_000_000)) bad("ml.maxCorpus", "value.range");
  if (!whole(m.retrainHours, 0, 24 * 365)) bad("ml.retrainHours", "value.range");
  if (!between(m.spamThreshold, 0, 1) || m.spamThreshold <= 0.5) bad("ml.spamThreshold", "value.range");
  if (!between(m.hamThreshold, 0, 1) || m.hamThreshold >= 0.5) bad("ml.hamThreshold", "value.range");
  if (!whole(m.epochs, 1, 100)) bad("ml.epochs", "value.range");
  if (!between(m.learningRate, 1e-6, 1)) bad("ml.learningRate", "value.range");
  if (!between(m.l2, 0, 1)) bad("ml.l2", "value.range");
  const c = d.campaign;
  if (!whole(c.maxDistance, 0, 12)) bad("campaign.maxDistance", "value.range");
  if (!whole(c.ttlDays, 1, 3650)) bad("campaign.ttlDays", "value.range");
  if (!whole(c.minReports, 1, 1_000_000)) bad("campaign.minReports", "value.range");
  if (!whole(c.burstSenders, 2, 1_000_000)) bad("campaign.burstSenders", "value.range");
  const r = d.reputation;
  if (!between(r.halfLifeDays, 0.5, 3650)) bad("reputation.halfLifeDays", "value.range");
  if (!between(r.minMessages, 1, 1e6)) bad("reputation.minMessages", "value.range");
  if (!between(r.badRatio, 0, 1) || r.badRatio === 0) bad("reputation.badRatio", "value.range");
  if (!between(r.goodMessages, 1, 1e6)) bad("reputation.goodMessages", "value.range");
  if (!between(r.spikeFactor, 2, 1000)) bad("reputation.spikeFactor", "value.range");
  errors.push(...validateRspamd(d.rspamd, d.mode));
  // The local models (rp_spam::classify::ClassifySettings::validate), in part.
  const k = (d.classify ?? {}) as Record<string, unknown>;
  if (typeof k.modelDir !== "string" || !k.modelDir.startsWith("/") || k.modelDir.split("/").includes("..")) bad("classify.modelDir", "path.invalid");
  if (!between(k.phishingThreshold, 0.5, 0.999)) bad("classify.phishingThreshold", "value.range");
  if (!whole(k.maxPerMessage, 1, 5)) bad("classify.maxPerMessage", "value.range");
  if (!whole(k.threads, 1, 16)) bad("classify.threads", "value.range");
  return errors;
}

function validateRspamd(s: EngineDocument["rspamd"], mode: string): FieldError[] {
  const errors: FieldError[] = [];
  const bad = (field: string, code: string) => errors.push({ field, code });
  if ((mode !== "native" || s.url !== "") && !validUrl(s.url)) bad("rspamd.url", "url.invalid");
  if (s.controllerUrl !== "" && !validUrl(s.controllerUrl)) bad("rspamd.controllerUrl", "url.invalid");
  if (s.learn && !s.controllerUrl) bad("rspamd.controllerUrl", "value.required");
  if (typeof s.password !== "string" || s.password.length > 256 || /\p{Cc}/u.test(s.password)) bad("rspamd.password", "value.invalid");
  if (!whole(s.timeoutMs, 100, 120_000)) bad("rspamd.timeoutMs", "value.range");
  if (!whole(s.breaker?.failures, 1, 1000)) bad("rspamd.breaker.failures", "value.range");
  if (!whole(s.breaker?.openSeconds, 1, 3600)) bad("rspamd.breaker.openSeconds", "value.range");
  if (!between(s.weight, 0, 10)) bad("rspamd.weight", "value.range");
  if (
    !Array.isArray(s.suppress) ||
    s.suppress.length > 500 ||
    s.suppress.some((p) => typeof p !== "string" || !p || p.length > 128 || !/^[A-Za-z0-9_*]+$/.test(p))
  ) {
    bad("rspamd.suppress", "value.invalid");
  }
  if (!["native", "accept", "tempfail"].includes(String(s.failurePolicy))) bad("rspamd.failurePolicy", "value.invalid");
  if (mode === "rspamd" && !s.url) bad("mode", "rspamd.unset");
  return errors;
}

/** Reads a submitted document: a redacted password keeps the saved one, only for the same hosts. */
function readDocument(value: unknown, previous: EngineDocument): EngineDocument | FieldError[] {
  const errors = validateDocument(value);
  const document = withDefaults(value as Json) as unknown as EngineDocument;
  if (errors.length > 0) return errors;
  if (document.rspamd.password === REDACTED) {
    const sameHosts = previous.rspamd.url === document.rspamd.url && previous.rspamd.controllerUrl === document.rspamd.controllerUrl;
    if (previous.rspamd.password && !sameHosts) return [{ field: "rspamd.password", code: "value.required" }];
    document.rspamd = { ...document.rspamd, password: previous.rspamd.password };
  }
  return document;
}

function validatePolicy(body: Json): DomainPolicy | FieldError[] {
  const allowed = ["junkThreshold", "rejectThreshold", "quarantineThreshold", "contentReject", "allowUserPreferences"];
  if (Object.keys(body).some((key) => !allowed.includes(key))) return [{ field: "", code: "value.invalid" }];
  const policy: DomainPolicy = {};
  const errors: FieldError[] = [];
  for (const field of ["junkThreshold", "rejectThreshold"] as const) {
    if (body[field] === undefined || body[field] === null) continue;
    if (!num(body[field])) return [{ field: "", code: "value.invalid" }];
    if (!between(body[field], 0, 1000)) errors.push({ field, code: "threshold.range" });
    policy[field] = body[field] as number;
  }
  if (body.quarantineThreshold === null) policy.quarantineThreshold = null;
  else if (body.quarantineThreshold !== undefined) {
    if (!num(body.quarantineThreshold)) return [{ field: "", code: "value.invalid" }];
    if (!between(body.quarantineThreshold, 0, 1000)) errors.push({ field: "quarantineThreshold", code: "threshold.range" });
    policy.quarantineThreshold = body.quarantineThreshold;
  }
  for (const field of ["contentReject", "allowUserPreferences"] as const) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== "boolean") return [{ field: "", code: "value.invalid" }];
    policy[field] = body[field] as boolean;
  }
  if (policy.junkThreshold !== undefined && policy.rejectThreshold !== undefined && policy.junkThreshold >= policy.rejectThreshold) {
    errors.push({ field: "rejectThreshold", code: "threshold.order" });
  }
  return errors.length > 0 ? errors : policy;
}

const SAMPLE_SPAM = (to: string, subject: string) =>
  [
    "Return-Path: <billing@paypa1-secure.example>",
    'From: "PayPal Service" <billing@paypa1-secure.example>',
    `To: ${to}`,
    `Subject: ${subject}`,
    "Date: Mon, 14 Dec 2026 09:12:00 +0000",
    "Message-ID: <q1@paypa1-secure.example>",
    "Content-Type: text/html; charset=utf-8",
    "",
    "<p>Your account is limited. Confirm your password urgently:</p>",
    '<a href="https://paypa1-secure.example/login">https://www.paypal.com/</a>',
    "",
  ].join("\r\n");

interface MockModel extends ModelVersion {
  modelJob?: string;
}

export class MockEngine {
  readonly #host: EngineHost;
  #document: EngineDocument = defaultDocument();
  #version = 0;
  #saved = false;
  #updatedAt: number | null = null;
  #policies = new Map<string, DomainPolicy>();
  #quarantine: (QuarantineEntry & { raw: string })[] = [];
  #jobs: Job[] = [];
  #models: MockModel[] = [];
  #corpus = { spam: 812, ham: 1430 };
  #bayes = {
    global: { spam: 420, ham: 980, tokens: 31_200 },
    domain: { spam: 220, ham: 410, tokens: 15_100 },
    user: { spam: 120, ham: 300, tokens: 5_711 },
  };
  #reputation = new Map<string, { org: string | null; messages: number; spamReports: number; hamReports: number; bad: boolean; good: boolean }[]>();
  #campaigns: SpamCampaign[] = [];
  #seq = 1;
  #analyzed = { inbox: 1824, junk: 96, quarantine: 7, reject: 0 };
  #started: number;

  constructor(host: EngineHost) {
    this.#host = host;
    const now = host.now();
    this.#started = now;
    const domains = host.domains();
    const held = [
      ["ana", "Your account is limited", 9.5, "score"],
      ["bo", "Invoice 2026-118 overdue", 8.2, "score"],
      ["lucia", "Urgent: confirm your password", 13.1, "content-reject-disabled"],
    ] as const;
    held.forEach(([user, subject, score, reason], index) => {
      const domain = domains[index % Math.max(1, domains.length)] ?? "example.org";
      const rcpt = `${user}@${domain}`;
      const created = now - (index + 1) * 3_600_000;
      this.#quarantine.push({
        id: `0193q${String(index + 1).padStart(4, "0")}`,
        rcpt,
        sender: "billing@paypa1-secure.example",
        subject,
        score,
        reason,
        traceId: host.traceIds()[index] ?? null,
        size: 4211 + index * 300,
        createdAt: iso(created),
        expiresAt: iso(created + 30 * 86_400_000),
        state: "held",
        raw: SAMPLE_SPAM(rcpt, subject),
      });
    });
    this.#models = [
      this.#model(6, now - 9 * 86_400_000, false, { accuracy: 0.962, falsePositiveRate: 0.011, falseNegativeRate: 0.071, logLoss: 0.112 }),
      this.#model(7, now - 2 * 86_400_000, true, { accuracy: 0.975, falsePositiveRate: 0.007, falseNegativeRate: 0.056, logLoss: 0.081 }),
    ];
    this.#jobs = [
      {
        id: "0193j0001",
        kind: "train-mailbox",
        state: "done",
        params: { account: `ana@${domains[0] ?? "example.org"}`, mailbox: "Junk", label: "spam" },
        progress: { processed: 150, trained: 140, unchanged: 8, corrected: 2, skipped: 0 },
        error: null,
        createdBy: "admin@rustpost.test",
        createdAt: iso(now - 86_400_000),
        updatedAt: iso(now - 86_400_000 + 60_000),
      },
    ];
    this.#reputation.set("address:bo@partner.test", [
      { org: "0193org01", messages: 10, spamReports: 4, hamReports: 0, bad: true, good: false },
      { org: null, messages: 2, spamReports: 2, hamReports: 0, bad: false, good: false },
    ]);
    this.#reputation.set("domain:partner.example", [{ org: "0193org01", messages: 48, spamReports: 0, hamReports: 1, bad: false, good: true }]);
    this.#campaigns = [
      {
        fingerprint: "3f1c0a77d2e45b10",
        firstSeen: iso(now - 5 * 86_400_000),
        lastSeen: iso(now - 600_000),
        sightings: 1250,
        senders: 830,
        burstSenders: 412,
        burstDay: iso(now).slice(0, 10),
        spamReports: 37,
        hamReports: 0,
      },
      {
        fingerprint: "a90b11c2e4f50d61",
        firstSeen: iso(now - 20 * 86_400_000),
        lastSeen: iso(now - 7_200_000),
        sightings: 310,
        senders: 2,
        burstSenders: 0,
        burstDay: null,
        spamReports: 0,
        hamReports: 4,
      },
    ];
  }

  #model(version: number, at: number, active: boolean, metrics: Partial<Record<string, number>>, bits = 18): MockModel {
    return {
      id: `0193m${String(version).padStart(4, "0")}`,
      version,
      createdAt: iso(at),
      createdBy: "admin@rustpost.test",
      dimensionBits: bits,
      extractorVersion: 1,
      samples: 2242,
      active,
      activatedAt: active ? iso(at) : null,
      metrics: {
        validation: { samples: 448, spam: 160, ham: 288, ...metrics },
        activeValidation: null,
        comparedWith: version > 1 ? version - 1 : null,
        trainingSamples: 1794,
        validationSamples: 448,
        epochs: 8,
        bestEpoch: 5,
        truncated: false,
        judgement: {
          activate: active,
          reason: active ? "it is not worse than the active version on the same validation split" : "an administrator chose another version",
        },
      },
    };
  }

  /** Test helper: the saved document, as stored (with the password). */
  get document(): EngineDocument {
    return this.#document;
  }

  get version(): number {
    return this.#version;
  }

  /** Test helper: another administrator saves (another tab, another console). */
  saveAsSomeoneElse(change: (document: EngineDocument) => EngineDocument): void {
    this.#document = change(structuredClone(this.#document));
    this.#bump();
  }

  get jobs(): readonly Job[] {
    return this.#jobs;
  }

  #bump() {
    this.#version += 1;
    this.#saved = true;
    this.#updatedAt = this.#host.now();
  }

  #view() {
    const settings = structuredClone(this.#document);
    if (settings.rspamd.password) settings.rspamd.password = REDACTED;
    return {
      settings,
      version: this.#version,
      source: this.#saved ? "database" : "default",
      updatedAt: this.#updatedAt === null ? null : iso(this.#updatedAt),
      analyzers: ["heuristics", "urls", "url-lists", "url-feeds", "bayes", "ml", "campaign", "reputation"],
    };
  }

  #rule(id: string): { enabled: boolean; weight: number; def: number } {
    const def = CATALOG.find(([rule]) => rule === id)?.[3] ?? 0;
    const saved = this.#document.rules[id];
    return { enabled: saved?.enabled ?? true, weight: saved?.weight ?? def, def };
  }

  handle(
    actor: EngineActor,
    method: string,
    segments: string[],
    body: Json,
    search: URLSearchParams,
    rawBody: unknown,
  ): Response | Promise<Response> {
    const [area, key, action, ...rest] = segments;
    // Domain policies and quarantine: domain admins for their domains too.
    if (area === "domains") return this.#domainsRoute(actor, method, key, action, body);
    if (area === "quarantine") return this.#quarantineRoute(actor, method, key, action, search);
    if (!actor.serverAdmin) return forbidden();
    if (rest.length > 0) return notFound();
    switch (`${method} ${area}${key ? `/${key}` : ""}${action ? `/${action}` : ""}`) {
      case "GET settings":
        return json(this.#view());
      case "PUT settings": {
        if (!Number.isInteger(body.expectedVersion) || !("settings" in body)) return problem(400, "request.invalid", "Invalid body");
        if (body.expectedVersion !== this.#version) return problem(409, "engine.settings_changed", "Someone else changed the settings; reload them");
        const read = readDocument(body.settings, this.#document);
        if (Array.isArray(read)) return invalid(read);
        this.#document = read;
        this.#bump();
        return json(this.#view());
      }
      case "POST settings/reset-weights": {
        if (body.expectedVersion !== this.#version) return problem(409, "engine.settings_changed", "Someone else changed the settings; reload them");
        const rules = Object.fromEntries(
          Object.entries(this.#document.rules)
            .filter(([, rule]) => rule.enabled === false)
            .map(([id]) => [id, { enabled: false }]),
        );
        const analyzers = Object.fromEntries(
          Object.entries(this.#document.analyzers).map(([name, settings]) => [name, { ...settings, multiplier: 1 }]),
        );
        this.#document = { ...this.#document, rules, analyzers, categories: {} };
        this.#bump();
        return json(this.#view());
      }
      case "GET rules":
        return json({
          items: CATALOG.map(([id, analyzer, category, weight, group, description]) => {
            const rule = this.#rule(id);
            return {
              id,
              analyzer,
              category,
              description,
              defaultWeight: weight,
              weight: rule.weight,
              enabled: rule.enabled,
              group,
              customized: !rule.enabled || rule.weight !== weight,
            };
          }),
        });
      case "GET export":
        return new Response(JSON.stringify(this.#export(), null, 2), {
          headers: { "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="rustpost-spam-config.json"' },
        });
      case "POST import":
        return this.#import(body);
      case "POST analyze":
        return this.#analyze(body);
      case "GET stats":
        return json(this.#stats());
      case "GET metrics":
        return new Response(this.#metrics(), { headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" } });
      case "GET disagreements":
        return this.#disagreements(search);
      case "POST rspamd/test":
        return this.#rspamdTest(body);
      case "GET reputation":
      case "DELETE reputation":
        return this.#reputationRoute(method, method === "GET" ? Object.fromEntries(search) : body);
      case "GET campaigns": {
        const limit = Number(search.get("limit") ?? 50);
        const order = search.get("order") ?? "sightings";
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) return invalid([{ field: "limit", code: "value.invalid" }]);
        if (order !== "sightings" && order !== "reports") return invalid([{ field: "order", code: "value.invalid" }]);
        const score = (c: SpamCampaign) => (order === "reports" ? c.spamReports + c.hamReports : c.sightings);
        return json({ items: [...this.#campaigns].sort((a, b) => score(b) - score(a)).slice(0, limit) });
      }
      case "GET classify": {
        const document = this.#document;
        const analyzer = { enabled: false, ...(document.analyzers.llm ?? {}) };
        const classify = (document.classify ?? {}) as { enabled?: boolean; labels?: { keyword: string }[] };
        const model = (name: string, kind: string, wanted: boolean, labels: string[]) => ({
          model: kind,
          wanted,
          loaded: wanted,
          loading: false,
          name,
          file: wanted ? "onnx/model_quantized.onnx" : null,
          bytes: wanted ? 141_000_000 : null,
          labels,
          error: null,
        });
        return json({
          available: true,
          enabled: Boolean(classify.enabled),
          analyzerEnabled: analyzer.enabled,
          models: [
            model("phishing-scam-detector-base", "phishing", analyzer.enabled, ["legitimate", "spam", "fraud"]),
            model("multilingual-zeroshot-small", "zeroShot", Boolean(classify.enabled), ["entailment", "neutral", "contradiction"]),
          ],
          labels: (classify.labels ?? []).map((label) => label.keyword),
          queue: {
            pending: classify.enabled ? 4 : 0,
            done: 1287,
            skipped: 31,
            failed: 2,
            oldestPending: classify.enabled ? iso(this.#host.now() - 5000) : null,
          },
          errors: [{ at: iso(this.#host.now() - 86_400_000), error: "message 0193… could not be read: it was deleted" }],
        });
      }
      case "POST classify/test": {
        const raw = typeof body.raw === "string" ? body.raw : "";
        if (!raw.trim()) return invalid([{ field: "raw", code: "value.required" }]);
        if (raw.length > 2 * 1024 * 1024) return invalid([{ field: "raw", code: "value.too_long" }]);
        const categories = CLASSIFY_LABELS.map((keyword) => {
          const probability = CLASSIFY_WORDS[keyword]!.test(raw) ? 0.91 : 0.12;
          return { keyword, probability, chosen: probability >= 0.8 };
        });
        const keywords = categories
          .filter((category) => category.chosen)
          .slice(0, 3)
          .map((category) => category.keyword.toLowerCase());
        const fraud = /paypa1|password|verify your account/i.test(raw) ? 0.94 : 0.03;
        return json({
          categories,
          keywords,
          phishing: { fraud, spam: 0.02, legitimate: Math.round((1 - fraud - 0.02) * 100) / 100 },
          errors: [],
          durationMs: 84.2,
        });
      }
      case "GET bayes":
        return json(this.#bayesStats());
      case "POST bayes/reset":
        return this.#bayesReset(body);
      case "POST train":
        return this.#trainFile(search, rawBody);
      case "POST train/mailbox":
        return this.#trainMailbox(body);
      case "GET jobs":
        this.#advance();
        return json({ items: [...this.#jobs].reverse() });
      case "GET models":
        this.#advance();
        return json({
          items: [...this.#models].reverse(),
          corpus: { ...this.#corpus, newest: iso(this.#host.now() - 3_600_000) },
          minSamples: this.#document.ml.minSamples,
          dimensionBits: this.#document.ml.dimensionBits,
          installedVersion: this.#models.find((model) => model.active)?.version ?? null,
        });
      case "POST models/train": {
        const job = this.#newJob("train-model", {}, "queued");
        return json({ id: job.id, kind: job.kind, state: job.state, createdBy: job.createdBy, createdAt: job.createdAt }, 202);
      }
    }
    if (area === "jobs" && key && !action && method === "GET") {
      this.#advance();
      const job = this.#jobs.find((candidate) => candidate.id === key);
      return job ? json(job) : notFound();
    }
    if (area === "jobs" && key && action === "cancel" && method === "POST") {
      const job = this.#jobs.find((candidate) => candidate.id === key);
      if (!job) return notFound();
      if (job.state !== "queued" && job.state !== "running") return problem(409, "job.ended", "The job has ended");
      job.state = "cancelled";
      job.updatedAt = iso(this.#host.now());
      return json(job);
    }
    if (area === "models" && key && action === "activate" && method === "POST") {
      const model = this.#models.find((candidate) => candidate.id === key);
      if (!model) return notFound();
      if (model.dimensionBits !== this.#document.ml.dimensionBits)
        return problem(409, "model.dimension_bits", "The version's dimension bits differ from the settings'");
      for (const other of this.#models) other.active = other === model;
      model.activatedAt = iso(this.#host.now());
      return json(model);
    }
    return notFound();
  }

  #export() {
    const settings = structuredClone(this.#document);
    settings.rspamd.password = "";
    return {
      format: "rustpost-spam-config",
      version: 1,
      exportedAt: Math.floor(this.#host.now() / 1000),
      settings,
      domainPolicies: [...this.#policies].map(([domain, policy]) => ({ domain, policy })),
      senders: this.#host.senders(),
    };
  }

  #import(body: Json): Response {
    if (!Number.isInteger(body.expectedVersion)) return problem(400, "request.invalid", "Invalid body");
    const document = body.document;
    if (!isObject(document) || document.format !== "rustpost-spam-config") return invalid([{ field: "format", code: "format.unknown" }]);
    if (body.expectedVersion !== this.#version) return problem(409, "engine.settings_changed", "Someone else changed the settings; reload them");
    const settings = isObject(document.settings) ? { ...document.settings } : {};
    // An export has no password: the saved one is kept when the document's
    // Rspamd is this server's; for another host it is cleared and the
    // administrator sets it again (rp-mail import_spam_configuration).
    let passwordCleared = false;
    const incoming = { ...defaultDocument().rspamd, ...(isObject(settings.rspamd) ? settings.rspamd : {}) };
    if (isObject(settings.rspamd) && settings.rspamd.password === "") {
      const saved = this.#document.rspamd;
      const sameHosts = incoming.url === saved.url && incoming.controllerUrl === saved.controllerUrl;
      if (sameHosts || !saved.password) settings.rspamd = { ...settings.rspamd, password: saved.password };
      else passwordCleared = true;
    }
    const errors = validateDocument(settings).map((error) => ({ ...error, field: `settings.${error.field}` }));
    const policies: [string, DomainPolicy][] = [];
    const skipped: string[] = [];
    const list = Array.isArray(document.domainPolicies) ? document.domainPolicies : [];
    list.forEach((entry, index) => {
      if (!isObject(entry) || !isDomain(entry.domain)) {
        errors.push({ field: `domainPolicies[${index}].domain`, code: "domain.invalid" });
        return;
      }
      const policy = validatePolicy(isObject(entry.policy) ? entry.policy : {});
      if (Array.isArray(policy)) {
        errors.push({ field: `domainPolicies[${index}].policy`, code: policy[0]?.code ?? "value.invalid" });
        return;
      }
      const domain = String(entry.domain).toLowerCase();
      if (this.#host.domains().includes(domain)) policies.push([domain, policy]);
      else skipped.push(domain);
    });
    if (errors.length > 0) return invalid(errors);
    this.#document = withDefaults(settings) as unknown as EngineDocument;
    for (const [domain, policy] of policies) this.#policies.set(domain, policy);
    this.#bump();
    return json({
      version: this.#version,
      domainPolicies: policies.length,
      skippedDomains: skipped,
      senders: Array.isArray(document.senders) ? document.senders : [],
      rspamdPasswordCleared: passwordCleared,
    });
  }

  #domainsRoute(actor: EngineActor, method: string, key: string | undefined, action: string | undefined, body: Json): Response {
    if (action) return notFound();
    if (!key) {
      if (method !== "GET") return notFound();
      return json({ items: [...this.#policies].filter(([domain]) => actor.manages(domain)).map(([domain, policy]) => ({ domain, policy })) });
    }
    const domain = key.toLowerCase();
    if (!this.#host.domains().includes(domain)) return notFound();
    if (!actor.manages(domain)) return forbidden();
    if (method === "GET") return json({ domain, policy: this.#policies.get(domain) ?? {} });
    if (method === "PUT") {
      const policy = validatePolicy(body);
      if (Array.isArray(policy)) return invalid(policy);
      this.#policies.set(domain, policy);
      return json({ domain, policy });
    }
    if (method === "DELETE") {
      this.#policies.delete(domain);
      return new Response(null, { status: 204 });
    }
    return notFound();
  }

  #quarantineRoute(actor: EngineActor, method: string, id: string | undefined, action: string | undefined, search: URLSearchParams): Response {
    const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1);
    if (!id) {
      if (method !== "GET") return notFound();
      const domain = search.get("domain")?.toLowerCase();
      if (domain && !actor.manages(domain)) return forbidden();
      const limit = Math.min(500, Math.max(1, Number(search.get("limit") ?? 50) || 50));
      const after = search.get("after");
      const visible = this.#quarantine
        .filter((entry) => actor.manages(domainOf(entry.rcpt)) && (!domain || domainOf(entry.rcpt) === domain))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id.localeCompare(a.id)));
      const start = after ? visible.findIndex((entry) => `${entry.createdAt}.${entry.id}` === after) + 1 : 0;
      const page = visible.slice(start, start + limit);
      const next =
        page.length === limit && start + limit < visible.length ? `${page[page.length - 1]!.createdAt}.${page[page.length - 1]!.id}` : null;
      return json({ items: page.map(({ raw: _raw, ...entry }) => entry), next });
    }
    const entry = this.#quarantine.find((candidate) => candidate.id === id);
    if (!entry || !actor.manages(domainOf(entry.rcpt))) return notFound();
    if (action === "raw" && method === "GET") {
      return new Response(entry.raw, {
        headers: { "Content-Type": "message/rfc822", "Content-Disposition": 'attachment; filename="quarantined.eml"' },
      });
    }
    if (action === "release" && method === "POST") {
      this.#quarantine = this.#quarantine.filter((candidate) => candidate !== entry);
      const shown: Json = { ...entry, state: "releasing" };
      delete shown.raw;
      return json(shown);
    }
    if (!action && method === "DELETE") {
      this.#quarantine = this.#quarantine.filter((candidate) => candidate !== entry);
      return new Response(null, { status: 204 });
    }
    return notFound();
  }

  #stats() {
    const minutes = Math.floor((this.#host.now() - this.#started) / 60_000);
    const analyzers = ["heuristics", "urls", "url-lists", "url-feeds", "bayes", "ml", "campaign", "reputation"].map((analyzer, index) => ({
      analyzer,
      runs: 1927 + minutes,
      errors: analyzer === "url-lists" ? 3 : 0,
      timeouts: analyzer === "url-lists" ? 1 : 0,
      skipped: 0,
      p50Ms: 0.4 + index * 0.3,
      p95Ms: 1.5 + index,
      p99Ms: 3 + index * 2,
    }));
    return {
      node: "mail.rustpost.test",
      messages: { ...this.#analyzed, inbox: this.#analyzed.inbox + minutes },
      analyzers,
      analysisP50Ms: 3.1,
      analysisP95Ms: 8,
      analysisP99Ms: 12.5,
      feedback: { fp: 1, fn: 3 },
      training: { bayes: 40, ml: 12 },
      disagreements: this.#document.mode === "shadow" ? 2 : 0,
      rspamdBreaker: 0,
      caches: { urls: 412 },
      modelVersion: this.#models.find((model) => model.active)?.version ?? 0,
    };
  }

  #metrics(): string {
    const stats = this.#stats();
    const lines = ["# TYPE rustpost_spam_messages_total counter"];
    for (const [disposition, count] of Object.entries(stats.messages))
      lines.push(`rustpost_spam_messages_total{disposition="${disposition}"} ${count}`);
    lines.push("# TYPE rustpost_spam_rspamd_breaker_state gauge", `rustpost_spam_rspamd_breaker_state ${stats.rspamdBreaker}`);
    lines.push("# TYPE rustpost_spam_model_version gauge", `rustpost_spam_model_version ${stats.modelVersion}`);
    return `${lines.join("\n")}\n`;
  }

  #disagreements(search: URLSearchParams): Response {
    const now = this.#host.now();
    const traces = this.#host.traceIds();
    const items = [
      {
        id: "0193d0002",
        traceId: traces[1] ?? null,
        at: iso(now - 1_800_000),
        sender: "news@shop.example",
        subject: "Last day: 70% off",
        native: "inbox",
        rspamd: "junk",
        nativeScore: 3.2,
        rspamdScore: 7.9,
        primary: "native",
        detail: {},
      },
      {
        id: "0193d0001",
        traceId: traces[2] ?? null,
        at: iso(now - 7_200_000),
        sender: "it@partner.example",
        subject: "Password expiry notice",
        native: "junk",
        rspamd: "inbox",
        nativeScore: 6.1,
        rspamdScore: 2,
        primary: "native",
        detail: {},
      },
    ];
    const after = search.get("after");
    const start = after ? items.findIndex((item) => `${item.at}.${item.id}` === after) + 1 : 0;
    const limit = Math.min(500, Math.max(1, Number(search.get("limit") ?? 50) || 50));
    const page = items.slice(start, start + limit);
    return json({ items: page, next: start + limit < items.length ? `${page[page.length - 1]!.at}.${page[page.length - 1]!.id}` : null });
  }

  #rspamdTest(body: Json): Response {
    const saved = this.#document.rspamd;
    let rspamd = saved;
    if (isObject(body.rspamd)) {
      const allowed = SHAPE.rspamd!;
      const unknown = Object.keys(body.rspamd).find((field) => !allowed.includes(field));
      if (unknown) return invalid([{ field: `rspamd.${unknown}`, code: "field.unknown" }]);
      const defaults = defaultDocument().rspamd;
      rspamd = {
        ...defaults,
        ...(body.rspamd as Partial<typeof defaults>),
        breaker: { ...defaults.breaker, ...((body.rspamd as Json).breaker as object) },
      };
      const errors = validateRspamd(rspamd, "rspamd").filter((error) => error.field !== "mode");
      if (!rspamd.url) errors.push({ field: "rspamd.url", code: "value.required" });
      if (rspamd.password === REDACTED) {
        if (saved.password && (saved.url !== rspamd.url || saved.controllerUrl !== rspamd.controllerUrl))
          errors.push({ field: "rspamd.password", code: "value.required" });
        rspamd = { ...rspamd, password: saved.password };
      }
      if (errors.length > 0) return invalid(errors.filter((error, index) => errors.findIndex((other) => other.field === error.field) === index));
    }
    const host = (url: string) => {
      try {
        return new URL(url);
      } catch {
        return null;
      }
    };
    const worker = host(rspamd.url);
    const local = (url: URL | null) => Boolean(url && (url.hostname === "127.0.0.1" || url.hostname === "localhost"));
    const where = (url: URL | null) => `${url?.hostname ?? "?"}:${url?.port || (url?.protocol === "https:" ? "443" : "80")}`;
    if (!local(worker)) return json({ ok: false, latencyMs: rspamd.timeoutMs, error: `Rspamd at ${where(worker)} did not answer in time` });
    const answer: Json = { ok: true, latencyMs: 3, version: "3.13.2" };
    if (rspamd.learn || rspamd.password) {
      const controller = host(rspamd.controllerUrl);
      answer.controller = !local(controller)
        ? { ok: false, error: `Rspamd at ${where(controller)} did not answer in time` }
        : rspamd.password === "wrong"
          ? { ok: false, error: `Rspamd at ${where(controller)} answered HTTP 401: Unauthorized` }
          : { ok: true };
    }
    return json(answer);
  }

  #reputationRoute(method: string, input: Json): Response {
    const kind = input.kind;
    const raw = typeof input.key === "string" ? input.key.trim().toLowerCase() : "";
    const errors: FieldError[] = [];
    if (kind !== "address" && kind !== "domain" && kind !== "ip") errors.push({ field: "kind", code: "value.invalid" });
    if (!raw) errors.push({ field: "key", code: "value.required" });
    else if (kind === "address" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw)) errors.push({ field: "key", code: "value.invalid" });
    else if (kind === "domain" && !isDomain(raw)) errors.push({ field: "key", code: "value.invalid" });
    else if (kind === "ip" && !/^[\d.:a-f]+(\/\d+)?$/.test(raw)) errors.push({ field: "key", code: "value.invalid" });
    if (errors.length > 0) return invalid(errors);
    // A client is judged by its /24.
    const key = kind === "ip" && /^\d+\.\d+\.\d+\.\d+/.test(raw) ? `${raw.split(".").slice(0, 3).join(".")}.0/24` : raw;
    const id = `${String(kind)}:${key}`;
    if (method === "DELETE") {
      const removed = this.#reputation.get(id)?.length ?? 0;
      this.#reputation.delete(id);
      return json({ removed });
    }
    const now = iso(this.#host.now());
    const items = (this.#reputation.get(id) ?? []).map((item) => ({
      ...item,
      recentMessages: item.messages / 10,
      spamRatio: item.spamReports / Math.max(item.messages, item.spamReports + item.hamReports, 1),
      firstSeen: now,
      updatedAt: now,
    }));
    return json({ kind, key, items });
  }

  #bayesStats() {
    const b = this.#bayes;
    const at = iso(this.#host.now() - 3_600_000);
    const domain = this.#host.domains()[0] ?? "example.org";
    return {
      kinds: [
        { kind: "global", scopes: 1, spam: b.global.spam, ham: b.global.ham, lastTrained: b.global.spam + b.global.ham > 0 ? at : null },
        { kind: "domain", scopes: 1, spam: b.domain.spam, ham: b.domain.ham, lastTrained: b.domain.spam + b.domain.ham > 0 ? at : null },
        { kind: "user", scopes: 3, spam: b.user.spam, ham: b.user.ham, lastTrained: b.user.spam + b.user.ham > 0 ? at : null },
      ],
      top: [
        { kind: "global", id: "global", spam: b.global.spam, ham: b.global.ham, tokens: b.global.tokens, lastTrained: at },
        { kind: "user", id: "0193u0001", address: `ana@${domain}`, spam: b.user.spam, ham: b.user.ham, tokens: b.user.tokens, lastTrained: at },
      ].filter((scope) => scope.spam + scope.ham > 0),
      tokens: b.global.tokens + b.domain.tokens + b.user.tokens,
      pendingFeedback: 3,
      // Every learner took every event: nothing to show.
      learners: [],
      learnersUnavailable: false,
    };
  }

  #bayesReset(body: Json): Response {
    if (body.confirm !== "RESET") return invalid([{ field: "confirm", code: "confirm.required" }]);
    const scope = typeof body.scope === "string" ? body.scope : "";
    const empty = { spam: 0, ham: 0, tokens: 0 };
    if (scope === "all") this.#bayes = { global: { ...empty }, domain: { ...empty }, user: { ...empty } };
    else if (scope === "global") this.#bayes.global = { ...empty };
    else if (scope.startsWith("domain:") && isDomain(scope.slice(7))) this.#bayes.domain = { ...empty };
    else if (scope.startsWith("user:") && scope.includes("@")) {
      if (!this.#host.hasAddress(scope.slice(5))) return invalid([{ field: "scope", code: "user.unknown" }]);
      this.#bayes.user = { ...empty };
    } else return invalid([{ field: "scope", code: "scope.invalid" }]);
    return new Response(null, { status: 204 });
  }

  async #trainFile(search: URLSearchParams, rawBody: unknown): Promise<Response> {
    const label = search.get("label");
    if (!label) return invalid([{ field: "label", code: "value.required" }]);
    if (label !== "spam" && label !== "ham") return invalid([{ field: "label", code: "value.invalid" }]);
    const format = search.get("format") ?? "eml";
    if (format !== "eml" && format !== "mbox") return invalid([{ field: "format", code: "value.invalid" }]);
    const bytes =
      rawBody instanceof Blob ? rawBody.size : typeof rawBody === "string" ? rawBody.length : rawBody instanceof ArrayBuffer ? rawBody.byteLength : 0;
    if (bytes === 0) return invalid([{ field: "file", code: "file.empty" }]);
    if (bytes > 100 * 1024 * 1024) return problem(413, "request.invalid", "Too large");
    const job = this.#newJob("train-file", { format, label, bytes, node: "mail.rustpost.test" }, "queued");
    return json(job, 202);
  }

  #trainMailbox(body: Json): Response {
    const errors: FieldError[] = [];
    const account = typeof body.account === "string" ? body.account.trim().toLowerCase() : "";
    const mailbox = typeof body.mailbox === "string" ? body.mailbox.trim() : "";
    if (!account) errors.push({ field: "account", code: "value.required" });
    else if (!this.#host.hasAddress(account)) errors.push({ field: "account", code: "account.unknown" });
    if (!mailbox) errors.push({ field: "mailbox", code: "value.required" });
    else if (!["inbox", "junk", "archive", "sent", "drafts", "trash"].includes(mailbox.toLowerCase()))
      errors.push({ field: "mailbox", code: "mailbox.unknown" });
    if (body.label !== "spam" && body.label !== "ham")
      errors.push({ field: "label", code: body.label === undefined ? "value.required" : "value.invalid" });
    if (errors.length > 0) return invalid(errors);
    const job = this.#newJob("train-mailbox", { account, accountId: "0193u0001", mailbox, mailboxId: 7, label: body.label }, "queued");
    return json(job, 202);
  }

  #newJob(kind: string, params: Json, state: Job["state"]): Job {
    const at = iso(this.#host.now());
    const job: Job = {
      id: `0193j${String(++this.#seq).padStart(4, "0")}`,
      kind,
      state,
      params,
      progress: { processed: 0, trained: 0, unchanged: 0, corrected: 0, skipped: 0 },
      error: null,
      createdBy: "admin@rustpost.test",
      createdAt: at,
      updatedAt: at,
    };
    this.#jobs.push(job);
    return job;
  }

  /** One step of every running job. */
  #advance() {
    const at = iso(this.#host.now());
    for (const job of this.#jobs) {
      if (job.state === "queued") {
        job.state = "running";
        job.updatedAt = at;
        continue;
      }
      if (job.state !== "running") continue;
      if (job.kind === "train-model") {
        const minimum = this.#document.ml.minSamples;
        if (this.#corpus.spam < minimum || this.#corpus.ham < minimum) {
          job.state = "failed";
          job.error = "not enough samples";
        } else {
          const version = Math.max(0, ...this.#models.map((model) => model.version)) + 1;
          const created = this.#model(
            version,
            this.#host.now(),
            false,
            { accuracy: 0.97, falsePositiveRate: 0.009, falseNegativeRate: 0.06, logLoss: 0.09 },
            this.#document.ml.dimensionBits,
          );
          this.#models.push(created);
          job.state = "done";
        }
        job.updatedAt = at;
        continue;
      }
      const progress = job.progress ?? {};
      const processed = (progress.processed ?? 0) + 25;
      job.progress = { ...progress, processed, trained: processed - 2, unchanged: 2, corrected: 0, skipped: 0 };
      if (processed >= 100) {
        job.state = "done";
        job.progress.total = processed;
        const spam = job.params?.label === "spam";
        this.#bayes.global = {
          ...this.#bayes.global,
          spam: this.#bayes.global.spam + (spam ? processed : 0),
          ham: this.#bayes.global.ham + (spam ? 0 : processed),
        };
      }
      job.updatedAt = at;
    }
  }

  #analyze(body: Json): Response {
    const raw = typeof body.raw === "string" ? body.raw : "";
    if (!raw.trim()) return invalid([{ field: "raw", code: "raw.empty" }]);
    if (raw.length > 10 * 1024 * 1024) return invalid([{ field: "raw", code: "raw.too_large" }]);
    const envelope = isObject(body.envelope) ? body.envelope : {};
    const ip = typeof envelope.clientIp === "string" ? envelope.clientIp.trim() : "127.0.0.1";
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) && !/^[0-9a-f:]+$/i.test(ip)) return invalid([{ field: "envelope.clientIp", code: "ip.invalid" }]);
    const rcpt = Array.isArray(envelope.rcpt) ? envelope.rcpt.map((item) => String(item).toLowerCase()) : [];
    for (const [index, address] of rcpt.entries()) {
      if (!this.#host.hasAddress(address)) return invalid([{ field: `envelope.rcpt[${index}]`, code: "rcpt.unknown" }]);
    }
    const text = raw.toLowerCase();
    const hits: [string, number, string, string[]][] = [];
    const hit = (rule: string, strength: number, explanation: string, evidence: string[] = []) => hits.push([rule, strength, explanation, evidence]);
    if (text.includes("gtube")) hit("BAYES_SPAM", 1, "the GTUBE test string");
    if (/password|contraseña/.test(text)) hit("CREDENTIAL_REQUEST", 1, "the text asks for a password");
    if (/urgent|immediately|urgente/.test(text)) hit("URGENCY", 1, "the text presses for a quick action");
    if (text.includes("<html") || text.includes("text/html"))
      if (!text.includes("text/plain")) hit("HTML_ONLY", 1, "the message has HTML but no plain text alternative");
    const lookalike = /https?:\/\/([a-z0-9.-]*paypa1[a-z0-9.-]*)/.exec(text);
    if (lookalike) hit("URL_LOOKALIKE", 1, "a link goes to a domain that imitates paypal.com", [`https://${lookalike[1]}/…`]);
    // The link's text shows the real address; a pattern, not a substring test of a host.
    if (/href="https?:\/\/[^"]*paypa1/.test(text) && />https:\/\/www\.paypal\.com\/?</.test(text))
      hit("URL_HREF_MISMATCH", 1, "a link shows one address and goes to another", ["https://www.paypal.com/ → https://paypa1-secure.example/…"]);
    if (text.includes("bit.ly/")) hit("URL_SHORTENER", 1, "a link uses a shortener", ["https://bit.ly/…"]);
    if (/winner|lottery|loter[ií]a/.test(text)) hit("BAYES_SPAM", 0.9, "the Bayesian classifier rates it spam (97%)");
    if (/filename="?[^"\r\n]+\.exe/.test(text)) hit("ATTACH_EXECUTABLE", 1, "an attachment is a program", ["invoice.exe"]);
    if (hits.length === 0) hit("BAYES_HAM", 0.8, "the Bayesian classifier rates it good mail (8%)");

    const settings = this.#document;
    const signals: EngineSignal[] = [];
    for (const [ruleId, strength, explanation, evidence] of hits) {
      const def = CATALOG.find(([id]) => id === ruleId);
      if (!def) continue;
      const [, analyzer, category, , group] = def;
      const rule = this.#rule(ruleId);
      const analyzerSettings = { enabled: true, multiplier: 1, observe: false, ...(settings.analyzers[analyzer] ?? {}) };
      if (!rule.enabled || !analyzerSettings.enabled) continue;
      const score = Math.round(rule.weight * strength * analyzerSettings.multiplier * 1000) / 1000;
      const suppressed =
        settings.observe || analyzerSettings.observe
          ? "observe"
          : group && signals.some((s) => CATALOG.find(([id]) => id === s.rule)?.[4] === group)
            ? "group"
            : undefined;
      signals.push({
        rule: ruleId,
        analyzer,
        category,
        score,
        explanation,
        ...(evidence.length ? { evidence } : {}),
        durationMs: 0.2,
        ...(suppressed ? { suppressed } : {}),
      });
    }
    signals.sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
    const categories: Record<string, number> = {};
    for (const signal of signals) if (!signal.suppressed) categories[signal.category] = (categories[signal.category] ?? 0) + signal.score;
    const capped: Record<string, number> = {};
    for (const [category, sum] of Object.entries(categories)) {
      const cap = settings.categories[category] ?? { maxPositive: CATEGORY_CAPS[category]![0], maxNegative: CATEGORY_CAPS[category]![1] };
      const bounded = Math.min(cap.maxPositive, Math.max(cap.maxNegative, sum));
      if (bounded !== sum) capped[category] = Math.round((sum - bounded) * 1000) / 1000;
      categories[category] = Math.round(bounded * 1000) / 1000;
    }
    const contentScore = Math.round(Object.values(categories).reduce((sum, value) => sum + value, 0) * 1000) / 1000;
    const authScore = body.verifySender ? 1 : 0;
    const thresholds = this.#host.thresholds();
    const decide = (address: string, content: number) => {
      const domainPolicy = this.#policies.get(address.slice(address.lastIndexOf("@") + 1)) ?? {};
      const policy = {
        junkThreshold: domainPolicy.junkThreshold ?? thresholds.junk,
        rejectThreshold: domainPolicy.rejectThreshold ?? thresholds.reject,
        quarantineThreshold: domainPolicy.quarantineThreshold === undefined ? settings.quarantineThreshold : domainPolicy.quarantineThreshold,
        contentReject: domainPolicy.contentReject ?? settings.contentReject,
      };
      const total = Math.round((authScore + content) * 1000) / 1000;
      let disposition = "inbox";
      let reason = "none";
      if (total >= policy.rejectThreshold) {
        disposition = policy.contentReject ? "reject" : policy.quarantineThreshold !== null ? "quarantine" : "junk";
        reason = policy.contentReject ? "score" : "content-reject-disabled";
      } else if (policy.quarantineThreshold !== null && total >= policy.quarantineThreshold) {
        disposition = "quarantine";
        reason = "score";
      } else if (total >= policy.junkThreshold) {
        disposition = "junk";
        reason = "score";
      }
      return { disposition, decision: { disposition, reason, authScore, contentScore: content, total, policy } };
    };
    const compare = body.compare === true || settings.mode === "shadow";
    const rspamdScore = Math.round(contentScore * 1.4 * 1000) / 1000;
    const recipients = (rcpt.length > 0 ? rcpt : [""]).map((address) => {
      const { disposition, decision } = decide(address, contentScore);
      const shadow = compare ? decide(address, rspamdScore) : null;
      return {
        rcpt: address,
        disposition,
        decision,
        contentScore,
        positive: Object.values(categories)
          .filter((v) => v > 0)
          .reduce((a, b) => a + b, 0),
        negative: Object.values(categories)
          .filter((v) => v < 0)
          .reduce((a, b) => a + b, 0),
        categories,
        ...(Object.keys(capped).length > 0 ? { capped } : {}),
        ...(shadow
          ? {
              shadow: {
                side: "rspamd",
                disposition: shadow.disposition,
                total: shadow.decision.total,
                contentScore: rspamdScore,
                signals: [
                  {
                    rule: "RSPAMD_SCORE",
                    analyzer: "rspamd",
                    category: "rspamd",
                    score: rspamdScore,
                    explanation: "Rspamd's score for the message",
                    durationMs: 3,
                  },
                ],
              },
            }
          : {}),
      };
    });
    const analyzers = ["heuristics", "urls", "url-lists", "url-feeds", "bayes", "ml", "campaign", "reputation"].map((analyzer) => ({
      analyzer,
      status: analyzer === "ml" ? { status: "skipped", detail: "no model" } : { status: "ok" },
      durationMs: analyzer === "url-lists" ? 12.4 : 0.6,
      facts: analyzer === "bayes" ? { probability: hits.some(([id]) => id === "BAYES_SPAM") ? 0.97 : 0.08, scope: "global" } : null,
    }));
    if (compare)
      analyzers.push({
        analyzer: "rspamd",
        status: { status: "ok" },
        durationMs: 3.1,
        facts: { score: rspamdScore, requiredScore: 15, action: "no action" } as never,
      });
    const subject = /^subject:\s*(.*)$/im.exec(raw)?.[1]?.trim() ?? "";
    return json({
      auth: {
        verified: body.verifySender === true,
        action: "accept",
        reason: null,
        score: authScore,
        tests: authScore ? ["NO_DKIM"] : [],
        spf: body.verifySender ? "none" : "temperror",
        dmarc: body.verifySender ? "none" : "temperror",
        dkimPass: false,
      },
      engine: {
        mode: compare && settings.mode === "native" ? "shadow" : settings.mode,
        observe: settings.observe,
        plan: { primary: "native", shadow: compare ? "rspamd" : null, tempfail: false, rspamd_failed: false },
        elapsedMs: 14.2,
        truncated: raw.length > settings.limits.maxMessageBytes,
        rspamdScore: compare ? rspamdScore : null,
        analyzers,
        signals,
        recipients,
        disagreements: recipients
          .map((recipient, index) => (recipient.shadow && recipient.shadow.disposition !== recipient.disposition ? index : -1))
          .filter((index) => index >= 0),
      },
      message: {
        size: raw.length,
        truncated: false,
        subject,
        parts: (raw.match(/content-type:/gi) ?? []).length || 1,
        links: [...new Set([...raw.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((match) => `https://${match[1]!.toLowerCase()}/…`))].slice(0, 50),
        attachments: [...raw.matchAll(/filename="?([^"\r\n]+)"?/gi)].map((match) => ({
          name: match[1]!,
          type: "application/octet-stream",
          size: 1024,
          sniffed: /\.exe$/i.test(match[1]!) ? "executable" : "unknown",
        })),
        authenticatedDomain: null,
      },
    });
  }
}
