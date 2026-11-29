import { MethodError, type Id, type JmapClient, type SetError, type VacationResponse } from "@rustpost/jmap-client";
import { useEffect, useSyncExternalStore } from "react";

/**
 * The account's out of office (`VacationResponse`, RFC 8621 §8), shared by
 * the settings page, the account menu and the bar in the Mail module. The
 * shell reads it with the session and again when the window regains focus
 * (sieve.md 7.7).
 */
export type VacationPatch = Partial<Pick<VacationResponse, "isEnabled" | "fromDate" | "toDate" | "subject" | "textBody" | "replyIntervalDays">>;

export interface VacationState {
  status: "idle" | "loading" | "ready" | "error";
  value: VacationResponse | null;
}

export type VacationSaveResult = { ok: true } | { ok: false; error: SetError };

export const EMPTY_VACATION: VacationResponse = {
  id: "singleton",
  isEnabled: false,
  fromDate: null,
  toDate: null,
  subject: null,
  textBody: null,
  htmlBody: null,
  replyIntervalDays: 7,
};

export class VacationStore {
  readonly #client: JmapClient;
  readonly #accountId: Id;
  #state: VacationState = { status: "idle", value: null };
  #listeners = new Set<() => void>();
  #loading: Promise<void> | null = null;

  constructor(client: JmapClient, accountId: Id) {
    this.#client = client;
    this.#accountId = accountId;
  }

  getState = (): VacationState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(state: VacationState) {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }

  load(): Promise<void> {
    this.#loading ??= this.#client
      .call("VacationResponse/get", { accountId: this.#accountId, ids: ["singleton"] })
      .then((response) => this.#set({ status: "ready", value: { ...EMPTY_VACATION, ...(response.list[0] ?? {}) } }))
      .catch(() => {
        if (this.#state.status !== "ready") this.#set({ status: "error", value: null });
      })
      .finally(() => {
        this.#loading = null;
      });
    if (this.#state.status === "idle") this.#set({ status: "loading", value: null });
    return this.#loading;
  }

  async save(patch: VacationPatch): Promise<VacationSaveResult> {
    const response = await this.#client.call("VacationResponse/set", { accountId: this.#accountId, update: { singleton: patch } });
    const error = response.notUpdated?.singleton;
    if (error) return { ok: false, error };
    const value = { ...(this.#state.value ?? EMPTY_VACATION), ...patch };
    this.#set({ status: "ready", value });
    return { ok: true };
  }
}

/** Whether replies go out now: on, and `now` within `[fromDate, toDate)`. */
export function vacationActive(value: VacationResponse | null, now = Date.now()): boolean {
  if (!value?.isEnabled) return false;
  if (value.fromDate && Date.parse(value.fromDate) > now) return false;
  if (value.toDate && Date.parse(value.toDate) <= now) return false;
  return true;
}

/** A failed save that is not a SetError (network, method error) reads as this. */
export function vacationFailure(error: unknown): SetError {
  return { type: error instanceof MethodError ? error.type : "serverFail" };
}

const stores = new Map<string, VacationStore>();

export function vacationStore(client: JmapClient, accountId: Id): VacationStore {
  let store = stores.get(accountId);
  if (!store) {
    store = new VacationStore(client, accountId);
    stores.set(accountId, store);
  }
  return store;
}

/** Tests start every app with a fresh mock server. */
export function resetVacationStores(): void {
  stores.clear();
}

/** The out-of-office state; loads it when `enabled` (the account has the capability) and on focus. */
export function useVacation(store: VacationStore, enabled: boolean): VacationState {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  useEffect(() => {
    if (!enabled) return;
    void store.load();
    const onFocus = () => void store.load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [store, enabled]);
  return state;
}
