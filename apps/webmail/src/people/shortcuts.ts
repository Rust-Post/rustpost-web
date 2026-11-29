import { isTyping } from "../mail/shortcuts.ts";

export type PeopleShortcut = "new" | "newGroup" | "next" | "previous" | "edit" | "message" | "delete" | "toggleSelect" | "close";

/** The keys, shared with the help dialog (contacts.md 7.6). */
export const PEOPLE_KEYS = {
  new: "n",
  newGroup: "g",
  next: "j",
  previous: "k",
  open: "Enter",
  edit: "e",
  message: "m",
  delete: "Delete",
  deleteAlt: "Backspace",
  toggleSelect: "x",
  close: "Escape",
} as const;

/** The letters that are commands; other letters move the list (type-ahead). */
export const COMMAND_LETTERS = new Set(["n", "g", "j", "k", "e", "m", "x"]);

/**
 * Maps a key press to a People command, or null. Single letters are off
 * while typing, as in Mail. Arrows, Enter and type-ahead belong to the list.
 */
export function peopleShortcutFor(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "target">): PeopleShortcut | null {
  if (event.altKey || event.ctrlKey || event.metaKey || isTyping(event.target)) return null;
  if (event.shiftKey && event.key.length === 1) return null;
  switch (event.key) {
    case "n":
      return "new";
    case "g":
      return "newGroup";
    case "j":
      return "next";
    case "k":
      return "previous";
    case "e":
      return "edit";
    case "m":
      return "message";
    case "Delete":
    case "Backspace":
      return "delete";
    case "x":
      return "toggleSelect";
    case "Escape":
      return "close";
    default:
      return null;
  }
}
