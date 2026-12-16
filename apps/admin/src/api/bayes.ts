import { request, upload } from "./http.ts";

/**
 * The Bayesian classifier and training jobs (server docs/admin-api.md,
 * "Content filter: Bayes and training"). That lane is not merged yet: this
 * module follows its worktree's docs and `spam_bayes.rs`, and is the only
 * place to adjust if they change.
 */

export interface BayesKind {
  kind: "global" | "domain" | "user" | (string & {});
  scopes: number;
  spam: number;
  ham: number;
  lastTrained: string | null;
}

export interface BayesScope {
  kind: string;
  id: string;
  address?: string;
  spam: number;
  ham: number;
  tokens: number;
  lastTrained: string | null;
}

/** How user feedback reaches one learner besides Bayes (`LearnerStatus`). */
export interface LearnerStatus {
  learner: "rspamd" | "ml-corpus" | "reputation" | "campaign" | (string & {});
  /** Feedback events still to be told again. */
  retrying: number;
  /** Of those, the ones whose message could not be read lately. */
  stalled: number;
  /** Since the installation: events it took after failing them. */
  retold: number;
  /** Since the installation: events it was given up for. */
  givenUp: number;
}

export interface BayesStats {
  kinds: BayesKind[];
  top: BayesScope[];
  tokens: number;
  pendingFeedback: number;
  /**
   * Learners told of user feedback that had to be told again (cluster-wide).
   * Only learners with something to show are listed: empty means nothing is
   * waiting to be told again and nothing was given up. Null when the server
   * could not read these counts (`learnersUnavailable`). Older servers leave
   * both fields out, which reads as empty.
   */
  learners?: LearnerStatus[] | null;
  /** The counts above could not be read: some feedback may not have reached the learners. */
  learnersUnavailable?: boolean;
}

export type TrainLabel = "spam" | "ham";
export type TrainFormat = "eml" | "mbox";
export type JobState = "queued" | "running" | "done" | "failed" | "cancelled";

export interface Job {
  id: string;
  /** train-file, train-mailbox, train-model… */
  kind: string;
  state: JobState | (string & {});
  params: Record<string, unknown> | null;
  progress: {
    processed?: number;
    trained?: number;
    unchanged?: number;
    corrected?: number;
    skipped?: number;
    total?: number;
    lastUid?: number;
  } | null;
  error: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt?: string;
}

export const ACTIVE_JOB_STATES: readonly string[] = ["queued", "running"];

export function jobActive(job: Pick<Job, "state">): boolean {
  return ACTIVE_JOB_STATES.includes(job.state);
}

const BASE = "/api/admin/antispam/engine";
const enc = encodeURIComponent;

export const bayesApi = {
  stats: (signal?: AbortSignal) => request<BayesStats>("GET", `${BASE}/bayes`, undefined, signal),
  /** `scope`: all, global, domain:<name> or user:<address>. */
  reset: (scope: string, confirm: string, signal?: AbortSignal) => request<void>("POST", `${BASE}/bayes/reset`, { scope, confirm }, signal),
  trainFile: (file: Blob, label: TrainLabel, format: TrainFormat, signal?: AbortSignal) =>
    upload<Job>(`${BASE}/train?label=${enc(label)}&format=${enc(format)}`, file, "application/octet-stream", signal),
  trainMailbox: (account: string, mailbox: string, label: TrainLabel, signal?: AbortSignal) =>
    request<Job>("POST", `${BASE}/train/mailbox`, { account, mailbox, label }, signal),
  jobs: (signal?: AbortSignal) => request<{ items: Job[] }>("GET", `${BASE}/jobs`, undefined, signal).then((answer) => answer.items),
  job: (id: string, signal?: AbortSignal) => request<Job>("GET", `${BASE}/jobs/${enc(id)}`, undefined, signal),
  cancelJob: (id: string, signal?: AbortSignal) => request<Job>("POST", `${BASE}/jobs/${enc(id)}/cancel`, {}, signal),
};
