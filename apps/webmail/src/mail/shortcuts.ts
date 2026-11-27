export type ShortcutAction =
  | "next"
  | "previous"
  | "open"
  | "toggleRead"
  | "toggleFlag"
  | "search"
  | "help"
  | "close";

/** The letter keys, shared with the help dialog. */
export const SHORTCUT_KEYS = { next: "j", previous: "k", toggleRead: "u", toggleFlag: "s", search: "/", help: "?" } as const;

/** Elements where letters are text, not shortcuts. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (target as HTMLInputElement).type;
    return !["checkbox", "radio", "button", "submit", "reset"].includes(type);
  }
  return false;
}

function isControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.getAttribute("role") === "listbox") return false;
  return Boolean(target.closest("button, a, [role=button], [role=menuitem], [role=treeitem], [role=tab], [role=option]"));
}

/** Maps a key press to a mail action, or null if it is not a shortcut here. */
export function shortcutFor(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "target">): ShortcutAction | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (isTyping(event.target)) return null;
  switch (event.key) {
    case "Escape":
      return "close";
    case "j":
      return "next";
    case "k":
      return "previous";
    case "Enter":
      // On a button, link or menu item, Enter activates that control instead.
      return isControl(event.target) ? null : "open";
    case "u":
      return "toggleRead";
    case "s":
      return "toggleFlag";
    case "/":
      return "search";
    case "?":
      return "help";
    default:
      return null;
  }
}
