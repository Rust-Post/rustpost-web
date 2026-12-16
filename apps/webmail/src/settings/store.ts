import { useSyncExternalStore } from "react";

export type ThemeMode = "light" | "dark" | "system";
export type Density = "comfortable" | "compact";
export type ReadingPane = "right" | "bottom" | "off";
export type CalendarView = "day" | "workweek" | "week" | "month" | "agenda" | "threeday";
export type WeekStart = "auto" | "saturday" | "sunday" | "monday";
export type HourCycle = "auto" | "h12" | "h23";
/** People: sort by first or last name; "auto" follows the locale. */
export type PeopleSort = "given" | "surname" | "auto";
/** People: how names show; "auto" keeps each card's own display name. */
export type PeopleNameOrder = "auto" | "givenFirst" | "surnameFirst";

export interface Settings {
  /** Explicit language choice; null follows the browser. */
  locale: string | null;
  theme: ThemeMode;
  density: Density;
  readingPane: ReadingPane;
  folderPaneWidth: number;
  listPaneWidth: number;
  listPaneHeight: number;
  /** Group the list by thread. Off by default: the v1 server has one email per thread. */
  conversationView: boolean;
  /** Folders whose subfolders are hidden in the tree. */
  collapsedFolders: string[];
  /** Composer size on wide screens. */
  composeMode: "docked" | "maximized";
  /** The calendar's last view (phones keep theirs apart: agenda by default). */
  calendarView: CalendarView;
  calendarPaneWidth: number;
  weekStart: WeekStart;
  hourCycle: HourCycle;
  /** IANA zone the calendar shows times in; null follows the browser. */
  displayTimeZone: string | null;
  /** Minutes after midnight. */
  workingHours: { start: number; end: number };
  /** Show events the user declined, struck through. */
  showDeclined: boolean;
  /** Reminder for new timed events, in minutes before; null for none. */
  defaultReminderMinutes: number | null;
  /** Attendee addresses typed in the event editor, most recent first. */
  calendarRecentAddresses: string[];
  /** People: width of the address book pane. */
  peoplePaneWidth: number;
  /** People: width of the contact list beside the detail pane. */
  peopleListWidth: number;
  /** People: books left out of "All contacts", as `accountId/bookId`. */
  peopleHiddenBooks: string[];
  peopleSort: PeopleSort;
  peopleNameOrder: PeopleNameOrder;
  /** A desktop notification when new mail comes into the Inbox, in this browser (it also needs the browser's permission). */
  newMailNotifications: boolean;
  /** A chime when new mail comes into the Inbox, in this browser. */
  newMailSound: boolean;
  /** When new-mail alerts were last turned on (ms), after being off: a page goes on from no point saved before (newMail.ts rule 6). */
  newMailOnSince: number;
}

const STORAGE_KEY = "rustpost.settings";

export const DEFAULT_SETTINGS: Settings = {
  locale: null,
  theme: "system",
  density: "comfortable",
  readingPane: "right",
  folderPaneWidth: 248,
  listPaneWidth: 400,
  listPaneHeight: 320,
  conversationView: false,
  collapsedFolders: [],
  composeMode: "docked",
  calendarView: "week",
  calendarPaneWidth: 264,
  weekStart: "auto",
  hourCycle: "auto",
  displayTimeZone: null,
  workingHours: { start: 8 * 60, end: 18 * 60 },
  showDeclined: false,
  defaultReminderMinutes: 15,
  calendarRecentAddresses: [],
  peoplePaneWidth: 264,
  peopleListWidth: 360,
  peopleHiddenBooks: [],
  peopleSort: "auto",
  peopleNameOrder: "auto",
  newMailNotifications: false,
  newMailSound: true,
  newMailOnSince: 0,
};

function load(): Settings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Settings>;
      return { ...DEFAULT_SETTINGS, ...parsed };
    }
  } catch {
    // Storage can be unavailable (private mode) or hold garbage.
  }
  return DEFAULT_SETTINGS;
}

let current: Settings = load();
const listeners = new Set<() => void>();

export function getSettings(): Settings {
  return current;
}

export function updateSettings(patch: Partial<Settings>): void {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Not persisted, still applied for this page.
  }
  for (const listener of listeners) listener();
}

/** Re-reads storage; tests use it after clearing localStorage. */
export function reloadSettings(): void {
  current = load();
  for (const listener of listeners) listener();
}

// Another tab of this app changed the settings: this one follows, so that a
// choice such as turning notifications off holds in every tab.
globalThis.addEventListener?.("storage", (event: StorageEvent) => {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  current = load();
  for (const listener of listeners) listener();
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, getSettings, getSettings);
}
