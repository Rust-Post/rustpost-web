import type { Density, ThemeMode } from "@rustmail/ui";
import { useSyncExternalStore } from "react";

export interface Settings {
  /** Explicit language choice; null follows the browser. */
  locale: string | null;
  theme: ThemeMode;
  density: Density;
}

export const STORAGE_KEY = "rustmail.admin.settings";

export const DEFAULT_SETTINGS: Settings = { locale: null, theme: "system", density: "comfortable" };

function load(): Settings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) };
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
