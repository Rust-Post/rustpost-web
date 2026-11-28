import { isTyping } from "../mail/shortcuts.ts";

export type CalendarShortcut = "day" | "workweek" | "week" | "month" | "today" | "next" | "previous" | "new";

/** The keys, shared with the help dialog (section 8.4). */
export const CALENDAR_KEYS = {
  day: "d",
  workweek: "x",
  week: "w",
  month: "m",
  today: "t",
  next: "j",
  previous: "k",
  nextAlt: "n",
  previousAlt: "p",
  new: "c",
  edit: "e",
  delete: "Delete",
  deleteAlt: "Backspace",
  moveEvent: "Alt+Arrow",
  resizeEvent: "Alt+Shift+↑/↓",
} as const;

/**
 * Maps a key press to a calendar command, or null. Single letters are off
 * while typing, as in Mail; keys inside the grid (arrows, Enter, e, Delete)
 * belong to the grid itself.
 */
export function calendarShortcutFor(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "target">): CalendarShortcut | null {
  if (event.altKey || event.ctrlKey || event.metaKey || isTyping(event.target)) return null;
  switch (event.key) {
    case "d":
      return "day";
    case "x":
      return "workweek";
    case "w":
      return "week";
    case "m":
      return "month";
    case "t":
      return "today";
    case "j":
    case "n":
      return "next";
    case "k":
    case "p":
      return "previous";
    case "c":
      return "new";
    default:
      return null;
  }
}
