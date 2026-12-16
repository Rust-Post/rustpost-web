import { request } from "./http.ts";

/**
 * The content filter's local models (server docs/admin-api.md, "Local
 * models (content filter)"; docs/classify.md): their status on this node
 * and a test run. Their settings are the `classify` section and
 * `analyzers.llm` of the engine settings.
 */

export interface ClassifyModel {
  /** phishing or zeroShot */
  model: string;
  wanted: boolean;
  loaded: boolean;
  loading: boolean;
  name: string | null;
  file: string | null;
  bytes: number | null;
  labels: string[];
  error: string | null;
}

export interface ClassifyStatus {
  /** Built with model support (the onnx feature). */
  available: boolean;
  enabled: boolean;
  analyzerEnabled: boolean;
  models: ClassifyModel[];
  /** The configured keywords, as configured. */
  labels: string[];
  queue: { pending: number; done: number; skipped: number; failed: number; oldestPending: string | null };
  errors: { at: string; error: string }[];
}

export interface ClassifyTest {
  categories: { keyword: string; probability: number; chosen: boolean }[];
  /** What the worker would set, lower case, most probable first. */
  keywords: string[];
  phishing: { fraud: number; spam: number; legitimate: number } | null;
  errors: string[];
  durationMs: number;
}

const BASE = "/api/admin/antispam/engine/classify";

export const classifyApi = {
  status: (signal?: AbortSignal) => request<ClassifyStatus>("GET", BASE, undefined, signal),
  test: (raw: string, signal?: AbortSignal) => request<ClassifyTest>("POST", `${BASE}/test`, { raw }, signal),
};
