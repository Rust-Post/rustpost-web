import { createContext, use, type RefObject } from "react";

export interface ShellContextValue {
  searchText: string;
  setSearchText: (text: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  /** The active module names what the search box searches. */
  searchPlaceholder: string;
  setSearchPlaceholder: (text: string) => void;
  openHelp: () => void;
}

export const ShellContext = createContext<ShellContextValue | null>(null);

export function useShell(): ShellContextValue {
  const value = use(ShellContext);
  if (!value) throw new Error("useShell outside AppShell");
  return value;
}
