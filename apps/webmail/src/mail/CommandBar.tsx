import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import CheckIcon from "@mui/icons-material/Check";
import CloseIcon from "@mui/icons-material/Close";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import ViewQuiltOutlinedIcon from "@mui/icons-material/ViewQuiltOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { Id, Mailbox } from "@rustpost/jmap-client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { updateSettings, useSettings, type ReadingPane } from "../settings/store.ts";
import { useMessageCommands, type MessageCommand } from "./MessageMenu.tsx";
import type { MailStore } from "./store.ts";

function Command({
  label,
  icon,
  onClick,
  iconOnly,
  disabled,
  shortcut,
  danger,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  iconOnly: boolean;
  disabled?: boolean;
  shortcut?: string;
  danger?: boolean;
}) {
  const title = shortcut ? `${label} (${shortcut})` : label;
  return iconOnly ? (
    <Tooltip title={title}>
      <span>
        <IconButton aria-label={label} onClick={onClick} disabled={disabled} sx={danger ? { color: "error.main" } : undefined}>
          {icon}
        </IconButton>
      </span>
    </Tooltip>
  ) : (
    <Tooltip title={shortcut ? title : ""}>
      <span>
        <Button
          color="inherit"
          startIcon={icon}
          onClick={onClick}
          disabled={disabled}
          sx={{ color: danger ? "error.main" : "text.primary", flexShrink: 0, whiteSpace: "nowrap" }}
        >
          {label}
        </Button>
      </span>
    </Tooltip>
  );
}

const separator = <Divider orientation="vertical" flexItem sx={{ my: 1.5, mx: 0.5 }} />;

/** The contextual command bar above the list and the reading pane. */
export function CommandBar({
  store,
  mailbox,
  ids,
  selectionCount,
  onClearSelection,
  onBack,
  compact,
  narrow = false,
}: {
  store: MailStore;
  mailbox: Mailbox | undefined;
  /** What the commands act on (the selection, or the open message). */
  ids: Id[];
  selectionCount: number;
  onClearSelection: () => void;
  /** Shown when a message fills the view (reading pane off, or narrow screens). */
  onBack?: () => void;
  compact: boolean;
  /** Phone layout: secondary commands go into a menu. */
  narrow?: boolean;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const { readingPane } = useSettings();
  const [viewAnchor, setViewAnchor] = useState<HTMLElement | null>(null);
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const viewMenuId = useId();
  const moreMenuId = useId();
  const { primary, respond, state } = useMessageCommands(store, mailbox, ids);
  const bar = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // Labels give way to icons when they do not fit (long languages, narrow
  // windows). The decision holds for one set of commands and one bar width;
  // a different selection or folder, or a wider bar, tries labels again.
  const layoutKey = `${ids.length > 0}-${mailbox?.id}-${selectionCount > 1}-${t`Delete`}`;
  const keyRef = useRef(layoutKey);
  const [squeezed, setSqueezed] = useState<{ key: string; width: number } | null>(null);
  useEffect(() => {
    keyRef.current = layoutKey;
  }, [layoutKey]);
  useEffect(() => {
    const element = bar.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth;
      const overflowing = element.scrollWidth > width + 1;
      setSqueezed((current) => {
        const active = current && current.key === keyRef.current ? current : null;
        if (!active) return overflowing ? { key: keyRef.current, width } : null;
        return width > active.width + 160 ? null : active;
      });
    });
    observer.observe(element);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, []);
  const iconsOnly = compact || squeezed?.key === layoutKey;
  const none = ids.length === 0;
  const BackIcon = theme.direction === "rtl" ? ArrowForwardIcon : ArrowBackIcon;
  const panes: [ReadingPane, string][] = [
    ["right", t`Reading pane on the right`],
    ["bottom", t`Reading pane at the bottom`],
    ["off", t`Reading pane off`],
  ];

  const render = (commands: MessageCommand[], iconOnly: boolean) =>
    commands.map((command) => (
      <Command
        key={command.key}
        label={command.label}
        icon={command.icon}
        onClick={command.onClick}
        iconOnly={iconOnly}
        disabled={none}
        shortcut={command.shortcut}
        danger={command.danger}
      />
    ));

  // On phones the folder actions stay visible; the rest go into "More".
  const overflow = narrow ? [...respond, ...state] : [];

  return (
    <Box
      ref={bar}
      role="toolbar"
      aria-label={t`Message commands`}
      sx={{ display: "flex", alignItems: "center", gap: 0.5, px: 1, minHeight: 52, flexShrink: 0, overflowX: "auto", scrollbarWidth: "none" }}
    >
      <Box ref={content} sx={{ display: "flex", alignItems: "center", gap: 0.5, flexShrink: 0 }}>
      {onBack && (
        <>
          <Tooltip title={t`Back`}>
            <IconButton aria-label={t`Back`} onClick={onBack}>
              <BackIcon />
            </IconButton>
          </Tooltip>
          {separator}
        </>
      )}
      {selectionCount > 1 && (
        <>
          <Tooltip title={t`Clear selection`}>
            <IconButton aria-label={t`Clear selection`} onClick={onClearSelection}>
              <CloseIcon />
            </IconButton>
          </Tooltip>
          <Typography role="status" sx={{ fontWeight: 700, fontSize: 14, px: 0.5, whiteSpace: "nowrap" }}>
            {plural(selectionCount, { one: "# selected", other: "# selected" })}
          </Typography>
          {separator}
        </>
      )}
      {render(primary, iconsOnly)}
      {!narrow && respond.length > 0 && (
        <>
          {separator}
          {render(respond, iconsOnly || respond.length > 1)}
        </>
      )}
      {!narrow && !none && (
        <>
          {separator}
          {render(state, iconsOnly)}
        </>
      )}
      </Box>
      <Box sx={{ flex: 1 }} />
      {narrow ? (
        overflow.length > 0 && (
          <>
            <Tooltip title={t`More actions`}>
              <IconButton
                aria-label={t`More actions`}
                aria-haspopup="menu"
                aria-controls={moreAnchor ? moreMenuId : undefined}
                onClick={(event) => setMoreAnchor(event.currentTarget)}
                disabled={none}
              >
                <MoreVertIcon />
              </IconButton>
            </Tooltip>
            <Menu id={moreMenuId} anchorEl={moreAnchor} open={Boolean(moreAnchor)} onClose={() => setMoreAnchor(null)}>
              {overflow.map((command) => (
                <MenuItem
                  key={command.key}
                  onClick={() => {
                    setMoreAnchor(null);
                    command.onClick();
                  }}
                >
                  <ListItemIcon>{command.icon}</ListItemIcon>
                  <ListItemText primary={command.label} />
                </MenuItem>
              ))}
            </Menu>
          </>
        )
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
