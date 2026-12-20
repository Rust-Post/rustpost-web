import { useEffect, useState, useSyncExternalStore } from "react";
import { spamPreferences } from "../../api.ts";
import { PreferencesController, type PreferencesIo, type PreferencesState } from "./preferences.ts";

const BEFORE_MOUNT: PreferencesState = { load: "loading", saved: null, draft: null, saving: false, saveFailed: false, error: null };

/**
 * A fresh controller for each time the page is mounted (strict mode mounts
 * twice; a disposed controller stays disposed), behind one store React can
 * subscribe to for the life of the component.
 */
class PageStore {
  controller: PreferencesController | null = null;
  readonly #listeners = new Set<() => void>();
  #unsubscribe: (() => void) | null = null;

  start(io: PreferencesIo, account: string | null): void {
    const controller = new PreferencesController(io, globalThis, account);
    this.controller = controller;
    this.#unsubscribe = controller.subscribe(() => this.#emit());
    controller.load();
    this.#emit();
  }

  stop(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.controller?.dispose();
    this.controller = null;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getState = (): PreferencesState => this.controller?.getState() ?? BEFORE_MOUNT;

  #emit(): void {
    for (const listener of this.#listeners) listener();
  }
}

/** The load and save of Settings → Junk email, for as long as the page is shown. */
export function useSpamPreferences(io: PreferencesIo = spamPreferences, account: string | null = null) {
  const [store] = useState(() => new PageStore());
  useEffect(() => {
    store.start(io, account);
    return () => store.stop();
  }, [store, io, account]);
  const state = useSyncExternalStore(store.subscribe, store.getState);
  return { state, store };
}
