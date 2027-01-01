import { ProblemError } from "@rustpost/jmap-client";
import { MAX_NOTE, type ServerSettings, type StoredServerSettings, type UpdateServerSettings } from "../api/serverSettings.ts";

/**
 * The server settings while an administrator edits them: what is stored, the
 * draft and the requests. One controller serves the console until sign-out,
 * so a draft survives going to another page.
 *
 * Rules:
 * 1. A save carries the revision its draft was made from, never a newer one.
 * 2. One request at a time, and no edits while it runs.
 * 3. An edited draft is replaced only by the answer to its own save, or when
 *    the user discards it or loads what is stored.
 * 4. After a save whose outcome is unknown, or refused because the settings
 *    changed, nothing is saved until they were read again.
 * 5. A load that the page gave up changes nothing when it is answered.
 */

/** The number fields, with the range the server takes. */
export const LIMITS = {
  perUser: [3, 1000],
  perClient: [5, 10_000],
  windowMinutes: [1, 240],
  imap: [5, 2048],
  smtp: [2, 512],
  submission: [2, 512],
  managesieve: [1, 1024],
  maxRecipientsPerHour: [1, 1_000_000],
} as const;
export type LimitName = keyof typeof LIMITS;

/** What the server calls each number field in its refusals. */
export const FIELD_OF: Record<LimitName, string> = {
  perUser: "failedLogins.perUser",
  perClient: "failedLogins.perClient",
  windowMinutes: "failedLogins.windowMinutes",
  imap: "connectionsPerClient.imap",
  smtp: "connectionsPerClient.smtp",
  submission: "connectionsPerClient.submission",
  managesieve: "connectionsPerClient.managesieve",
  maxRecipientsPerHour: "maxRecipientsPerHour",
};

export interface NetworkRow {
  /** Keeps a row's fields together while others come and go. */
  id: number;
  network: string;
  note: string;
}

export interface Draft {
  /** As typed. */
  limits: Record<LimitName, string>;
  networks: NetworkRow[];
  trustMicrosoft: boolean;
}

export interface ServerSettingsState {
  stored: StoredServerSettings | null;
  draft: Draft | null;
  loading: boolean;
  loadError: unknown;
  saving: boolean;
  saveError: unknown;
  /** Rule 4. */
  mustReload: boolean;
  /** The last thing that happened is a finished save. */
  justSaved: boolean;
}

export interface ServerSettingsIo {
  get(signal: AbortSignal): Promise<StoredServerSettings>;
  /** Rejects with a NetworkError when time runs out: the save may have landed. */
  update(body: UpdateServerSettings): Promise<StoredServerSettings>;
}

const names = Object.keys(LIMITS) as LimitName[];

let lastRow = 0;

export function draftOf(s: ServerSettings): Draft {
  const numbers = { ...s.failedLogins, ...s.connectionsPerClient, maxRecipientsPerHour: s.maxRecipientsPerHour };
  return {
    limits: Object.fromEntries(names.map((name) => [name, String(numbers[name])])) as Record<LimitName, string>,
    networks: s.trustedNetworks.map(({ network, note }) => ({ id: ++lastRow, network, note })),
    trustMicrosoft: s.trustMicrosoft,
  };
}

/** The settings a draft stands for; a number that isn't one is NaN. */
function settingsOf(draft: Draft): ServerSettings {
  const number = (name: LimitName) => (/^\d{1,9}$/.test(draft.limits[name].trim()) ? Number(draft.limits[name]) : NaN);
  return {
    failedLogins: { perUser: number("perUser"), perClient: number("perClient"), windowMinutes: number("windowMinutes") },
    connectionsPerClient: {
      imap: number("imap"),
      smtp: number("smtp"),
      submission: number("submission"),
      managesieve: number("managesieve"),
    },
    trustedNetworks: draft.networks.map(({ network, note }) => ({ network: network.trim(), note: note.trim() })),
    trustMicrosoft: draft.trustMicrosoft,
    maxRecipientsPerHour: number("maxRecipientsPerHour"),
  };
}

export interface DraftProblems {
  limits: Set<LimitName>;
  /** Row ids without a network, and with a note the server refuses. */
  networks: Set<number>;
  notes: Set<number>;
}

export function draftProblems(draft: Draft): DraftProblems {
  const s = settingsOf(draft);
  const numbers = { ...s.failedLogins, ...s.connectionsPerClient, maxRecipientsPerHour: s.maxRecipientsPerHour };
  // Whether an address is one is the server's to say.
  return {
    limits: new Set(names.filter((name) => !(numbers[name] >= LIMITS[name][0] && numbers[name] <= LIMITS[name][1]))),
    networks: new Set(draft.networks.filter((row) => row.network.trim() === "").map((row) => row.id)),
    notes: new Set(draft.networks.filter(({ note }) => [...note.trim()].length > MAX_NOTE || /\p{Cc}/u.test(note.trim())).map((row) => row.id)),
  };
}

/** Whether signing out now would lose something. */
export function hasUnsaved({ stored, draft }: Pick<ServerSettingsState, "stored" | "draft">): boolean {
  if (!stored || !draft) return false;
  return JSON.stringify(settingsOf(draft)) !== JSON.stringify(settingsOf(draftOf(stored)));
}

export function canSave(state: ServerSettingsState): boolean {
  if (!state.draft || state.loading || state.saving || state.mustReload || !hasUnsaved(state)) return false;
  const { limits, networks, notes } = draftProblems(state.draft);
  return limits.size + networks.size + notes.size === 0;
}

export class ServerSettingsController {
  #io: ServerSettingsIo;
  #listeners = new Set<() => void>();
  /** The load in progress; another object, or none, once it is stale. */
  #load: AbortController | null = null;
  #state: ServerSettingsState = {
    stored: null,
    draft: null,
    loading: false,
    loadError: null,
    saving: false,
    saveError: null,
    mustReload: false,
    justSaved: false,
  };

  constructor(io: ServerSettingsIo) {
    this.#io = io;
  }

  getState = (): ServerSettingsState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(change: Partial<ServerSettingsState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /**
   * Loads when the page opens, unless there is a draft to keep; the returned
   * function gives the load up when it closes.
   */
  start = (): (() => void) => {
    if (!hasUnsaved(this.#state)) void this.reload();
    return () => {
      if (!this.#load) return;
      this.#load.abort();
      this.#load = null;
      this.#set({ loading: false });
    };
  };

  /** Reads what is stored and starts over from it: the draft is dropped. */
  reload = async (): Promise<void> => {
    if (this.#state.saving || this.#state.loading) return;
    const load = new AbortController();
    this.#load = load;
    this.#set({ loading: true, loadError: null, justSaved: false });
    try {
      const stored = await this.#io.get(load.signal);
      if (this.#load !== load) return;
      this.#accept(stored, false);
      this.#load = null;
    } catch (error) {
      if (this.#load !== load) return;
      this.#load = null;
      this.#set({ loading: false, loadError: error });
    }
  };

  #accept(stored: StoredServerSettings, justSaved: boolean): void {
    this.#set({
      stored,
      draft: draftOf(stored),
      loading: false,
      loadError: null,
      saving: false,
      saveError: null,
      mustReload: false,
      justSaved,
    });
  }

  #edit(change: (draft: Draft) => Partial<Draft>): void {
    const { draft, saving, loading, mustReload, saveError } = this.#state;
    if (!draft || saving || loading) return;
    // A refused value is being corrected, and rows may move: the refusal
    // names rows by their place. One that asks for a reload stays.
    this.#set({ draft: { ...draft, ...change(draft) }, justSaved: false, saveError: mustReload ? saveError : null });
  }

  setLimit = (name: LimitName, value: string): void => this.#edit(({ limits }) => ({ limits: { ...limits, [name]: value } }));

  setTrustMicrosoft = (trustMicrosoft: boolean): void => this.#edit(() => ({ trustMicrosoft }));

  addNetwork = (): void => this.#edit(({ networks }) => ({ networks: [...networks, { id: ++lastRow, network: "", note: "" }] }));

  editNetwork = (id: number, change: Partial<Omit<NetworkRow, "id">>): void =>
    this.#edit(({ networks }) => ({ networks: networks.map((row) => (row.id === id ? { ...row, ...change } : row)) }));

  removeNetwork = (id: number): void => this.#edit(({ networks }) => ({ networks: networks.filter((row) => row.id !== id) }));

  /** Back to what is stored, as last read. */
  discard = (): void => {
    const { stored } = this.#state;
    if (stored) this.#edit(() => draftOf(stored));
  };

  save = async (): Promise<void> => {
    if (!canSave(this.#state)) return;
    const body: UpdateServerSettings = { ...settingsOf(this.#state.draft!), expectedRevision: this.#state.stored!.revision };
    this.#set({ saving: true, saveError: null });
    try {
      this.#accept(await this.#io.update(body), true);
    } catch (error) {
      const changed = error instanceof ProblemError && error.code === "settings.changed";
      this.#set({ saving: false, saveError: error, mustReload: changed || outcomeUnknown(error) });
    }
  };
}

/** Whether a failed save may have landed all the same. */
export function outcomeUnknown(error: unknown): boolean {
  return !(error instanceof ProblemError) || error.status >= 500;
}
