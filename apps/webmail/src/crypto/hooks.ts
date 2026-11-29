/** Access to the crypto store from components. */
import { useEffect } from "react";
import { jmap } from "../api.ts";
import { useSession } from "../auth/session.tsx";
import { getCryptoStore, type CryptoStore } from "./store.ts";

export function useCryptoStore(): CryptoStore {
  const { me } = useSession();
  return getCryptoStore(jmap, me.accountId);
}

/** Loads keys and settings, and re-reads them every 5 minutes while mounted (section 5.1). */
export function useCryptoLoad(store: CryptoStore, enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    void store.load().catch(() => {});
    const timer = setInterval(() => void store.load().catch(() => {}), 5 * 60_000);
    return () => clearInterval(timer);
  }, [store, enabled]);
}

const OPEN_PAGE = "rustpost:encryption-page";

/** Opens the Encryption settings page (from compose, reading or the settings sheet). */
export function requestEncryptionPage(section?: "openpgp" | "smime" | "peers"): void {
  window.dispatchEvent(new CustomEvent(OPEN_PAGE, { detail: { section } }));
}

export function onEncryptionPageRequest(listener: (section?: string) => void): () => void {
  const handler = (event: Event) => listener((event as CustomEvent<{ section?: string }>).detail?.section);
  window.addEventListener(OPEN_PAGE, handler);
  return () => window.removeEventListener(OPEN_PAGE, handler);
}
