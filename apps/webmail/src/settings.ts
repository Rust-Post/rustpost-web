import { useSyncExternalStore } from "react";

export type ThemeMode = "light" | "dark" | "system";
export type Density = "comfortable" | "compact";
export type ReadingPane = "right" | "bottom" | "off";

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

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, getSettings, getSettings);
}
