import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import AddIcon from "@mui/icons-material/Add";
import BusinessOutlinedIcon from "@mui/icons-material/BusinessOutlined";
import CheckBoxIcon from "@mui/icons-material/CheckBox";
import CheckBoxOutlineBlankIcon from "@mui/icons-material/CheckBoxOutlineBlank";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import DevicesOutlinedIcon from "@mui/icons-material/DevicesOutlined";
import DownloadOutlinedIcon from "@mui/icons-material/DownloadOutlined";
import DriveFileRenameOutlineIcon from "@mui/icons-material/DriveFileRenameOutline";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import GroupsOutlinedIcon from "@mui/icons-material/GroupsOutlined";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import PeopleOutlineIcon from "@mui/icons-material/PeopleOutlined";
import RemoveCircleOutlineIcon from "@mui/icons-material/RemoveCircleOutlined";
import ShareOutlinedIcon from "@mui/icons-material/ShareOutlined";
import StarOutlinedIcon from "@mui/icons-material/StarOutlined";
import UploadOutlinedIcon from "@mui/icons-material/UploadOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import Divider from "@mui/material/Divider";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import type { ContactCard } from "@rustpost/jmap-client";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { TREE } from "./format.ts";
import { memberCount } from "./names.ts";
import type { BookRef } from "./store.ts";

export type Selection = { kind: "all" } | { kind: "book"; key: string } | { kind: "directory" };
export type BookAction = "rename" | "share" | "export" | "import" | "default" | "delete" | "unsubscribe";

export function sameSelection(a: Selection, b: Selection): boolean {
  return a.kind === b.kind && (a.kind !== "book" || (b.kind === "book" && a.key === b.key));
}

interface Item {
  id: string;
  level: number;
  label: string;
  /** Group rows expand; leaf rows select. */
  group?: string;
  parent?: string;
  selection?: Selection;
  book?: BookRef;
  count?: number;
  icon?: ReactNode;
  description?: string;
}

/**
 * The address books as a tree (contacts.md 7.1 and 7.7): "My contacts" with
 * "All contacts" and the own books, one group per sharer, and the directory.
 * Space shows or hides a book in "All contacts" (`aria-checked`); Shift+F10
 * opens a book's menu. Focus moves with a roving `tabindex`.
 */
export function BookList({
  books,
  counts,
  hidden,
  selection,
  loading,
  canCreate,
  groups,
  groupId,
  onSelect,
  onToggle,
  onAction,
  onGroup,
  onNewBook,
  onConnect,
}: {
  books: BookRef[];
  counts: Record<string, number>;
  hidden: Set<string>;
  selection: Selection;
  loading: boolean;
  canCreate: boolean;
  groups: ContactCard[];
  groupId: string | null;
  onSelect: (selection: Selection) => void;
  onToggle: (book: BookRef) => void;
  onAction: (book: BookRef, action: BookAction) => void;
  onGroup: (group: ContactCard | null) => void;
  onNewBook: () => void;
  onConnect: () => void;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const treeId = useId();
  const menuId = useId();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [focused, setFocused] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ book: BookRef; anchor: HTMLElement } | null>(null);
  const tree = useRef<HTMLDivElement>(null);

  const own = books.filter((book) => book.kind === "own");
  const shared = books.filter((book) => book.kind === "shared" && book.book.isSubscribed);
  const directory = books.find((book) => book.kind === "directory");
  const allCount = own.filter((book) => !hidden.has(book.key)).reduce((sum, book) => sum + (counts[book.key] ?? 0), 0);

  const items: Item[] = [];
  items.push({ id: TREE.ownGroup, level: 1, label: t`My contacts`, group: TREE.own });
  if (!collapsed.has(TREE.own)) {
    items.push({ id: TREE.all, level: 2, label: t`All contacts`, parent: TREE.ownGroup, selection: { kind: "all" }, count: allCount, icon: <PeopleOutlineIcon fontSize="small" /> });
    for (const book of own) {
      const sharedWith = Object.keys(book.book.shareWith ?? {}).length;
      items.push({ id: TREE.book(book.key), level: 2, label: book.book.name, parent: TREE.ownGroup, selection: { kind: "book", key: book.key }, book, count: counts[book.key], description: [book.book.isDefault ? t`Default address book` : "", sharedWith ? t`Shared` : ""].filter(Boolean).join(", ") || undefined });
    }
  }
  const owners = [...new Set(shared.map((book) => book.accountId))];
  for (const accountId of owners) {
    const first = shared.find((book) => book.accountId === accountId)!;
    items.push({ id: TREE.group(accountId), level: 1, label: first.ownerName, group: accountId });
    if (collapsed.has(accountId)) continue;
    for (const book of shared.filter((candidate) => candidate.accountId === accountId)) {
      items.push({ id: TREE.book(book.key), level: 2, label: book.book.name, parent: TREE.group(accountId), selection: { kind: "book", key: book.key }, book, count: counts[book.key], description: book.book.myRights.mayWrite ? undefined : t`View only` });
    }
  }
  if (directory) items.push({ id: TREE.directory, level: 1, label: t`Directory`, selection: { kind: "directory" }, count: counts[directory.key], icon: <BusinessOutlinedIcon fontSize="small" /> });

  const selectedId = items.find((item) => item.selection && sameSelection(item.selection, selection))?.id ?? items[0]?.id;
  const current = focused && items.some((item) => item.id === focused) ? focused : selectedId;

  useEffect(() => {
    if (focused && tree.current?.contains(document.activeElement)) tree.current.querySelector<HTMLElement>(`[data-item="${CSS.escape(focused)}"]`)?.focus();
  }, [focused, items.length]);

  const toggleGroup = (group: string) =>
    setCollapsed((set) => {
      const next = new Set(set);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });

  const menuItems = (book: BookRef): { key: BookAction; label: string; icon: ReactNode; divider?: boolean }[] =>
    book.kind === "own"
      ? [
          { key: "rename", label: t`Rename`, icon: <DriveFileRenameOutlineIcon fontSize="small" /> },
          ...(book.book.myRights.mayShare ? [{ key: "share" as const, label: t`Share…`, icon: <ShareOutlinedIcon fontSize="small" /> }] : []),
          { key: "export", label: t`Export (.vcf)`, icon: <DownloadOutlinedIcon fontSize="small" /> },
          { key: "import", label: t`Import…`, icon: <UploadOutlinedIcon fontSize="small" /> },
          ...(!book.book.isDefault ? [{ key: "default" as const, label: t`Make default`, icon: <StarOutlinedIcon fontSize="small" /> }] : []),
          ...(book.book.myRights.mayDelete ? [{ key: "delete" as const, label: t`Delete address book`, icon: <DeleteOutlineIcon fontSize="small" />, divider: true }] : []),
        ]
      : [
          { key: "rename", label: t`Rename`, icon: <DriveFileRenameOutlineIcon fontSize="small" /> },
          { key: "export", label: t`Export (.vcf)`, icon: <DownloadOutlinedIcon fontSize="small" /> },
          ...(book.book.myRights.mayWrite ? [{ key: "import" as const, label: t`Import…`, icon: <UploadOutlinedIcon fontSize="small" /> }] : []),
          { key: "unsubscribe", label: t`Remove from list`, icon: <RemoveCircleOutlineIcon fontSize="small" />, divider: true },
        ];

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, item: Item) => {
    const index = items.findIndex((candidate) => candidate.id === item.id);
    const move = (next: number) => {
      const target = items[Math.max(0, Math.min(items.length - 1, next))];
      if (target) setFocused(target.id);
    };
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    switch (event.key) {
      case "ArrowDown":
        handled();
        move(index + 1);
        break;
      case "ArrowUp":
        handled();
        move(index - 1);
        break;
      case "Home":
        handled();
        move(0);
        break;
      case "End":
        handled();
        move(items.length - 1);
        break;
      case "ArrowRight":
      case "ArrowLeft": {
        handled();
        const forward = (event.key === "ArrowRight") === (theme.direction !== "rtl");
        if (item.group) {
          const open = !collapsed.has(item.group);
          if (forward && !open) toggleGroup(item.group);
          else if (forward && open) move(index + 1);
          else if (!forward && open) toggleGroup(item.group);
        } else if (!forward && item.parent) {
          setFocused(item.parent);
        }
        break;
      }
      case "Enter":
        handled();
        if (item.group) toggleGroup(item.group);
        else if (item.selection) onSelect(item.selection);
        break;
      case " ":
        handled();
        if (item.book && item.book.kind !== "directory") onToggle(item.book);
        else if (item.selection) onSelect(item.selection);
        break;
      case "F10":
      case "ContextMenu":
        if (event.key === "F10" && !event.shiftKey) return;
        handled();
        if (item.book) setMenu({ book: item.book, anchor: event.currentTarget });
        break;
    }
  };

  return (
    <Box sx={{ px: 1.5, pb: 2, display: "flex", flexDirection: "column" }}>
      {loading ? (
        <Box role="status" aria-label={t`Loading address books`}>
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} variant="rounded" height={32} sx={{ borderRadius: 999, mb: 0.5 }} />
          ))}
        </Box>
      ) : (
        <Box ref={tree} role="tree" aria-label={t`Address books`} id={treeId} sx={{ outline: "none" }}>
          {items.map((item) => {
            const selected = item.id === selectedId;
            const expanded = item.group ? !collapsed.has(item.group) : undefined;
            const visible = item.book && item.book.kind !== "directory" ? !hidden.has(item.book.key) : undefined;
            const count = item.count === undefined ? "" : String(item.count);
            const countText = item.count === undefined ? "" : plural(item.count, { one: "# contact", other: "# contacts" });
            const name = item.label;
            return (
              <ButtonBase
                key={item.id}
                component="div"
                role="treeitem"
                data-item={item.id}
                aria-level={item.level}
                aria-expanded={expanded}
                aria-selected={item.selection ? selected : undefined}
                aria-checked={visible}
                aria-label={[name, countText].filter(Boolean).join(", ")}
                aria-description={[item.description, item.book ? t`Space shows or hides it in All contacts; Shift+F10 opens its options` : ""].filter(Boolean).join(". ") || undefined}
                tabIndex={item.id === current ? 0 : -1}
                onFocus={() => setFocused(item.id)}
                onKeyDown={(event: KeyboardEvent<HTMLElement>) => onKeyDown(event, item)}
                onClick={() => (item.group ? toggleGroup(item.group) : item.selection && onSelect(item.selection))}
                onContextMenu={(event) => {
                  if (!item.book) return;
                  event.preventDefault();
                  setMenu({ book: item.book, anchor: event.currentTarget as HTMLElement });
                }}
                sx={{
                  display: "flex",
                  justifyContent: "flex-start",
                  alignItems: "center",
                  gap: 0.75,
                  width: "100%",
                  minHeight: item.group ? 32 : 40,
                  borderRadius: 999,
                  paddingInlineStart: item.level === 2 ? 1 : 0.5,
                  paddingInlineEnd: 0.5,
                  mt: item.group && item.id !== TREE.ownGroup ? 1 : 0,
                  backgroundColor: selected ? c.secondaryContainer : "transparent",
                  color: selected ? c.onSecondaryContainer : c.onSurface,
                  "&:hover": { backgroundColor: selected ? c.secondaryContainer : alpha(c.onSurface, 0.06) },
                  "&:focus-visible": { outline: `2px solid ${c.primary}`, outlineOffset: -2 },
                  "&:hover .book-menu": { opacity: 1 },
                }}
              >
                {item.group ? (
                  <>
                    <Box aria-hidden sx={{ display: "grid", placeItems: "center", color: c.onSurfaceVariant }}>
                      {expanded ? <ExpandMoreIcon fontSize="small" /> : <ChevronRightIcon fontSize="small" sx={theme.direction === "rtl" ? { transform: "scaleX(-1)" } : undefined} />}
                    </Box>
                    <Typography component="span" variant="caption" noWrap dir="auto" sx={{ flex: 1, fontWeight: 700, color: c.onSurfaceVariant }}>
                      {name}
                    </Typography>
                  </>
                ) : (
                  <>
                    <Box
                      aria-hidden
                      onClick={(event) => {
                        if (!item.book || item.book.kind === "directory") return;
                        event.stopPropagation();
                        onToggle(item.book);
                      }}
                      sx={{ display: "grid", placeItems: "center", width: 28, height: 28, color: visible === undefined ? c.onSurfaceVariant : c.primary, cursor: visible === undefined ? "inherit" : "pointer" }}
                    >
                      {visible === undefined ? item.icon : visible ? <CheckBoxIcon fontSize="small" /> : <CheckBoxOutlineBlankIcon fontSize="small" />}
                    </Box>
                    <Typography component="span" noWrap dir="auto" sx={{ flex: 1, fontSize: 14, fontWeight: selected ? 600 : 400 }}>
                      {name}
                    </Typography>
                    {item.book && Object.keys(item.book.book.shareWith ?? {}).length > 0 && <ShareOutlinedIcon aria-hidden sx={{ fontSize: 16, color: c.onSurfaceVariant }} />}
                    {item.book && item.book.kind === "shared" && !item.book.book.myRights.mayWrite && (
                      <Typography component="span" variant="caption" sx={{ color: c.onSurfaceVariant }}>
                        {t`View only`}
                      </Typography>
                    )}
                    <Typography component="span" variant="caption" aria-hidden sx={{ color: c.onSurfaceVariant, minWidth: 24, textAlign: "end" }}>
                      {count}
                    </Typography>
                    {item.book && (
                      <Box
                        aria-hidden
                        className="book-menu"
                        title={t`Options (Shift+F10)`}
                        onClick={(event) => {
                          event.stopPropagation();
                          setMenu({ book: item.book!, anchor: event.currentTarget as HTMLElement });
                        }}
                        sx={{ display: "grid", placeItems: "center", width: 28, height: 28, borderRadius: 999, opacity: { xs: 1, md: 0.5 }, cursor: "pointer", "&:hover": { backgroundColor: alpha(c.onSurface, 0.08) } }}
                      >
                        <MoreVertIcon fontSize="small" />
                      </Box>
                    )}
                  </>
                )}
              </ButtonBase>
            );
          })}
        </Box>
      )}
      {groups.length > 0 && (
        <Box component="nav" aria-label={t`Groups`} sx={{ mt: 2 }}>
          <Typography component="h3" variant="caption" sx={{ display: "block", px: 1, mb: 0.5, fontWeight: 700, color: c.onSurfaceVariant }}>
            {t`Groups`}
          </Typography>
          {groups.map((group) => {
            const active = group.id === groupId;
            const name = group.name?.full || t`(unnamed group)`;
            const members = memberCount(group);
            return (
              <ButtonBase
                key={group.id}
                aria-pressed={active}
                aria-label={t`${name}, ${plural(members, { one: "# member", other: "# members" })}`}
                onClick={() => onGroup(active ? null : group)}
                sx={{ display: "flex", justifyContent: "flex-start", gap: 1, width: "100%", minHeight: 36, borderRadius: 999, px: 1, backgroundColor: active ? c.secondaryContainer : "transparent", "&:hover": { backgroundColor: active ? c.secondaryContainer : alpha(c.onSurface, 0.06) }, "&.Mui-focusVisible": { outline: `2px solid ${c.primary}` } }}
              >
                <GroupsOutlinedIcon aria-hidden fontSize="small" sx={{ color: c.onSurfaceVariant }} />
                <Typography component="span" noWrap dir="auto" sx={{ flex: 1, fontSize: 14, textAlign: "start" }}>
                  {name}
                </Typography>
                <Typography component="span" variant="caption" aria-hidden sx={{ color: c.onSurfaceVariant }}>
                  {members}
                </Typography>
              </ButtonBase>
            );
          })}
        </Box>
      )}
      <Divider sx={{ my: 1.5 }} />
      {canCreate && (
        <Button size="small" startIcon={<AddIcon />} onClick={onNewBook} sx={{ justifyContent: "flex-start", px: 1.5 }}>
          {t`New address book`}
        </Button>
      )}
      <Button size="small" startIcon={<DevicesOutlinedIcon />} onClick={onConnect} sx={{ justifyContent: "flex-start", px: 1.5 }}>
        {t`Connect a device`}
      </Button>
      <Menu
        id={menuId}
        anchorEl={menu?.anchor}
        open={Boolean(menu)}
        onClose={() => {
          const anchor = menu?.anchor;
          setMenu(null);
          anchor?.closest<HTMLElement>("[role=treeitem]")?.focus();
        }}
        slotProps={{ list: { dense: true, "aria-label": menu ? t`Options for ${menu.book.book.name}` : undefined } }}
      >
        {menu &&
          menuItems(menu.book).flatMap((entry) => [
            ...(entry.divider ? [<Divider key={`${entry.key}-divider`} />] : []),
            <MenuItem
              key={entry.key}
              onClick={() => {
                const target = menu.book;
                setMenu(null);
                onAction(target, entry.key);
              }}
            >
              <ListItemIcon>{entry.icon}</ListItemIcon>
              <ListItemText>{entry.label}</ListItemText>
            </MenuItem>,
          ])}
      </Menu>
    </Box>
  );
}
