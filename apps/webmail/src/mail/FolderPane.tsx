import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import CreateNewFolderOutlinedIcon from "@mui/icons-material/CreateNewFolderOutlined";
import DeleteForeverOutlinedIcon from "@mui/icons-material/DeleteForeverOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import DoneAllIcon from "@mui/icons-material/DoneAll";
import DriveFileMoveOutlinedIcon from "@mui/icons-material/DriveFileMoveOutlined";
import DriveFileRenameOutlineIcon from "@mui/icons-material/DriveFileRenameOutline";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Skeleton from "@mui/material/Skeleton";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import type { Id, Mailbox } from "@rustpost/jmap-client";
import { useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useSession } from "../auth/session.tsx";
import { intlLocale, useLocale } from "../i18n/i18n.tsx";
import { updateSettings, useSettings } from "../settings/store.ts";
import { useMailActions } from "./actions.tsx";
import { draggedEmails, draggedMailbox, endDrag, startMailboxDrag } from "./dnd.ts";
import { canCreateChild, canDelete, canRename, folderBadge, folderIcon, folderTree, subtreeIds, visibleFolders, type FolderNode } from "./folders.tsx";
import { acceptsMessages } from "./notes.ts";
import { formatCount } from "./format.ts";
import { SHORTCUT_KEYS } from "./shortcuts.ts";
import type { LoadStatus } from "./store.ts";

interface MenuEntry {
  key: string;
  label: string;
  icon: ReactNode;
  onClick: () => void;
  disabled: boolean;
  divider?: boolean;
  hint?: string;
}

interface MenuState {
  mailbox: Mailbox;
  top: number;
  left: number;
}

const ROOT_TARGET = "__root__";

export function FolderPane({
  mailboxes,
  status,
  selectedId,
  folderName,
  onSelect,
  onCompose,
}: {
  mailboxes: Mailbox[];
  status: LoadStatus;
  selectedId: string | null;
  folderName: (mailbox: Mailbox) => string;
  onSelect: (id: string) => void;
  onCompose: () => void;
}) {
  const { t } = useLingui();
  const { me } = useSession();
  const { locale } = useLocale();
  const theme = useTheme();
  const c = theme.m3;
  const compact = theme.density === "compact";
  const settings = useSettings();
  const actions = useMailActions();
  const tree = useRef<HTMLUListElement>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const collapsed = useMemo(() => new Set(settings.collapsedFolders), [settings.collapsedFolders]);
  const nodes = useMemo(() => visibleFolders(folderTree(mailboxes, locale), collapsed), [mailboxes, locale, collapsed]);
  const byId = useMemo(() => new Map(mailboxes.map((mailbox) => [mailbox.id, mailbox])), [mailboxes]);

  const setCollapsed = (id: Id, value: boolean) => {
    const next = new Set(collapsed);
    if (value) next.add(id);
    else next.delete(id);
    updateSettings({ collapsedFolders: [...next] });
  };

  const openMenuFor = (mailbox: Mailbox, element: HTMLElement | null, event?: MouseEvent) => {
    if (event) {
      event.preventDefault();
      setMenu({ mailbox, top: event.clientY, left: event.clientX });
      return;
    }
    const rect = element?.getBoundingClientRect();
    if (rect) setMenu({ mailbox, top: rect.bottom - 8, left: theme.direction === "rtl" ? rect.right - 32 : rect.left + 32 });
  };

  // Roving focus: only the selected folder is in the tab order.
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const items = [...(tree.current?.querySelectorAll<HTMLElement>("[role=treeitem]") ?? [])];
    const current = items.indexOf(document.activeElement as HTMLElement);
    const item = items[current];
    const id = item?.dataset.mailboxId;
    const node = nodes.find((candidate) => candidate.mailbox.id === id);
    const rtl = theme.direction === "rtl";
    const expandKey = rtl ? "ArrowLeft" : "ArrowRight";
    const collapseKey = rtl ? "ArrowRight" : "ArrowLeft";
    let next = -1;
    if (event.key === "ArrowDown") next = Math.min(items.length - 1, current + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, current - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else if (event.key === expandKey && node) {
      if (node.children.length > 0 && collapsed.has(node.mailbox.id)) setCollapsed(node.mailbox.id, false);
      else if (node.children.length > 0) next = current + 1;
      else return;
    } else if (event.key === collapseKey && node) {
      if (node.children.length > 0 && !collapsed.has(node.mailbox.id)) setCollapsed(node.mailbox.id, true);
      else if (node.mailbox.parentId) next = items.findIndex((candidate) => candidate.dataset.mailboxId === node.mailbox.parentId);
      else return;
    } else if ((event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) && node) {
      event.preventDefault();
      openMenuFor(node.mailbox, item ?? null);
      return;
    } else if (event.key === "F2" && node && canRename(node.mailbox)) {
      event.preventDefault();
      actions.renameFolder(node.mailbox);
      return;
    } else if (event.key === "Delete" && node && canDelete(node.mailbox)) {
      event.preventDefault();
      actions.deleteFolder(node.mailbox);
      return;
    } else if (event.key === "Enter" || event.key === " ") {
      if (id) {
        event.preventDefault();
        onSelect(id);
      }
      return;
    } else return;
    event.preventDefault();
    if (next >= 0) items[next]?.focus();
  };

  // Dropping messages moves them; dropping a folder nests it. The notes folder takes neither.
  const dropAllowed = (event: DragEvent, target: Mailbox | null): boolean => {
    const emails = draggedEmails(event);
    if (emails) return target !== null && target.id !== selectedId && acceptsMessages(target);
    const folder = draggedMailbox(event);
    if (folder === null) return false;
    const moving = byId.get(folder);
    if (!moving) return false;
    if (!target) return moving.parentId !== null;
    return canCreateChild(target) && target.id !== moving.parentId && !subtreeIds(mailboxes, folder).has(target.id);
  };

  const onDragOver = (event: DragEvent, target: Mailbox | null) => {
    if (!dropAllowed(event, target)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    setDropTarget(target?.id ?? ROOT_TARGET);
  };

  const onDrop = (event: DragEvent, target: Mailbox | null) => {
    if (!dropAllowed(event, target)) return;
    event.preventDefault();
    event.stopPropagation();
    setDropTarget(null);
    const emails = draggedEmails(event);
    const folder = draggedMailbox(event);
    endDrag();
    if (emails && target) actions.moveTo(emails, target.id);
    else if (folder) actions.moveFolderTo(folder, target?.id ?? null);
  };

  const renderNode = (node: FolderNode) => {
    const { mailbox, depth } = node;
    const selected = mailbox.id === selectedId;
    const Icon = folderIcon(mailbox);
    const badge = folderBadge(mailbox);
    const name = folderName(mailbox);
    const hasChildren = node.children.length > 0;
    const isCollapsed = collapsed.has(mailbox.id);
    const unreadText =
      mailbox.role === "drafts"
        ? plural(badge, { one: "# draft", other: "# drafts" })
        : plural(badge, { one: "# unread message", other: "# unread messages" });
    const ExpandIcon = isCollapsed ? ChevronRightIcon : ExpandMoreIcon;
    const isDrop = dropTarget === mailbox.id;
    return (
      <Box
        component="li"
        key={mailbox.id}
        role="treeitem"
        aria-level={depth + 1}
        aria-selected={selected}
        aria-expanded={hasChildren ? !isCollapsed : undefined}
        aria-label={badge > 0 ? `${name}, ${unreadText}` : name}
        data-mailbox-id={mailbox.id}
        tabIndex={selected ? 0 : -1}
        draggable={canRename(mailbox)}
        onDragStart={(event) => {
          event.stopPropagation();
          startMailboxDrag(event, mailbox.id, name);
        }}
        onDragEnd={() => {
          endDrag();
          setDropTarget(null);
        }}
        onDragOver={(event) => onDragOver(event, mailbox)}
        onDragLeave={() => setDropTarget((current) => (current === mailbox.id ? null : current))}
        onDrop={(event) => onDrop(event, mailbox)}
        onClick={() => onSelect(mailbox.id)}
        onContextMenu={(event) => openMenuFor(mailbox, null, event)}
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          height: compact ? 34 : 40,
          paddingInlineStart: 0.5 + depth * 2,
          paddingInlineEnd: 2,
          mb: 0.25,
          borderRadius: 999,
          cursor: "pointer",
          backgroundColor: isDrop ? alpha(c.primary, 0.16) : selected ? c.secondaryContainer : "transparent",
          outline: isDrop ? `2px dashed ${c.primary}` : undefined,
          outlineOffset: -2,
          color: selected ? c.onSecondaryContainer : c.onSurfaceVariant,
          "&:hover": { backgroundColor: isDrop ? alpha(c.primary, 0.16) : selected ? c.secondaryContainer : alpha(c.onSurface, 0.08) },
          "&:focus-visible": { outline: `2px solid ${c.primary}`, outlineOffset: -2 },
        }}
      >
        <Box sx={{ width: 24, flexShrink: 0, display: "grid", placeItems: "center" }}>
          {hasChildren && (
            <IconButton
              size="small"
              tabIndex={-1}
              aria-label={isCollapsed ? t`Expand ${name}` : t`Collapse ${name}`}
              onClick={(event) => {
                event.stopPropagation();
                setCollapsed(mailbox.id, !isCollapsed);
              }}
              sx={{ p: 0.25 }}
            >
              <ExpandIcon fontSize="small" sx={isCollapsed && theme.direction === "rtl" ? { transform: "scaleX(-1)" } : undefined} />
            </IconButton>
          )}
        </Box>
        <Icon fontSize="small" sx={{ flexShrink: 0 }} />
        <Typography noWrap sx={{ flex: 1, fontSize: 14, fontWeight: selected || (badge > 0 && mailbox.role !== "drafts") ? 700 : 500, color: selected ? "inherit" : c.onSurface }}>
          {name}
        </Typography>
        {badge > 0 && (
          <Typography component="span" aria-hidden sx={{ fontSize: 12, fontWeight: 700, color: mailbox.role === "drafts" ? c.onSurfaceVariant : selected ? "inherit" : c.primary }}>
            {formatCount(badge, intlLocale(locale))}
          </Typography>
        )}
      </Box>
    );
  };

  const menuMailbox = menu?.mailbox;
  const closeMenu = () => setMenu(null);
  // The notes folder has no subfolders and keeps its place and name: those entries are left out, not disabled.
  const structural: MenuEntry[] = menuMailbox && !menuMailbox.isNotes
    ? [
        { key: "new", label: t`New subfolder`, icon: <CreateNewFolderOutlinedIcon fontSize="small" />, onClick: () => actions.newFolder(menuMailbox.id), disabled: !canCreateChild(menuMailbox) },
        { key: "rename", label: t`Rename`, icon: <DriveFileRenameOutlineIcon fontSize="small" />, onClick: () => actions.renameFolder(menuMailbox), disabled: !canRename(menuMailbox), hint: SHORTCUT_KEYS.rename },
        { key: "move", label: t`Move…`, icon: <DriveFileMoveOutlinedIcon fontSize="small" />, onClick: () => actions.pickFolderParent(menuMailbox), disabled: !canRename(menuMailbox) },
      ]
    : [];
  const menuItems: MenuEntry[] = menuMailbox
    ? [
        ...structural,
        { key: "read", label: t`Mark all as read`, icon: <DoneAllIcon fontSize="small" />, onClick: () => actions.markAllRead(menuMailbox), disabled: menuMailbox.unreadEmails === 0, divider: structural.length > 0 },
        ...(menuMailbox.role === "trash" || menuMailbox.role === "junk"
          ? [{ key: "empty", label: t`Empty folder`, icon: <DeleteForeverOutlinedIcon fontSize="small" />, onClick: () => actions.emptyFolder(menuMailbox), disabled: menuMailbox.totalEmails === 0 }]
          : []),
        { key: "delete", label: t`Delete folder`, icon: <DeleteOutlineIcon fontSize="small" />, onClick: () => actions.deleteFolder(menuMailbox), disabled: !canDelete(menuMailbox), divider: true, hint: t`Del` },
      ]
    : [];

  return (
    <Box component="nav" aria-label={t`Folders`} sx={{ height: "100%", display: "flex", flexDirection: "column", minWidth: 0 }}>
      <Box sx={{ px: 1.5, pt: 0.5, pb: 1.5 }}>
        <Button
          variant="contained"
          startIcon={<EditOutlinedIcon />}
          onClick={onCompose}
          sx={{
            height: 48,
            px: 2.5,
            borderRadius: 4,
            justifyContent: "flex-start",
            backgroundColor: c.primaryContainer,
            color: c.onPrimaryContainer,
            boxShadow: "none",
            "&:hover": { backgroundColor: alpha(c.primaryContainer, 0.85), boxShadow: "none" },
          }}
        >
          {t`New message`}
        </Button>
      </Box>
      <Box
        onDragOver={(event) => onDragOver(event, null)}
        onDragLeave={() => setDropTarget((current) => (current === ROOT_TARGET ? null : current))}
        onDrop={(event) => onDrop(event, null)}
        sx={{
          display: "flex",
          alignItems: "center",
          px: 3,
          paddingInlineEnd: 1.5,
          pb: 0.5,
          borderRadius: 2,
          outline: dropTarget === ROOT_TARGET ? `2px dashed ${c.primary}` : undefined,
        }}
      >
        <Typography variant="caption" component="h2" dir="ltr" noWrap sx={{ flex: 1, fontWeight: 700, color: c.onSurfaceVariant, textAlign: "start" }}>
          {me.username}
        </Typography>
        <Tooltip title={t`New folder`}>
          <IconButton size="small" aria-label={t`New folder`} onClick={() => actions.newFolder(null)}>
            <CreateNewFolderOutlinedIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>
      {status === "loading" ? (
        <Box sx={{ px: 1.5 }} role="status" aria-label={t`Loading folders`}>
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} variant="rounded" height={compact ? 32 : 40} sx={{ borderRadius: 999, mb: 0.5 }} />
          ))}
        </Box>
      ) : (
        <Box
          component="ul"
          role="tree"
          aria-label={t`Folders`}
          aria-description={t`Shift+F10 opens the folder menu`}
          ref={tree}
          onKeyDown={onKeyDown}
          sx={{ listStyle: "none", m: 0, px: 1.5, pb: 2, overflowY: "auto", flex: 1 }}
        >
          {nodes.map(renderNode)}
        </Box>
      )}
      <Menu
        open={Boolean(menu)}
        onClose={closeMenu}
        anchorReference="anchorPosition"
        anchorPosition={menu ? { top: menu.top, left: menu.left } : undefined}
        slotProps={{ list: { "aria-label": menuMailbox ? t`Actions for ${folderName(menuMailbox)}` : undefined, dense: true } }}
      >
        {menuItems.flatMap((item) => [
          ...(item.divider ? [<Divider key={`${item.key}-divider`} />] : []),
          <MenuItem
            key={item.key}
            disabled={item.disabled}
            onClick={() => {
              closeMenu();
              item.onClick();
            }}
          >
            <ListItemIcon>{item.icon}</ListItemIcon>
            <ListItemText>{item.label}</ListItemText>
            {item.hint && (
              <Typography variant="body2" color="text.secondary" sx={{ marginInlineStart: 3 }}>
                {item.hint}
              </Typography>
            )}
          </MenuItem>,
        ])}
      </Menu>
    </Box>
  );
}
