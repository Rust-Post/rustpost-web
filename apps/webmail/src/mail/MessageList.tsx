import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import InboxOutlinedIcon from "@mui/icons-material/InboxOutlined";
import SearchOffIcon from "@mui/icons-material/SearchOff";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { Mailbox } from "@rustpost/jmap-client";
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { intlLocale, useLocale } from "../i18n/i18n.tsx";
import { endDrag, startEmailDrag } from "./dnd.ts";
import { MessageMenu, type MenuPosition } from "./MessageMenu.tsx";
import { MessageRow, ROW_HEIGHT } from "./MessageRow.tsx";
import { useMailState, type MailStore } from "./store.ts";
import type { ThreadRows } from "./threads.ts";

export interface MessageListHandle {
  focus: () => void;
  /** Opens the context menu for the selection, at the focused row (Shift+F10). */
  openMenu: () => void;
}

interface Props {
  store: MailStore;
  mailbox: Mailbox | undefined;
  label: string;
  rows: ThreadRows;
  checkboxes: boolean;
  onOpen: (id: string) => void;
  onSelect: (id: string) => void;
  onToggleFlag: (id: string) => void;
}

function RowSkeleton({ compact }: { compact: boolean }) {
  return (
    <Box sx={{ display: "flex", gap: 1.5, px: 2.5, py: 1.5, height: compact ? ROW_HEIGHT.compact : ROW_HEIGHT.comfortable }}>
      {!compact && <Skeleton variant="circular" width={36} height={36} />}
      <Box sx={{ flex: 1 }}>
        <Skeleton variant="text" width="45%" />
        <Skeleton variant="text" width="80%" />
        {!compact && <Skeleton variant="text" width="65%" />}
      </Box>
    </Box>
  );
}

export const MessageList = forwardRef<MessageListHandle, Props>(function MessageList(
  { store, mailbox, label, rows, checkboxes, onOpen, onSelect, onToggleFlag },
  ref,
) {
  const { t } = useLingui();
  const theme = useTheme();
  const { locale } = useLocale();
  const listId = useId();
  const emails = useMailState(store, (state) => state.emails);
  const notes = useMailState(store, (state) => state.notes);
  const status = useMailState(store, (state) => state.listStatus);
  const selectedId = useMailState(store, (state) => state.selectedId);
  const selection = useMailState(store, (state) => state.selection);
  const search = useMailState(store, (state) => state.search);
  const loadingMore = useMailState(store, (state) => state.loadingMore);
  const total = useMailState(store, (state) => state.total);
  const virtuoso = useRef<VirtuosoHandle>(null);
  const listbox = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<(MenuPosition & { ids: string[] }) | null>(null);
  const compact = theme.density === "compact";
  const ids = rows.ids;
  const selectedIndex = selectedId ? ids.indexOf(selectedId) : -1;
  const selected = new Set(selection);
  const showChecks = checkboxes || selection.length > 1;

  const openMenuAtSelection = useCallback(() => {
    const id = store.getState().selectedId ?? store.getState().selection[0];
    if (!id) return;
    const row = listbox.current?.querySelector<HTMLElement>(`[data-email-id="${CSS.escape(id)}"]`);
    const rect = row?.getBoundingClientRect() ?? listbox.current?.getBoundingClientRect();
    if (!rect) return;
    setMenu({ ids: rows.expand(store.targets()), top: rect.top + Math.min(rect.height, 40), left: theme.direction === "rtl" ? rect.right - 24 : rect.left + 24 });
  }, [store, theme.direction, rows]);

  useImperativeHandle(ref, () => ({ focus: () => listbox.current?.focus(), openMenu: openMenuAtSelection }), [openMenuAtSelection]);

  useEffect(() => {
    if (selectedIndex >= 0) virtuoso.current?.scrollIntoView({ index: selectedIndex, behavior: "auto" });
  }, [selectedIndex]);

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget || ids.length === 0) return;
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        event.preventDefault();
        if (selectedIndex < 0 && ids[0]) onSelect(ids[0]);
        openMenuAtSelection();
        return;
      }
      const move = (index: number) => {
        event.preventDefault();
        const id = ids[Math.max(0, Math.min(ids.length - 1, index))];
        if (!id) return;
        // Shift extends the selection from the anchor, like a file manager.
        if (event.shiftKey) store.selectRange(id, ids);
        else onSelect(id);
      };
      switch (event.key) {
        case "ArrowDown":
          move(selectedIndex + 1);
          break;
        case "ArrowUp":
          move(selectedIndex <= 0 ? 0 : selectedIndex - 1);
          break;
        case "Home":
          move(0);
          break;
        case "End":
          move(ids.length - 1);
          break;
        case "PageDown":
          move(selectedIndex + 10);
          break;
        case "PageUp":
          move(selectedIndex - 10);
          break;
        case " ":
          event.preventDefault();
          if (selectedIndex < 0) move(0);
          else if (selectedId) store.toggleSelected(selectedId);
          break;
      }
    },
    [ids, selectedIndex, selectedId, onSelect, store, openMenuAtSelection],
  );

  const onRowClick = useCallback(
    (id: string, event: MouseEvent) => {
      if (event.shiftKey) store.selectRange(id, ids);
      else if (event.ctrlKey || event.metaKey) store.toggleSelected(id);
      else onSelect(id);
      listbox.current?.focus({ preventScroll: true });
    },
    [onSelect, store, ids],
  );

  const onCheck = useCallback(
    (id: string, event: MouseEvent) => {
      if (event.shiftKey) store.selectRange(id, ids);
      else store.toggleSelected(id);
      listbox.current?.focus({ preventScroll: true });
    },
    [store, ids],
  );

  const onContextMenu = useCallback(
    (id: string, event: MouseEvent) => {
      event.preventDefault();
      if (!store.getState().selection.includes(id)) store.select(id);
      setMenu({ ids: rows.expand(store.targets()), top: event.clientY, left: event.clientX });
    },
    [store, rows],
  );

  const onDragStart = useCallback(
    (id: string, event: DragEvent) => {
      const state = store.getState();
      let dragged = [id];
      if (state.selection.includes(id)) dragged = state.selection;
      else store.select(id);
      const expanded = rows.expand(dragged);
      startEmailDrag(event, expanded, plural(expanded.length, { one: "Move # message", other: "Move # messages" }));
    },
    [store, rows],
  );

  if (status === "loading") {
    return (
      <Box aria-busy="true" aria-label={t`Loading messages`} role="status" sx={{ flex: 1, overflow: "hidden", pt: 0.5 }}>
        {Array.from({ length: 9 }, (_, index) => (
          <RowSkeleton key={index} compact={compact} />
        ))}
      </Box>
    );
  }

  if (status === "error") {
    return (
      <Box sx={{ flex: 1, display: "grid", placeItems: "center", p: 4, textAlign: "center" }}>
        <Typography color="text.secondary">
          <Trans>The messages could not be loaded. They will be retried automatically.</Trans>
        </Typography>
      </Box>
    );
  }

  if (ids.length === 0) {
    const Icon = search ? SearchOffIcon : InboxOutlinedIcon;
    return (
      <Box role="status" sx={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 1.5, p: 4, textAlign: "center" }}>
        <Box sx={{ width: 72, height: 72, borderRadius: 999, display: "grid", placeItems: "center", backgroundColor: theme.m3.surfaceContainerHigh, color: theme.m3.onSurfaceVariant }}>
          <Icon sx={{ fontSize: 36 }} />
        </Box>
        <Typography variant="subtitle1">{search ? t`No results for “${search}”` : t`Nothing here`}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 280 }}>
          {search ? t`Try other words, or search a different folder.` : t`Messages in this folder will show up here.`}
        </Typography>
      </Box>
    );
  }

  return (
    <Box
      ref={listbox}
      role="listbox"
      aria-label={label}
      aria-multiselectable="true"
      aria-activedescendant={selectedIndex >= 0 ? `${listId}-${selectedIndex}` : undefined}
      aria-busy={loadingMore}
      aria-description={t`Shift+F10 opens the actions menu`}
      tabIndex={0}
      onKeyDown={onKeyDown}
      sx={{ flex: 1, minHeight: 0, outline: "none" }}
    >
      <Virtuoso
        ref={virtuoso}
        data={ids}
        style={{ height: "100%" }}
        computeItemKey={(_index, id) => id}
        fixedItemHeight={(compact ? ROW_HEIGHT.compact : ROW_HEIGHT.comfortable) + 2}
        increaseViewportBy={{ top: 200, bottom: 600 }}
        endReached={() => void store.loadMore()}
        itemContent={(index, id) => {
          const email = emails[id];
          if (!email) return <RowSkeleton compact={compact} />;
          return (
            <Box sx={{ pb: "2px" }} onDoubleClick={() => onOpen(id)}>
              <MessageRow
                email={email}
                note={mailbox?.isNotes ? notes[id] : undefined}
                optionId={`${listId}-${index}`}
                index={index}
                count={rows.grouped ? ids.length : total}
                selected={selected.has(id)}
                focused={id === selectedId}
                checkboxes={showChecks}
                threadSize={rows.size(id)}
                role={mailbox?.role ?? null}
                locale={intlLocale(locale)}
                onRowClick={onRowClick}
                onCheck={onCheck}
                onToggleFlag={onToggleFlag}
                onContextMenu={onContextMenu}
                onDragStart={onDragStart}
                onDragEnd={endDrag}
              />
            </Box>
          );
        }}
        components={{
          Header: () => <Box sx={{ height: 4 }} />,
          Footer: () =>
            loadingMore ? (
              <Box sx={{ display: "flex", justifyContent: "center", py: 2 }}>
                <CircularProgress size={20} aria-label={t`Loading more messages`} />
              </Box>
            ) : (
              <Box sx={{ height: 8 }} />
            ),
        }}
      />
      <MessageMenu
        store={store}
        position={menu}
        mailbox={mailbox}
        onClose={() => {
          setMenu(null);
          listbox.current?.focus({ preventScroll: true });
        }}
      />
    </Box>
  );
});
