import { useLingui } from "@lingui/react/macro";
import ArchiveOutlinedIcon from "@mui/icons-material/ArchiveOutlined";
import DeleteForeverOutlinedIcon from "@mui/icons-material/DeleteForeverOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import DriveFileMoveOutlinedIcon from "@mui/icons-material/DriveFileMoveOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import FlagIcon from "@mui/icons-material/Flag";
import MarkEmailReadOutlinedIcon from "@mui/icons-material/MarkEmailReadOutlined";
import MarkEmailUnreadOutlinedIcon from "@mui/icons-material/MarkEmailUnreadOutlined";
import OutlinedFlagIcon from "@mui/icons-material/OutlinedFlag";
import ReplyAllOutlinedIcon from "@mui/icons-material/ReplyAllOutlined";
import ReplyOutlinedIcon from "@mui/icons-material/ReplyOutlined";
import RuleOutlinedIcon from "@mui/icons-material/RuleOutlined";
import ReportGmailerrorredOutlinedIcon from "@mui/icons-material/ReportGmailerrorredOutlined";
import ShortcutOutlinedIcon from "@mui/icons-material/ShortcutOutlined";
import ThumbUpOffAltOutlinedIcon from "@mui/icons-material/ThumbUpOffAltOutlined";
import Divider from "@mui/material/Divider";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { accountCapability, hasAccountCapability, RUSTPOST_SIEVE_CAPABILITY, SIEVE_CAPABILITY, type Id, type Mailbox, type RustPostSieveCapability } from "@rustpost/jmap-client";
import type { ReactNode } from "react";
import { useCompose } from "../compose/context.ts";
import { useJmapSession } from "../settings/session.ts";
import { useMailActions } from "./actions.tsx";
import { SHORTCUT_KEYS } from "./shortcuts.ts";
import { useMailState, type MailStore } from "./store.ts";

export interface MenuPosition {
  top: number;
  left: number;
}

export interface MessageCommand {
  key: string;
  label: string;
  icon: ReactNode;
  shortcut?: string;
  onClick: () => void;
  divider?: boolean;
  danger?: boolean;
}

/**
 * The commands that apply to some messages in a folder, shared by the
 * context menu and the command bar so both always agree.
 */
export function useMessageCommands(
  store: MailStore,
  mailbox: Mailbox | undefined,
  ids: Id[],
): { primary: MessageCommand[]; respond: MessageCommand[]; state: MessageCommand[] } {
  const { t } = useLingui();
  const theme = useTheme();
  const actions = useMailActions();
  const compose = useCompose();
  const session = useJmapSession();
  const filters = session !== null && hasAccountCapability(session, SIEVE_CAPABILITY) && !accountCapability<RustPostSieveCapability>(session, RUSTPOST_SIEVE_CAPABILITY)?.suspended;
  const mirror = theme.direction === "rtl" ? { transform: "scaleX(-1)" } : undefined;
  const emails = store.getState().emails;
  const role = mailbox?.role ?? null;
  const single = ids.length === 1 ? ids[0]! : null;
  // An assistant's note takes no replies: its sender is nobody's address.
  const note = useMailState(store, (state) => single !== null && state.notes[single] !== undefined);
  const anyUnread = ids.some((id) => !emails[id]?.keywords.$seen);
  const anyUnflagged = ids.some((id) => !emails[id]?.keywords.$flagged);

  const primary: MessageCommand[] = [
    role === "trash"
      ? { key: "destroy", label: t`Delete permanently`, icon: <DeleteForeverOutlinedIcon />, shortcut: SHORTCUT_KEYS.delete, onClick: () => actions.remove(ids), danger: true }
      : { key: "delete", label: t`Delete`, icon: <DeleteOutlineIcon />, shortcut: SHORTCUT_KEYS.delete, onClick: () => actions.remove(ids) },
    ...(role !== "archive" && store.mailboxByRole("archive")
      ? [{ key: "archive", label: t`Archive`, icon: <ArchiveOutlinedIcon />, shortcut: SHORTCUT_KEYS.archive, onClick: () => actions.archive(ids) }]
      : []),
    { key: "move", label: t`Move to…`, icon: <DriveFileMoveOutlinedIcon />, shortcut: SHORTCUT_KEYS.move, onClick: () => actions.pickMoveTarget(ids) },
    ...(store.mailboxByRole("junk")
      ? [
          role === "junk"
            ? { key: "notJunk", label: t`Not junk`, icon: <ThumbUpOffAltOutlinedIcon />, onClick: () => actions.notJunk(ids) }
            : { key: "junk", label: t`Junk`, icon: <ReportGmailerrorredOutlinedIcon />, shortcut: SHORTCUT_KEYS.junk, onClick: () => actions.junk(ids) },
        ]
      : []),
  ];

  const respond: MessageCommand[] = !single
    ? []
    : role === "drafts"
      ? [{ key: "edit", label: t`Edit draft`, icon: <EditOutlinedIcon />, onClick: () => compose.editDraft(single) }]
      : [
          ...(note
            ? []
            : [
                { key: "reply", label: t`Reply`, icon: <ReplyOutlinedIcon sx={mirror} />, shortcut: SHORTCUT_KEYS.reply, onClick: () => compose.reply(single, false) },
                { key: "replyAll", label: t`Reply all`, icon: <ReplyAllOutlinedIcon sx={mirror} />, shortcut: SHORTCUT_KEYS.replyAll, onClick: () => compose.reply(single, true) },
              ]),
          { key: "forward", label: t`Forward`, icon: <ShortcutOutlinedIcon sx={mirror} />, shortcut: SHORTCUT_KEYS.forward, onClick: () => compose.forward(single) },
        ];

  const state: MessageCommand[] = [
    anyUnread
      ? { key: "read", label: t`Mark as read`, icon: <MarkEmailReadOutlinedIcon />, shortcut: SHORTCUT_KEYS.markRead, onClick: () => actions.setRead(ids, true) }
      : { key: "unread", label: t`Mark as unread`, icon: <MarkEmailUnreadOutlinedIcon />, shortcut: SHORTCUT_KEYS.markUnread, onClick: () => actions.setRead(ids, false) },
    anyUnflagged
      ? { key: "flag", label: t`Flag`, icon: <OutlinedFlagIcon />, shortcut: SHORTCUT_KEYS.toggleFlag, onClick: () => actions.setFlag(ids, true) }
      : { key: "unflag", label: t`Unflag`, icon: <FlagIcon sx={{ color: theme.m3.error }} />, shortcut: SHORTCUT_KEYS.toggleFlag, onClick: () => actions.setFlag(ids, false) },
    ...(single && filters && role !== "drafts"
      ? [{ key: "createRule", label: t`Create rule…`, icon: <RuleOutlinedIcon />, onClick: () => actions.createRule(single) }]
      : []),
  ];

  return { primary, respond, state };
}

/** Right-click (or Shift+F10) menu of the message list. */
export function MessageMenu({
  store,
  position,
  mailbox,
  expand,
  onClose,
}: {
  store: MailStore;
  /** Where it opens, and for which rows: those selected then, whatever is selected since. */
  position: (MenuPosition & { ids: Id[] }) | null;
  mailbox: Mailbox | undefined;
  expand: (ids: Id[]) => Id[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const ids = expand(position?.ids ?? []);
  const { primary, respond, state } = useMessageCommands(store, mailbox, ids);
  const groups = [respond, state, primary].filter((group) => group.length > 0);

  return (
    <Menu
      open={Boolean(position) && ids.length > 0}
      onClose={onClose}
      anchorReference="anchorPosition"
      anchorPosition={position ?? undefined}
      slotProps={{ list: { "aria-label": t`Message actions`, dense: true } }}
    >
      {groups.flatMap((group, index) => [
        ...(index > 0 ? [<Divider key={`divider-${index}`} />] : []),
        ...group.map((command) => (
          <MenuItem
            key={command.key}
            onClick={() => {
              onClose();
              command.onClick();
            }}
            sx={command.danger ? { color: "error.main" } : undefined}
          >
            <ListItemIcon sx={command.danger ? { color: "error.main" } : undefined}>{command.icon}</ListItemIcon>
            <ListItemText>{command.label}</ListItemText>
            {command.shortcut && (
              <Typography variant="body2" color="text.secondary" sx={{ marginInlineStart: 3 }} dir="ltr">
                {command.shortcut}
              </Typography>
            )}
          </MenuItem>
        )),
      ])}
    </Menu>
  );
}
