import {
  PRINCIPALS_CAPABILITY,
  RUSTPOST_CALENDARS_CAPABILITY,
  calendarAccounts,
  type BusyPeriod,
  type Calendar,
  type CalendarAccount,
  type CalendarEvent,
  type CalendarEventProperty,
  type CalendarEventSetArgs,
  type CalendarSetArgs,
  type Id,
  type JmapClient,
  type ParticipantIdentity,
  type PatchObject,
  type Principal,
  type RecurrenceRule,
  type RustPostCalendarCapability,
  type SetError,
  type SetResponse,
} from "@rustpost/jmap-client";
import { useSyncExternalStore } from "react";
import { DAY, addDays, toInstant, utcDate, type LocalDate, type LocalDateTime } from "./time.ts";

/**
 * The calendar module's data: accounts, calendars and the events of the
 * visible range, refreshed by polling (calendar.md 5.1). Every change goes
 * to the server and the range is read again, since the server expands
 * recurrences.
 */

export type LoadStatus = "loading" | "ready" | "error";

export const VIEW_PROPERTIES: CalendarEventProperty[] = [
  "id", "baseEventId", "calendarIds", "uid", "title", "start", "timeZone", "duration", "showWithoutTime", "utcStart", "utcEnd",
  "status", "freeBusyStatus", "privacy", "locations", "recurrenceId", "participants", "isOrigin", "alerts", "organizerCalendarAddress",
];

export const FULL_PROPERTIES: CalendarEventProperty[] = [
  "id", "baseEventId", "calendarIds", "uid", "title", "description", "start", "timeZone", "duration", "showWithoutTime", "status",
  "freeBusyStatus", "privacy", "locations", "recurrenceRule", "recurrenceOverrides", "recurrenceId", "participants", "alerts",
  "isOrigin", "organizerCalendarAddress", "sequence",
];

const PAGE = 500;
const SESSION_EVERY = 5 * 60_000;
/** Search looks this far either side of the visible range (section 8.1). */
const SEARCH_MARGIN_DAYS = 180;
const MAX_WINDOW_DAYS = 366;

export interface Range {
  first: LocalDate;
  /** Inclusive. */
  last: LocalDate;
  zone: string;
}

export interface CalendarState {
  status: LoadStatus;
  accounts: CalendarAccount[];
  calendars: Record<Id, Calendar[]>;
  /** The owner of each shared account, for group names. */
  owners: Record<Id, Pick<Principal, "id" | "name" | "email"> | undefined>;
  identities: ParticipantIdentity[];
  davUrl: string | null;
  range: Range | null;
  eventsStatus: LoadStatus;
  /** Instances in the range, per account. */
  events: Record<Id, CalendarEvent[]>;
  search: { text: string; status: LoadStatus; events: Record<Id, CalendarEvent[]> } | null;
  /** Base events' rules by `accountId/baseEventId`. */
  rules: Record<string, { rule: RecurrenceRule | null; start: LocalDateTime; timeZone: string | null }>;
}

const INITIAL: CalendarState = {
  status: "loading",
  accounts: [],
  calendars: {},
  owners: {},
  identities: [],
  davUrl: null,
  range: null,
  eventsStatus: "loading",
  events: {},
  search: null,
  rules: {},
};

/** A refused set operation, with the server's SetError. */
export class CalendarSetError extends Error {
  readonly setError: SetError;
  readonly id: string;
  constructor(id: string, setError: SetError) {
    super(`set failed: ${setError.type}`);
    this.name = "CalendarSetError";
    this.id = id;
    this.setError = setError;
  }
}

function firstFailure(response: SetResponse<unknown>): CalendarSetError | null {
  for (const map of [response.notCreated, response.notUpdated, response.notDestroyed]) {
    const entry = Object.entries(map ?? {})[0];
    if (entry) return new CalendarSetError(entry[0], entry[1]);
  }
  return null;
}

export class CalendarStore {
  readonly client: JmapClient;
  readonly accountId: Id;
  #state: CalendarState = INITIAL;
  #listeners = new Set<() => void>();
  #calendarStates: Record<Id, string> = {};
  #eventStates: Record<Id, string> = {};
  #sessionAt = 0;
  #rangeToken = 0;
  #searchToken = 0;
  #onError: (error: unknown) => void = () => {};

  constructor(client: JmapClient, accountId: Id) {
    this.client = client;
    this.accountId = accountId;
  }

  getState = (): CalendarState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  setErrorHandler(handler: (error: unknown) => void): void {
    this.#onError = handler;
  }

  report = (error: unknown): void => this.#onError(error);

  #set(patch: Partial<CalendarState>) {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  /** The user's own account: the session's primary calendar account. */
  get ownAccountId(): Id {
    return this.#state.accounts.find((account) => account.isPersonal)?.id ?? this.accountId;
  }

  /** Every address of the user, for "is this me" checks. */
  get addresses(): string[] {
    return this.#state.identities.map((identity) => identity.calendarAddress.replace(/^mailto:/i, "").toLowerCase());
  }

  // Loading -------------------------------------------------------------------

  async start(): Promise<void> {
    try {
      await this.#loadSession(true);
      this.#set({ status: "ready" });
    } catch (error) {
      this.#set({ status: this.#state.accounts.length > 0 ? "ready" : "error" });
      throw error;
    }
  }

  async #loadSession(refresh: boolean): Promise<void> {
    const session = await this.client.session(refresh);
    this.#sessionAt = Date.now();
    const accounts = calendarAccounts(session);
    const own = accounts.find((account) => account.isPersonal) ?? accounts[0];
    const ownCapabilities = own ? session.accounts[own.id]?.accountCapabilities : undefined;
    const rustpost = ownCapabilities?.[RUSTPOST_CALENDARS_CAPABILITY] as RustPostCalendarCapability | undefined;
    const batch = this.client.batch();
    const gets = accounts.map((account) => [account.id, batch.call("Calendar/get", { accountId: account.id, ids: null })] as const);
    const identities = own ? batch.call("ParticipantIdentity/get", { accountId: own.id, ids: null }) : null;
    const shared = accounts.filter((account) => !account.isPersonal);
    const owners = own && session.capabilities[PRINCIPALS_CAPABILITY]
      ? shared.map((account) => {
          const query = batch.call("Principal/query", { accountId: own.id, filter: { email: account.name }, limit: 1 });
          const get = batch.call("Principal/get", { accountId: own.id, "#ids": query.ref("/ids"), properties: ["id", "name", "email"] });
          return [account.id, get] as const;
        })
      : [];
    const result = await batch.send();
    const calendars: Record<Id, Calendar[]> = {};
    for (const [accountId, handle] of gets) {
      try {
        const response = result.get(handle);
        calendars[accountId] = response.list;
        this.#calendarStates[accountId] = response.state;
      } catch {
        calendars[accountId] = this.#state.calendars[accountId] ?? [];
      }
    }
    const ownerMap: CalendarState["owners"] = {};
    for (const [accountId, handle] of owners) {
      try {
        ownerMap[accountId] = result.get(handle).list[0];
      } catch {
        ownerMap[accountId] = undefined;
      }
    }
    let identityList = this.#state.identities;
    if (identities) {
      try {
        identityList = result.get(identities).list;
      } catch {
        // Keep what we had.
      }
    }
    this.#set({ accounts, calendars, owners: ownerMap, identities: identityList, davUrl: rustpost?.davUrl ?? null });
  }

  async #reloadCalendars(): Promise<void> {
    const batch = this.client.batch();
    const gets = this.#state.accounts.map((account) => [account.id, batch.call("Calendar/get", { accountId: account.id, ids: null })] as const);
    const result = await batch.send();
    const calendars = { ...this.#state.calendars };
    for (const [accountId, handle] of gets) {
      const response = result.get(handle);
      calendars[accountId] = response.list;
      this.#calendarStates[accountId] = response.state;
    }
    this.#set({ calendars });
  }

  /** Shows a range; loads its events in the display zone. */
  async setRange(range: Range): Promise<void> {
    const current = this.#state.range;
    if (current && current.first === range.first && current.last === range.last && current.zone === range.zone && this.#state.eventsStatus === "ready") return;
    const changed = !current || current.first !== range.first || current.last !== range.last || current.zone !== range.zone;
    this.#set({ range, ...(changed && this.#state.eventsStatus !== "ready" ? { eventsStatus: "loading" } : {}) });
    await this.reloadEvents();
  }

  /** Reads the range again. Old events stay on screen meanwhile. */
  async reloadEvents(): Promise<void> {
    const range = this.#state.range;
    if (!range || this.#state.accounts.length === 0) return;
    const token = ++this.#rangeToken;
    try {
      const events = await this.#loadWindow(range.first, range.last, range.zone);
      if (token !== this.#rangeToken) return;
      this.#set({ events, eventsStatus: "ready" });
      void this.loadRules().catch(() => {});
    } catch (error) {
      if (token !== this.#rangeToken) return;
      this.#set({ eventsStatus: "error" });
      throw error;
    }
  }

  /** Query + get per account, in one request, paging at 500. */
  async #loadWindow(first: LocalDate, last: LocalDate, zone: string, text?: string): Promise<Record<Id, CalendarEvent[]>> {
    const accounts = this.#state.accounts;
    const events: Record<Id, CalendarEvent[]> = {};
    const filter = { after: `${first}T00:00:00`, before: `${addDays(last, 1)}T00:00:00`, ...(text ? { text } : {}) };
    let pending = accounts.map((account) => ({ accountId: account.id, position: 0 }));
    while (pending.length > 0) {
      const batch = this.client.batch();
      const calls = pending.map(({ accountId, position }) => {
        const query = batch.call("CalendarEvent/query", { accountId, filter, expandRecurrences: true, timeZone: zone, position, limit: PAGE });
        const get = batch.call("CalendarEvent/get", { accountId, "#ids": query.ref("/ids"), timeZone: zone, properties: VIEW_PROPERTIES });
        return { accountId, position, query, get };
      });
      const result = await batch.send();
      const next: typeof pending = [];
      for (const call of calls) {
        const query = result.get(call.query);
        const got = result.get(call.get);
        events[call.accountId] = [...(events[call.accountId] ?? []), ...got.list];
        if (!text) this.#eventStates[call.accountId] = got.state;
        if (query.ids.length >= PAGE) next.push({ accountId: call.accountId, position: call.position + PAGE });
      }
      pending = next;
    }
    return events;
  }

  /** The polling step: compares states and reloads what moved. */
  async refresh(): Promise<void> {
    if (Date.now() - this.#sessionAt > SESSION_EVERY) {
      const before = this.#state.accounts.map((account) => account.id).join();
      await this.#loadSession(true);
      if (this.#state.accounts.map((account) => account.id).join() !== before) {
        await this.reloadEvents();
        return;
      }
    }
    const batch = this.client.batch();
    const calls = this.#state.accounts.map((account) => ({
      accountId: account.id,
      calendars: batch.call("Calendar/get", { accountId: account.id, ids: [] }),
      events: batch.call("CalendarEvent/get", { accountId: account.id, ids: [] }),
    }));
    if (calls.length === 0) return;
    const result = await batch.send();
    let calendarsMoved = false;
    let eventsMoved = false;
    for (const call of calls) {
      if (result.get(call.calendars).state !== this.#calendarStates[call.accountId]) calendarsMoved = true;
      if (result.get(call.events).state !== this.#eventStates[call.accountId]) eventsMoved = true;
    }
    if (calendarsMoved) await this.#reloadCalendars();
    if (eventsMoved || calendarsMoved || this.#state.eventsStatus === "error") await this.reloadEvents();
  }

  /** Focus brings the session back too (5.1). */
  async refreshOnFocus(): Promise<void> {
    this.#sessionAt = 0;
    await this.refresh();
  }

  // Calendars -----------------------------------------------------------------

  async #calendarSet(args: CalendarSetArgs): Promise<SetResponse<Calendar>> {
    const response = await this.client.call("Calendar/set", args);
    const failure = firstFailure(response);
    await this.#reloadCalendars();
    if (failure) throw failure;
    return response;
  }

  async updateCalendar(accountId: Id, id: Id, patch: PatchObject): Promise<SetResponse<Calendar>> {
    // Visibility shows at once; the server confirms.
    if ("isVisible" in patch) {
      const calendars = { ...this.#state.calendars, [accountId]: (this.#state.calendars[accountId] ?? []).map((calendar) => (calendar.id === id ? { ...calendar, ...(patch as Partial<Calendar>) } : calendar)) };
      this.#set({ calendars });
    }
    return this.#calendarSet({ accountId, update: { [id]: patch } });
  }

  async createCalendar(fields: Partial<Calendar>): Promise<Id> {
    const response = await this.#calendarSet({ accountId: this.ownAccountId, create: { c1: fields } });
    return response.created?.c1?.id ?? "";
  }

  async destroyCalendar(id: Id, removeEvents: boolean): Promise<void> {
    await this.#calendarSet({ accountId: this.ownAccountId, destroy: [id], onDestroyRemoveEvents: removeEvents });
    await this.reloadEvents();
  }

  async setDefaultCalendar(id: Id): Promise<void> {
    await this.#calendarSet({ accountId: this.ownAccountId, onSuccessSetIsDefault: id });
  }

  // Events --------------------------------------------------------------------

  /** Sends a CalendarEvent/set, throws the first SetError, reloads the range. */
  async setEvents(args: CalendarEventSetArgs): Promise<SetResponse<CalendarEvent>> {
    try {
      const response = await this.client.call("CalendarEvent/set", args);
      const failure = firstFailure(response);
      if (failure) throw failure;
      return response;
    } finally {
      await this.reloadEvents().catch(this.report);
      if (this.#state.search) void this.search(this.#state.search.text).catch(this.report);
    }
  }

  async getEvent(accountId: Id, id: Id, properties: CalendarEventProperty[] = FULL_PROPERTIES): Promise<CalendarEvent | null> {
    const response = await this.client.call("CalendarEvent/get", { accountId, ids: [id], properties, timeZone: this.#state.range?.zone });
    return response.list[0] ?? null;
  }

  /**
   * How many instances of a series start before a recurrence id: what is
   * left of a `count` when the series is split. Asks the server in windows of
   * at most 366 days, so the client never expands rules itself.
   */
  async countBefore(accountId: Id, uid: string, from: LocalDateTime, to: LocalDateTime, zone: string): Promise<number> {
    const batch = this.client.batch();
    const handles = [];
    const end = toInstant(to, zone);
    let cursor = toInstant(from, zone);
    while (cursor < end) {
      const next = Math.min(end, cursor + (MAX_WINDOW_DAYS - 1) * DAY);
      handles.push(
        batch.call("CalendarEvent/query", {
          accountId,
          filter: { uid, after: utcDate(cursor).slice(0, 19), before: utcDate(next).slice(0, 19) },
          expandRecurrences: true,
          timeZone: "Etc/UTC",
          limit: PAGE,
          calculateTotal: true,
        }),
      );
      cursor = next;
    }
    if (handles.length === 0) return 0;
    const result = await batch.send();
    // An instance across a window edge is listed twice: count ids once.
    const ids = new Set<string>();
    let unlisted = 0;
    for (const handle of handles) {
      const response = result.get(handle);
      for (const id of response.ids) ids.add(id);
      unlisted += Math.max(0, (response.total ?? response.ids.length) - response.ids.length);
    }
    return ids.size + unlisted;
  }

  /** The rules of recurring series in view, for "repeats weekly" in names and popovers. */
  async loadRules(): Promise<void> {
    const wanted: Record<Id, Id[]> = {};
    for (const [accountId, events] of Object.entries(this.#state.events)) {
      for (const event of events) {
        const baseId = event.baseEventId;
        if (!baseId || `${accountId}/${baseId}` in this.#state.rules) continue;
        const list = (wanted[accountId] ??= []);
        if (!list.includes(baseId)) list.push(baseId);
      }
    }
    const entries = Object.entries(wanted);
    if (entries.length === 0) return;
    const batch = this.client.batch();
    const handles = entries.map(([accountId, ids]) => [accountId, batch.call("CalendarEvent/get", { accountId, ids: ids.slice(0, 500), properties: ["id", "recurrenceRule", "start", "timeZone"] })] as const);
    const result = await batch.send();
    const rules = { ...this.#state.rules };
    for (const [accountId, handle] of handles) {
      try {
        for (const event of result.get(handle).list) rules[`${accountId}/${event.id}`] = { rule: event.recurrenceRule ?? null, start: event.start, timeZone: event.timeZone ?? null };
      } catch {
        // Names just say "repeats".
      }
    }
    this.#set({ rules });
  }

  // Search ----------------------------------------------------------------------

  async search(text: string): Promise<void> {
    const range = this.#state.range;
    const query = text.trim();
    if (!query || !range) {
      this.#set({ search: null });
      return;
    }
    const token = ++this.#searchToken;
    this.#set({ search: { text: query, status: "loading", events: this.#state.search?.events ?? {} } });
    try {
      const first = addDays(range.first, -SEARCH_MARGIN_DAYS);
      const last = addDays(range.last, SEARCH_MARGIN_DAYS);
      const events: Record<Id, CalendarEvent[]> = {};
      // Expanded queries may span 366 days at most.
      for (let start = first; start <= last; start = addDays(start, MAX_WINDOW_DAYS - 1)) {
        const end = addDays(start, MAX_WINDOW_DAYS - 2) < last ? addDays(start, MAX_WINDOW_DAYS - 2) : last;
        const part = await this.#loadWindow(start, end, range.zone, query);
        for (const [accountId, list] of Object.entries(part)) events[accountId] = [...(events[accountId] ?? []), ...list];
      }
      if (token === this.#searchToken) this.#set({ search: { text: query, status: "ready", events } });
    } catch (error) {
      if (token === this.#searchToken) this.#set({ search: { text: query, status: "error", events: {} } });
      throw error;
    }
  }

  clearSearch(): void {
    this.#searchToken++;
    this.#set({ search: null });
  }

  // Free/busy and people --------------------------------------------------------

  async freeBusy(addresses: string[], from: number, to: number, excludeUid?: string): Promise<Record<string, BusyPeriod[] | null>> {
    if (addresses.length === 0) return {};
    const response = await this.client.call("FreeBusy/get", {
      accountId: this.ownAccountId,
      addresses: addresses.slice(0, 50),
      utcStart: utcDate(from),
      utcEnd: utcDate(to),
      ...(excludeUid ? { excludeUid } : {}),
    });
    return response.list;
  }

  /** Local users matching some text (at least two characters). */
  async findPeople(text: string): Promise<Principal[]> {
    const query = text.trim();
    if (query.length < 2) return [];
    const batch = this.client.batch();
    const ids = batch.call("Principal/query", { accountId: this.ownAccountId, filter: { text: query }, limit: 20 });
    const get = batch.call("Principal/get", { accountId: this.ownAccountId, "#ids": ids.ref("/ids"), properties: ["id", "name", "email", "type"] });
    const result = await batch.send();
    return result.get(get).list;
  }

  async principals(ids: Id[]): Promise<Principal[]> {
    if (ids.length === 0) return [];
    const response = await this.client.call("Principal/get", { accountId: this.ownAccountId, ids, properties: ["id", "name", "email", "type"] });
    return response.list;
  }

  /** The principal of a local address, or null for anyone else. */
  async principalByEmail(email: string): Promise<Principal | null> {
    const batch = this.client.batch();
    const ids = batch.call("Principal/query", { accountId: this.ownAccountId, filter: { email: email.trim().toLowerCase() }, limit: 1 });
    const get = batch.call("Principal/get", { accountId: this.ownAccountId, "#ids": ids.ref("/ids"), properties: ["id", "name", "email", "type"] });
    const result = await batch.send();
    return result.get(get).list[0] ?? null;
  }
}

export function useCalendarState<T>(store: CalendarStore, selector: (state: CalendarState) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(store.getState()), () => selector(store.getState()));
}
