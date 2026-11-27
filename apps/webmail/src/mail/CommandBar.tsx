import { useLingui } from "@lingui/react/macro";
import ArchiveOutlinedIcon from "@mui/icons-material/ArchiveOutlined";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import DriveFileMoveOutlinedIcon from "@mui/icons-material/DriveFileMoveOutlined";
import FlagIcon from "@mui/icons-material/Flag";
import OutlinedFlagIcon from "@mui/icons-material/OutlinedFlag";
import MarkEmailReadOutlinedIcon from "@mui/icons-material/MarkEmailReadOutlined";
import MarkEmailUnreadOutlinedIcon from "@mui/icons-material/MarkEmailUnreadOutlined";
import ReplyAllOutlinedIcon from "@mui/icons-material/ReplyAllOutlined";
import ReplyOutlinedIcon from "@mui/icons-material/ReplyOutlined";
import ShortcutOutlinedIcon from "@mui/icons-material/ShortcutOutlined";
import ViewQuiltOutlinedIcon from "@mui/icons-material/ViewQuiltOutlined";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import ListItemText from "@mui/material/ListItemText";
import CheckIcon from "@mui/icons-material/Check";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import { useTheme } from "@mui/material/styles";
import { useId, useState, type ReactNode } from "react";
import { ComingSoonButton } from "../shell/ComingSoon.tsx";
import { updateSettings, useSettings, type ReadingPane } from "../settings.ts";
import type { ListEmail } from "./store.ts";

function Command({ label, icon, onClick, iconOnly, pressed }: { label: string; icon: ReactNode; onClick: () => void; iconOnly: boolean; pressed?: boolean }) {
  return iconOnly ? (
    <Tooltip title={label}>
      <IconButton aria-label={label} onClick={onClick} aria-pressed={pressed}>
        {icon}
      </IconButton>
    </Tooltip>
  ) : (
    <Button color="inherit" startIcon={icon} onClick={onClick} aria-pressed={pressed} sx={{ color: "text.primary", flexShrink: 0 }}>
      {label}
    </Button>
  );
}

/** The contextual command bar above the list and the reading pane. */
export function CommandBar({
  email,
  onToggleRead,
  onToggleFlag,
  onBack,
  compact,
  narrow = false,
}: {
  email: ListEmail | undefined;
  onToggleRead: () => void;
  onToggleFlag: () => void;
  /** Shown when a message fills the view (reading pane off, or narrow screens). */
  onBack?: () => void;
  compact: boolean;
  /** Phone layout: rarely used and unavailable commands go into a menu. */
  narrow?: boolean;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const { readingPane } = useSettings();
  const [viewAnchor, setViewAnchor] = useState<HTMLElement | null>(null);
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const viewMenuId = useId();
  const moreMenuId = useId();
  // Arrows that point "back" or "forward" mirror in right-to-left layouts.
  const rtl = theme.direction === "rtl";
  const later: [string, ReactNode][] = [
    [t`Delete`, <DeleteOutlineIcon key="delete" />],
    [t`Archive`, <ArchiveOutlinedIcon key="archive" />],
    [t`Move`, <DriveFileMoveOutlinedIcon key="move" />],
    [t`Reply`, <ReplyOutlinedIcon key="reply" sx={rtl ? { transform: "scaleX(-1)" } : undefined} />],
    [t`Reply all`, <ReplyAllOutlinedIcon key="reply-all" sx={rtl ? { transform: "scaleX(-1)" } : undefined} />],
    [t`Forward`, <ShortcutOutlinedIcon key="forward" sx={rtl ? { transform: "scaleX(-1)" } : undefined} />],
  ];
  const unread = email ? !email.keywords.$seen : false;
  const flagged = email ? Boolean(email.keywords.$flagged) : false;
  const BackIcon = theme.direction === "rtl" ? ArrowForwardIcon : ArrowBackIcon;
  const panes: [ReadingPane, string][] = [
    ["right", t`Reading pane on the right`],
    ["bottom", t`Reading pane at the bottom`],
    ["off", t`Reading pane off`],
  ];

  return (
    <Box
      role="toolbar"
      aria-label={t`Message commands`}
      sx={{ display: "flex", alignItems: "center", gap: 0.5, px: 1, minHeight: 52, flexShrink: 0, overflowX: "auto", scrollbarWidth: "none" }}
    >
      {onBack && (
        <>
          <Tooltip title={t`Back`}>
            <IconButton aria-label={t`Back`} onClick={onBack}>
              <BackIcon />
            </IconButton>
          </Tooltip>
          <Divider orientation="vertical" flexItem sx={{ my: 1.5, mx: 0.5 }} />
        </>
      )}
      {!narrow &&
        later.map(([label, icon], index) => (
          <Box key={label} sx={{ display: "contents" }}>
            {index === 3 && <Divider orientation="vertical" flexItem sx={{ my: 1.5, mx: 0.5 }} />}
            <ComingSoonButton label={label} icon={icon} iconOnly={compact || index >= 4} />
          </Box>
        ))}
      {email && (
        <>
          {!narrow && <Divider orientation="vertical" flexItem sx={{ my: 1.5, mx: 0.5 }} />}
          <Command
            label={unread ? t`Mark as read` : t`Mark as unread`}
            icon={unread ? <MarkEmailReadOutlinedIcon /> : <MarkEmailUnreadOutlinedIcon />}
            onClick={onToggleRead}
            iconOnly={compact}
          />
          <Command
            label={flagged ? t`Unflag` : t`Flag`}
            icon={flagged ? <FlagIcon sx={{ color: theme.m3.error }} /> : <OutlinedFlagIcon />}
            onClick={onToggleFlag}
            iconOnly={compact}
            pressed={flagged}
          />
        </>
      )}
      <Box sx={{ flex: 1 }} />
      {narrow ? (
        <>
          <Tooltip title={t`More actions`}>
            <IconButton
              aria-label={t`More actions`}
              aria-haspopup="menu"
              aria-controls={moreAnchor ? moreMenuId : undefined}
              onClick={(event) => setMoreAnchor(event.currentTarget)}
            >
              <MoreVertIcon />
            </IconButton>
          </Tooltip>
          <Menu id={moreMenuId} anchorEl={moreAnchor} open={Boolean(moreAnchor)} onClose={() => setMoreAnchor(null)}>
            {later.map(([label, icon]) => (
              <MenuItem key={label} disabled>
                <ListItemIcon>{icon}</ListItemIcon>
                <ListItemText primary={label} secondary={t`Coming soon`} />
              </MenuItem>
            ))}
          </Menu>
        </>
      ) : (
        <Tooltip title={t`Layout`}>
          <IconButton
            aria-label={t`Layout`}
            aria-haspopup="menu"
            aria-controls={viewAnchor ? viewMenuId : undefined}
            onClick={(event) => setViewAnchor(event.currentTarget)}
          >
            <ViewQuiltOutlinedIcon />
          </IconButton>
        </Tooltip>
      )}
      <Menu id={viewMenuId} anchorEl={viewAnchor} open={Boolean(viewAnchor)} onClose={() => setViewAnchor(null)}>
        {panes.map(([value, label]) => (
          <MenuItem
            key={value}
            selected={value === readingPane}
            onClick={() => {
              updateSettings({ readingPane: value });
              setViewAnchor(null);
            }}
          >
            <ListItemIcon>{value === readingPane ? <CheckIcon fontSize="small" /> : null}</ListItemIcon>
            {label}
          </MenuItem>
        ))}
      </Menu>
    </Box>
  );
}
