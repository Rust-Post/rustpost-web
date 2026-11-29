import { createContext, use, type RefObject } from "react";

export interface ShellContextValue {
  searchText: string;
  setSearchText: (text: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  /** The active module names what the search box searches. */
  searchPlaceholder: string;
  setSearchPlaceholder: (text: string) => void;
  openHelp: () => void;
  /** Switches the module shown (the invitation banner opens the calendar). */
  openModule: (id: string) => void;
  /** The module shown. */
  activeModule: string;
  /**
   * Opens the settings at a page (sieve.md 7.1), with values for it such as
   * a draft rule. Without a page: the last one used, else the first.
   */
  openSettings: (page?: string, params?: Record<string, unknown>) => void;
}

export const ShellContext = createContext<ShellContextValue | null>(null);

export function useShell(): ShellContextValue {
  const value = use(ShellContext);
  if (!value) throw new Error("useShell outside AppShell");
  return value;
}
