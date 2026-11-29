/**
 * The composer's view of encryption (docs/crypto.md 7.2): own keys, and each
 * recipient's key status. Lookups run with `remote: false` as chips are added,
 * then with `remote: true` 600 ms after the last change, batched.
 */
import type { KeyLookup, KeyType } from "@rustpost/jmap-client";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { DraftController } from "../../compose/draft.ts";
import { useCryptoLoad, useCryptoStore } from "../hooks.ts";
import { autocryptRecommendation, combinedRecommendation, selectKey, type RecipientKey } from "../lookup.ts";
import { useCryptoState } from "../store.ts";

export const REMOTE_DELAY_MS = 600;

export function useComposeSecurity(controller: DraftController) {
  const store = useCryptoStore();
  useCryptoLoad(store);
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const status = useCryptoState(store, (crypto) => crypto.status);
  const keys = useCryptoState(store, (crypto) => crypto.keys);
  const settings = useCryptoState(store, (crypto) => crypto.settings);
  const peers = useCryptoState(store, (crypto) => crypto.peers);
  const [lookups, setLookups] = useState<Map<string, KeyLookup>>(new Map());
  /** The address list whose remote lookups have answered. */
  const [remoteDone, setRemoteDone] = useState("");
  const available = status === "ready";
  const type: KeyType = state.cryptoType;
  const watching = available && (state.encrypt || (state.sign && type === "smime"));
  const addresses = useMemo(
    () => [...new Set([...state.to, ...state.cc, ...state.bcc].filter((address) => !("valid" in address) || (address as { valid: boolean }).valid !== false).map((address) => address.email.toLowerCase()))],
    [state.to, state.cc, state.bcc],
  );
  const addressKey = addresses.join(",");

  useEffect(() => {
    if (watching && store.getState().peersStatus === "idle") void store.loadPeers().catch(() => {});
  }, [watching, store]);

  useEffect(() => {
    if (!watching || addresses.length === 0) return;
    let cancelled = false;
    void store.lookup(addresses, false).then(
      (found) => {
        if (!cancelled) setLookups((current) => new Map([...current, ...found]));
      },
      () => {},
    );
    const timer = setTimeout(() => {
      void store.lookup(addresses, true).then(
        (found) => {
          if (cancelled) return;
          setLookups((current) => new Map([...current, ...found]));
          setRemoteDone(addressKey);
        },
        () => !cancelled && setRemoteDone(addressKey),
      );
    }, REMOTE_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // The address list is compared by value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watching, addressKey, store]);

  const pending = useMemo(() => new Set(remoteDone === addressKey ? [] : addresses), [remoteDone, addressKey, addresses]);
  const pins = useMemo(() => new Set(peers.filter((peer) => peer.source === "lookup").map((peer) => peer.id)), [peers]);
  const recipientKeys = useMemo(() => {
    const out = new Map<string, RecipientKey>();
    for (const address of addresses) {
      const key = selectKey(lookups.get(address), type, pins);
      // A result without remote sources yet may still improve: show it as checking.
      const checking = pending.has(address) && (key.status === "missing" || key.status === "checking");
      out.set(address, checking ? { ...key, address, status: "checking" } : { ...key, address });
    }
    return out;
  }, [addresses, lookups, type, pins, pending]);

  const recommendation = useMemo(
    () => combinedRecommendation(addresses.map((address) => autocryptRecommendation(recipientKeys.get(address)!, lookups.get(address)?.autocrypt ?? null, settings.encryptByDefault))),
    [addresses, recipientKeys, lookups, settings.encryptByDefault],
  );

  const ownKey = (kind: KeyType) => keys.find((key) => key.type === kind && key.status === "active" && key.isDefault) ?? keys.find((key) => key.type === kind && key.status === "active");
  return {
    store,
    available,
    watching,
    settings,
    hasOpenpgp: Boolean(ownKey("openpgp")),
    hasSmime: Boolean(ownKey("smime")),
    ownKey,
    recipientKeys,
    recommendation,
    notReady: addresses.filter((address) => !["ready", "verified"].includes(recipientKeys.get(address)?.status ?? "")),
  };
}

export type ComposeSecurity = ReturnType<typeof useComposeSecurity>;
