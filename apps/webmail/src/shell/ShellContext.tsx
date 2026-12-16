import type { EmailAddress, Id } from "@rustpost/jmap-client";
import { createContext, use, type RefObject } from "react";

/** A message to start in Mail, from another module (People's "New message"). */
export interface ComposeDraft {
  to?: EmailAddress[];
  cc?: EmailAddress[];
}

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
   * Opens a composer in Mail: the draft waits as a pending intent, the shell
   * switches to Mail, and the mail module takes it (contacts.md 7.5).
   */
  compose: (draft: ComposeDraft) => void;
  /** Changes whenever a new intent waits; Mail reads it on mount and on change. */
  composeIntent: number;
  /** The waiting intent, once; null when there is none. */
  takeComposeIntent: () => ComposeDraft | null;
  /**
   * Opens a message in Mail, or the Inbox for null (a new-mail notification):
   * like `compose`, it waits as an intent that the mail module takes.
   */
  openMessage: (id: Id | null) => void;
  /** Changes whenever a message waits to be opened. */
  messageIntent: number;
  /** The message waiting to be opened, once; null when there is none. */
  takeMessageIntent: () => { id: Id | null } | null;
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
