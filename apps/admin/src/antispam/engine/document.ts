import type { AnalyzerSettings, CategoryCap, EngineDocument, RuleOverride } from "../../api/engine.ts";

/**
 * Reading and changing the content filter's settings document by path
 * (`rspamd.url`, `rules.URL_IP`, `analyzers.bayes`). Changes copy only the
 * objects on the path, so every other field, known or not, is sent back as
 * the server gave it.
 */

/** Analyzers in the order the console lists them (`rp_spam::catalog::ANALYZERS`). */
export const ANALYZERS = ["heuristics", "urls", "url-lists", "url-feeds", "bayes", "ml", "campaign", "reputation", "rspamd", "llm"] as const;

/** Each category's default caps (docs/spam-engine.md 3). */
export const CATEGORY_DEFAULTS: Record<string, CategoryCap> = {
  structure: { maxPositive: 4, maxNegative: 0 },
  content: { maxPositive: 4, maxNegative: 0 },
  url: { maxPositive: 5, maxNegative: 0 },
  phishing: { maxPositive: 8, maxNegative: 0 },
  attachment: { maxPositive: 6, maxNegative: 0 },
  bayes: { maxPositive: 5, maxNegative: -3 },
  ml: { maxPositive: 4, maxNegative: -2 },
  campaign: { maxPositive: 4, maxNegative: -1 },
  reputation: { maxPositive: 4, maxNegative: -4 },
  rspamd: { maxPositive: 15, maxNegative: -10 },
};

export const CATEGORIES = Object.keys(CATEGORY_DEFAULTS);

type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function getPath(document: unknown, path: string): unknown {
  let current: unknown = document;
  for (const part of path.split(".")) {
    if (!isObject(current)) return undefined;
    current = current[part];
  }
  return current;
}

/** A copy of `document` with `value` at `path`; `undefined` removes the key. */
export function setPath<T>(document: T, path: string, value: unknown): T {
  const [head, ...rest] = path.split(".");
  const source: Json = isObject(document) ? document : {};
  const copy: Json = { ...source };
  if (rest.length === 0) {
    if (value === undefined) delete copy[head!];
    else copy[head!] = value;
  } else {
    copy[head!] = setPath(source[head!], rest.join("."), value);
  }
  return copy as T;
}

/** Structural equality of JSON values; key order does not matter. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => sameJson(item, b[index]));
  }
  if (isObject(a) && isObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter((key) => a[key] !== undefined || b[key] !== undefined));
    for (const key of keys) if (!sameJson(a[key], b[key])) return false;
    return true;
  }
  return false;
}

/** An analyzer's effective settings: unsaved ones are on, except `llm` (docs/classify.md). */
const GENERAL_ANALYZER: AnalyzerSettings = { enabled: true, multiplier: 1, observe: false };

export function analyzerOf(document: EngineDocument, name: string): AnalyzerSettings {
  const saved = (document.analyzers ?? {})[name];
  // A saved analyzer's missing fields take the general defaults (serde); an
  // unsaved one is on, except `llm`, which is off and observing.
  if (saved) return { ...GENERAL_ANALYZER, ...saved };
  return name === "llm" ? { enabled: false, multiplier: 1, observe: true } : { enabled: true, multiplier: 1, observe: false };
}

export function capOf(document: EngineDocument, category: string): CategoryCap {
  return (document.categories ?? {})[category] ?? CATEGORY_DEFAULTS[category] ?? { maxPositive: 0, maxNegative: 0 };
}

/**
 * The document as the server applies it: every analyzer and category cap
 * present, a missing one as its defaults. The panels write these objects
 * whole, with the defaults filled in, so edits and merges compare them so.
 */
export function effectiveDocument<T>(document: T): T {
  if (!isObject(document)) return document;
  const settings = document as unknown as EngineDocument;
  const analyzers: Record<string, AnalyzerSettings> = {};
  for (const name of new Set([...ANALYZERS, ...Object.keys(settings.analyzers ?? {})])) analyzers[name] = analyzerOf(settings, name);
  const categories: Record<string, CategoryCap> = {};
  for (const name of new Set([...CATEGORIES, ...Object.keys(settings.categories ?? {})])) categories[name] = capOf(settings, name);
  return { ...document, analyzers, categories } as T;
}

/** What `path` holds in the document as the server applies it. */
export function effectiveAt(document: unknown, path: string): unknown {
  return getPath(effectiveDocument(document), path);
}

/** A rule's saved override, cleaned: no override at all when it says nothing. */
export function cleanOverride(override: RuleOverride): RuleOverride | undefined {
  const clean: RuleOverride = {};
  if (override.enabled === false) clean.enabled = false;
  if (override.weight !== undefined) clean.weight = override.weight;
  return Object.keys(clean).length > 0 ? clean : undefined;
}

/** Whether Rspamd is asked at all in this mode. */
export function usesRspamd(mode: string): boolean {
  return mode !== "native";
}

/** Reads a number typed with a point or a comma, negative allowed; null when it is not one. */
export function parseDecimal(text: string): number | null {
  const cleaned = text.trim().replace(",", ".");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

/** Reads a whole number; null when it is not one. */
export function parseWholeNumber(text: string): number | null {
  const cleaned = text.trim();
  if (!/^\d+$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isSafeInteger(value) ? value : null;
}

/** One domain per line (or separated by commas or spaces), lower case, without duplicates. */
export function parseList(text: string): string[] {
  const seen = new Set<string>();
  for (const item of text.split(/[\s,;]+/)) {
    const value = item.trim().toLowerCase().replace(/\.$/, "");
    if (value) seen.add(value);
  }
  return [...seen];
}

/** Symbol patterns keep their case (Rspamd's symbols are upper case). */
export function parsePatterns(text: string): string[] {
  const seen = new Set<string>();
  for (const item of text.split(/[\s,;]+/)) {
    const value = item.trim();
    if (value) seen.add(value);
  }
  return [...seen];
}
