import { request } from "./http.ts";

/**
 * The statistical model's versions (server docs/admin-api.md, "Content
 * filter: statistical model"). That lane is not merged yet: this module
 * follows its worktree's docs and `spam_models.rs`.
 */

export interface ModelMetrics {
  samples?: number;
  spam?: number;
  ham?: number;
  truePositives?: number;
  falsePositives?: number;
  trueNegatives?: number;
  falseNegatives?: number;
  accuracy?: number;
  precision?: number;
  recall?: number;
  f1?: number;
  falsePositiveRate?: number;
  falseNegativeRate?: number;
  logLoss?: number;
  rocAuc?: number;
}

export interface ModelVersion {
  id: string;
  version: number;
  createdAt: string;
  createdBy: string;
  dimensionBits: number;
  extractorVersion: number;
  samples: number;
  active: boolean;
  activatedAt: string | null;
  metrics: {
    validation?: ModelMetrics | null;
    activeValidation?: ModelMetrics | null;
    comparedWith?: number | null;
    trainingSamples?: number;
    validationSamples?: number;
    epochs?: number;
    bestEpoch?: number;
    truncated?: boolean;
    judgement?: { activate: boolean; reason: string } | null;
  } | null;
}

export interface ModelList {
  items: ModelVersion[];
  corpus: { spam: number; ham: number; newest: string | null };
  minSamples: number;
  dimensionBits: number;
  installedVersion: number | null;
}

export interface ModelJob {
  id: string;
  kind: string;
  state: string;
  createdBy: string;
  createdAt: string;
}

const BASE = "/api/admin/antispam/engine/models";

export const modelsApi = {
  list: (signal?: AbortSignal) => request<ModelList>("GET", BASE, undefined, signal),
  train: (signal?: AbortSignal) => request<ModelJob>("POST", `${BASE}/train`, {}, signal),
  activate: (id: string, signal?: AbortSignal) => request<ModelVersion>("POST", `${BASE}/${encodeURIComponent(id)}/activate`, {}, signal),
};
