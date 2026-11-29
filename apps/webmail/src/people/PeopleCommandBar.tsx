import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import DownloadOutlinedIcon from "@mui/icons-material/DownloadOutlined";
import DriveFileMoveOutlinedIcon from "@mui/icons-material/DriveFileMoveOutlined";
import GroupAddOutlinedIcon from "@mui/icons-material/GroupAddOutlined";
import GroupsOutlinedIcon from "@mui/icons-material/GroupsOutlined";
import MailOutlineIcon from "@mui/icons-material/MailOutlined";
import MenuIcon from "@mui/icons-material/Menu";
import PersonAddOutlinedIcon from "@mui/icons-material/PersonAddOutlined";
import UploadOutlinedIcon from "@mui/icons-material/UploadOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import type { MouseEvent, ReactNode } from "react";
import { PEOPLE_KEYS } from "./shortcuts.ts";

/**
 * New contact (primary), New group, Import, Export; with a selection:
 * Email, Add to group, Move to, Delete (contacts.md 7.1).
 */
export function PeopleCommandBar({
  narrow,
  writable,
  canImport,
  canExport,
  selectionCount,
  onMenu,
  onNew,
  onNewGroup,
  onImport,
  onExport,
  onEmail,
  onAddToGroup,
  onMove,
  onDelete,
  onClear,
}: {
  narrow: boolean;
  writable: boolean;
  canImport: boolean;
  /** The directory is never exported whole (section 8). */
  canExport: boolean;
  selectionCount: number;
  onMenu?: () => void;
  onNew: () => void;
  onNewGroup: () => void;
  onImport: () => void;
  onExport: () => void;
  onEmail: () => void;
  onAddToGroup: (anchor: HTMLElement) => void;
  onMove: (anchor: HTMLElement) => void;
  onDelete: () => void;
  onClear: () => void;
}) {
  const { t } = useLingui();
  const c = useTheme().m3;
  const command = (label: string, icon: ReactNode, onClick: (event: MouseEvent<HTMLElement>) => void, keys?: string) =>
    narrow ? (
      <Tooltip key={label} title={label}>
        <IconButton aria-label={label} onClick={onClick}>
          {icon}
        </IconButton>
      </Tooltip>
    ) : (
      <Tooltip key={label} title={keys ? `${label} (${keys})` : ""}>
        <Button color="inherit" startIcon={icon} onClick={onClick} sx={{ color: "text.primary", flexShrink: 0 }}>
          {label}
        </Button>
      </Tooltip>
    );
  const selecting = selectionCount > 0;
  return (
    <Box role="toolbar" aria-label={t`People commands`} sx={{ display: "flex", alignItems: "center", gap: 0.5, px: 1, minHeight: 52, flexShrink: 0, overflowX: "auto", scrollbarWidth: "none" }}>
      {narrow && onMenu && !selecting && (
        <IconButton aria-label={t`Address books`} onClick={onMenu} edge="start">
          <MenuIcon />
        </IconButton>
      )}
      {selecting ? (
        <>
          <Tooltip title={t`Clear selection`}>
            <IconButton aria-label={t`Clear selection`} onClick={onClear}>
              <CloseIcon />
            </IconButton>
          </Tooltip>
          <Typography role="status" sx={{ fontWeight: 600, px: 1, flexShrink: 0 }}>
            {plural(selectionCount, { one: "# selected", other: "# selected" })}
          </Typography>
          <Divider orientation="vertical" flexItem sx={{ my: 1.5, mx: 0.5 }} />
          {command(t`Email`, <MailOutlineIcon />, onEmail, PEOPLE_KEYS.message)}
          {writable && command(t`Add to group`, <GroupAddOutlinedIcon />, (event) => onAddToGroup(event.currentTarget))}
          {writable && command(t`Move to`, <DriveFileMoveOutlinedIcon />, (event) => onMove(event.currentTarget))}
          {command(t`Export`, <DownloadOutlinedIcon />, onExport)}
          {writable && command(t`Delete`, <DeleteOutlineIcon />, onDelete, PEOPLE_KEYS.delete)}
        </>
      ) : (
        <>
          {!narrow && writable && (
            <>
              <Button
                variant="contained"
                startIcon={<PersonAddOutlinedIcon />}
                onClick={onNew}
                sx={{ flexShrink: 0, backgroundColor: c.primaryContainer, color: c.onPrimaryContainer, boxShadow: "none", "&:hover": { backgroundColor: alpha(c.primaryContainer, 0.85), boxShadow: "none" } }}
              >
                {t`New contact`}
              </Button>
              <Divider orientation="vertical" flexItem sx={{ my: 1.5, mx: 0.5 }} />
            </>
          )}
          {writable && command(t`New group`, <GroupsOutlinedIcon />, onNewGroup, PEOPLE_KEYS.newGroup)}
          {canImport && command(t`Import`, <UploadOutlinedIcon />, onImport)}
          {canExport && command(t`Export`, <DownloadOutlinedIcon />, onExport)}
        </>
      )}
    </Box>
  );
}
