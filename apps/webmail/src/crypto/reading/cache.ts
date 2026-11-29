/**
 * Decrypted messages of this tab (docs/crypto.md 7.3): the last 20, in
 * memory only, never IndexedDB or the server. Cleared on lock and sign-out.
 */
import type { ReadReport } from "./pipeline.ts";

const MAX = 20;
const entries = new Map<string, ReadReport>();
const listeners = new Set<() => void>();
let version = 0;

function changed() {
  version++;
  for (const listener of listeners) listener();
}

export function cachedRead(emailId: string): ReadReport | undefined {
  return entries.get(emailId);
}

export function storeRead(emailId: string, report: ReadReport): void {
  entries.delete(emailId);
  entries.set(emailId, report);
  while (entries.size > MAX) entries.delete(entries.keys().next().value!);
  changed();
}

export function clearReadCache(): void {
  if (entries.size === 0) return;
  entries.clear();
  changed();
}

/** The real subject of a decrypted message, for the message list. */
export function decryptedSubject(emailId: string): string | null {
  const report = entries.get(emailId);
  return report?.encrypted && report.email ? report.email.subject : null;
}

export function subscribeReadCache(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function readCacheVersion(): number {
  return version;
}

/** The subject the outside shows is a placeholder (RFC 9788 `[...]`, Thunderbird `...`). */
export function isObscuredSubject(subject: string | null | undefined): boolean {
  const value = (subject ?? "").trim();
  return value === "[...]" || value === "..." || value === "…";
}
