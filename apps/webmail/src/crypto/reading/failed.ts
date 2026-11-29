import type { ReadReport } from "./pipeline.ts";

/** A read that failed before any layer was opened (the download). */
export function failedReport(failure: string): ReadReport {
  return { outcome: "failed", type: null, encrypted: false, signature: null, tampered: false, partial: false, unprotectedText: [], innerHeaders: [], hpOuter: [], lockedKeys: [], foreignKeyIds: [], failure, email: null, parts: [] };
}
