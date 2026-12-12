export type ShortcutAction =
  | "next"
  | "previous"
  | "open"
  | "toggleRead"
  | "markRead"
  | "markUnread"
  | "toggleFlag"
  | "delete"
  | "archive"
  | "move"
  | "junk"
  | "reply"
  | "replyAll"
  | "forward"
  | "compose"
  | "toggleSelect"
  | "selectAll"
  | "search"
  | "help"
  | "close";

/** The keys, shared with the help dialog. */
export const SHORTCUT_KEYS = {
  next: "j",
  previous: "k",
  toggleRead: "u",
  markRead: "Shift+I",
  markUnread: "Shift+U",
  toggleFlag: "s",
  delete: "Delete",
  deleteAlt: "#",
  archive: "e",
  move: "v",
  junk: "!",
  reply: "r",
  replyAll: "a",
  forward: "f",
  compose: "n",
  toggleSelect: "x",
  selectAll: "Ctrl+A",
  search: "/",
  help: "?",
  send: "Ctrl+Enter",
  save: "Ctrl+S",
  link: "Ctrl+K",
  bold: "Ctrl+B",
  italic: "Ctrl+I",
  underline: "Ctrl+U",
  undo: "Ctrl+Z",
  redo: "Ctrl+Y",
  extendUp: "Shift+↑",
  extendDown: "Shift+↓",
  rename: "F2",
  contextMenu: "Shift+F10",
} as const;

/** Elements where letters are text, not shortcuts. All of a composer counts: it is open over any module. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest("[data-composer]")) return true;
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

function inFolderTree(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && Boolean(target.closest("[role=tree]"));
}

/** Maps a key press to a mail action, or null if it is not a shortcut here. */
export function shortcutFor(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "target"> & { shiftKey?: boolean },
): ShortcutAction | null {
  if (event.altKey) return null;
  if (isTyping(event.target)) return null;
  if (event.ctrlKey || event.metaKey) {
    // Select all only applies to the message list, not the whole page.
    if (event.key.toLowerCase() === "a" && !inFolderTree(event.target)) return "selectAll";
    return null;
  }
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
    case "U":
      return "markUnread";
    case "I":
      return "markRead";
    case "s":
      return "toggleFlag";
    case "Delete":
    case "#":
      // In the folder tree, Delete belongs to the folder (handled there).
      return inFolderTree(event.target) ? null : "delete";
    case "e":
      return "archive";
    case "v":
      return "move";
    case "!":
      return "junk";
    case "r":
      return "reply";
    case "a":
      return "replyAll";
    case "f":
      return "forward";
    case "n":
    case "c":
      return "compose";
    case "x":
      return "toggleSelect";
    case "/":
      return "search";
    case "?":
      return "help";
    default:
      return null;
  }
}
