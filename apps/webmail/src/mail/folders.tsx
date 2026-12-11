import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import ArchiveOutlinedIcon from "@mui/icons-material/ArchiveOutlined";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import DraftsOutlinedIcon from "@mui/icons-material/DraftsOutlined";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import InboxOutlinedIcon from "@mui/icons-material/InboxOutlined";
import ReportGmailerrorredOutlinedIcon from "@mui/icons-material/ReportGmailerrorredOutlined";
import SendOutlinedIcon from "@mui/icons-material/SendOutlined";
import type { SvgIconComponent } from "@mui/icons-material";
import type { Id, Mailbox, MailboxRole } from "@rustpost/jmap-client";
import { NOTES_FOLDER_LABEL } from "./noteLabels.ts";

/** Special folders first, in the order people look for them. */
const ROLE_ORDER: MailboxRole[] = ["inbox", "drafts", "sent", "archive", "junk", "trash"];

export const ROLE_LABELS: Record<MailboxRole, MessageDescriptor> = {
  inbox: msg`Inbox`,
  drafts: msg`Drafts`,
  sent: msg`Sent`,
  archive: msg({ message: "Archive", context: "folder name" }),
  junk: msg`Junk`,
  trash: msg`Deleted`,
};

const ROLE_ICONS: Record<MailboxRole, SvgIconComponent> = {
  inbox: InboxOutlinedIcon,
  drafts: DraftsOutlinedIcon,
  sent: SendOutlinedIcon,
  archive: ArchiveOutlinedIcon,
  junk: ReportGmailerrorredOutlinedIcon,
  trash: DeleteOutlineIcon,
};

export function folderIcon(mailbox: Pick<Mailbox, "role" | "isNotes">): SvgIconComponent {
  if (mailbox.isNotes) return AutoAwesomeOutlinedIcon;
  return mailbox.role ? ROLE_ICONS[mailbox.role] : FolderOutlinedIcon;
}

/** What a folder is called on screen: special folders and the notes folder by their translated label, others by name. */
export function folderLabel(i18n: I18n, mailbox: Pick<Mailbox, "role" | "name" | "isNotes">): string {
  if (mailbox.isNotes) return i18n._(NOTES_FOLDER_LABEL);
  return mailbox.role ? i18n._(ROLE_LABELS[mailbox.role]) : mailbox.name;
}

function compareMailboxes(collator: Intl.Collator) {
  // Special folders, then the notes folder, then the user's.
  const rank = (mailbox: Mailbox) => {
    if (mailbox.isNotes) return ROLE_ORDER.length;
    const index = mailbox.role ? ROLE_ORDER.indexOf(mailbox.role) : -1;
    return index === -1 ? ROLE_ORDER.length + 1 : index;
  };
  return (a: Mailbox, b: Mailbox) => rank(a) - rank(b) || a.sortOrder - b.sortOrder || collator.compare(a.name, b.name);
}

export function sortMailboxes(mailboxes: Mailbox[], locale: string): Mailbox[] {
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  return [...mailboxes].sort(compareMailboxes(collator));
}

/** Drafts show how many there are; other folders show unread messages. */
export function folderBadge(mailbox: Mailbox): number {
  return mailbox.role === "drafts" ? mailbox.totalEmails : mailbox.unreadEmails;
}

export interface FolderNode {
  mailbox: Mailbox;
  depth: number;
  children: FolderNode[];
}

/**
 * The folder tree, siblings sorted (special folders first). A mailbox whose
 * parent is missing shows at the top level rather than disappearing.
 */
export function folderTree(mailboxes: Mailbox[], locale: string): FolderNode[] {
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  const byId = new Map(mailboxes.map((mailbox) => [mailbox.id, mailbox]));
  const children = new Map<Id | null, Mailbox[]>();
  for (const mailbox of mailboxes) {
    const parent = mailbox.parentId && byId.has(mailbox.parentId) ? mailbox.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), mailbox]);
  }
  const seen = new Set<Id>();
  const build = (parent: Id | null, depth: number): FolderNode[] =>
    (children.get(parent) ?? [])
      .sort(compareMailboxes(collator))
      .filter((mailbox) => !seen.has(mailbox.id) && seen.add(mailbox.id))
      .map((mailbox) => ({ mailbox, depth, children: build(mailbox.id, depth + 1) }));
  return build(null, 0);
}

/** The tree flattened in display order, skipping children of collapsed folders. */
export function visibleFolders(tree: FolderNode[], collapsed: ReadonlySet<Id>): FolderNode[] {
  const out: FolderNode[] = [];
  const walk = (nodes: FolderNode[]) => {
    for (const node of nodes) {
      out.push(node);
      if (!collapsed.has(node.mailbox.id)) walk(node.children);
    }
  };
  walk(tree);
  return out;
}

/** The ids of a folder and everything below it. */
export function subtreeIds(mailboxes: Mailbox[], id: Id): Set<Id> {
  const ids = new Set<Id>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const mailbox of mailboxes) {
      if (mailbox.parentId && ids.has(mailbox.parentId) && !ids.has(mailbox.id)) {
        ids.add(mailbox.id);
        grew = true;
      }
    }
  }
  return ids;
}

/** Names from the top folder down to this one, for search results and labels. */
export function folderPath(mailboxes: Mailbox[], id: Id, name: (mailbox: Mailbox) => string): string[] {
  const byId = new Map(mailboxes.map((mailbox) => [mailbox.id, mailbox]));
  const path: string[] = [];
  const seen = new Set<Id>();
  for (let cursor = byId.get(id); cursor && !seen.has(cursor.id); cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined) {
    seen.add(cursor.id);
    path.unshift(name(cursor));
  }
  return path;
}

export { canCreateChild, canDelete, canRename, folderNameProblem } from "./folderRules.ts";
