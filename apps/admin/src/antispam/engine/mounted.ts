import { useEffect, useRef, useState, useSyncExternalStore } from "react";

interface Controller<S> {
  getState(): S;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

/**
 * Holds a fresh controller for each time a component is mounted (StrictMode
 * mounts twice, and a disposed controller stays disposed), behind one store
 * React subscribes to for the life of the component.
 */
class MountedStore<C extends Controller<S>, S> {
  controller: C | null = null;
  readonly #listeners = new Set<() => void>();
  #unsubscribe: (() => void) | null = null;

  start(create: () => C): void {
    const controller = create();
    this.controller = controller;
    this.#unsubscribe = controller.subscribe(() => this.#emit());
    this.#emit();
  }

  stop(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.controller?.dispose();
    this.controller = null;
    this.#emit();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getState = (): S | null => this.controller?.getState() ?? null;

  #emit(): void {
    for (const listener of this.#listeners) listener();
  }
}

/** A controller created when the component mounts and disposed when it unmounts. */
export function useMounted<C extends Controller<S>, S>(
  create: () => C,
  started?: (controller: C) => void,
  /** False: no controller yet; it is created when this turns true. */
  enabled = true,
): { controller: C | null; state: S | null } {
  const [store] = useState(() => new MountedStore<C, S>());
  const latest = useRef({ create, started });
  useEffect(() => {
    latest.current = { create, started };
  });
  useEffect(() => {
    if (!enabled) return;
    store.start(latest.current.create);
    if (store.controller) latest.current.started?.(store.controller);
    return () => store.stop();
  }, [store, enabled]);
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  return { controller: state === null ? null : store.controller, state };
}
