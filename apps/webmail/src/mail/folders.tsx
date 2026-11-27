import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import ArchiveOutlinedIcon from "@mui/icons-material/ArchiveOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import DraftsOutlinedIcon from "@mui/icons-material/DraftsOutlined";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import InboxOutlinedIcon from "@mui/icons-material/InboxOutlined";
import ReportGmailerrorredOutlinedIcon from "@mui/icons-material/ReportGmailerrorredOutlined";
import SendOutlinedIcon from "@mui/icons-material/SendOutlined";
import type { SvgIconComponent } from "@mui/icons-material";
import type { Mailbox, MailboxRole } from "@rustmail/jmap-client";

/** Special folders first, in the order people look for them. */
const ROLE_ORDER: MailboxRole[] = ["inbox", "drafts", "sent", "archive", "junk", "trash"];

export const ROLE_LABELS: Record<MailboxRole, MessageDescriptor> = {
  inbox: msg`Inbox`,
  drafts: msg`Drafts`,
  sent: msg`Sent`,
  archive: msg`Archive`,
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

export function folderIcon(mailbox: Pick<Mailbox, "role">): SvgIconComponent {
  return mailbox.role ? ROLE_ICONS[mailbox.role] : FolderOutlinedIcon;
}

export function sortMailboxes(mailboxes: Mailbox[], locale: string): Mailbox[] {
  const rank = (mailbox: Mailbox) => {
    const index = mailbox.role ? ROLE_ORDER.indexOf(mailbox.role) : -1;
    return index === -1 ? ROLE_ORDER.length : index;
  };
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  return [...mailboxes].sort(
    (a, b) => rank(a) - rank(b) || a.sortOrder - b.sortOrder || collator.compare(a.name, b.name),
  );
}

/** Drafts show how many there are; other folders show unread messages. */
export function folderBadge(mailbox: Mailbox): number {
  return mailbox.role === "drafts" ? mailbox.totalEmails : mailbox.unreadEmails;
}
