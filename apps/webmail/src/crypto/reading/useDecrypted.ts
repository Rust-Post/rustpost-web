import { useSyncExternalStore } from "react";
import { decryptedSubject, readCacheVersion, subscribeReadCache } from "./cache.ts";

/** The real subject of a message decrypted in this tab, or null (section 7.3). */
export function useDecryptedSubject(emailId: string): string | null {
  useSyncExternalStore(subscribeReadCache, readCacheVersion, readCacheVersion);
  return decryptedSubject(emailId);
}

/** Re-renders when the decrypted cache changes (the message list). */
export function useReadCacheVersion(): number {
  return useSyncExternalStore(subscribeReadCache, readCacheVersion, readCacheVersion);
}
