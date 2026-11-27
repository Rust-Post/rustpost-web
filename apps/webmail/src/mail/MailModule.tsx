import { useLingui } from "@lingui/react/macro";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import MenuIcon from "@mui/icons-material/Menu";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { startPolling, type Mailbox } from "@rustmail/jmap-client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { jmap } from "../api.ts";
import { requestErrorMessage } from "../auth/problems.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { useLocale } from "../i18n/i18n.tsx";
import { updateSettings, useSettings } from "../settings.ts";
import { useShell } from "../shell/ShellContext.tsx";
import { Splitter } from "../shell/Splitter.tsx";
import { useToast } from "../shell/toasts.tsx";
import { CommandBar } from "./CommandBar.tsx";
import { FolderPane } from "./FolderPane.tsx";
import { ROLE_LABELS, sortMailboxes } from "./folders.tsx";
import { MessageList, type MessageListHandle } from "./MessageList.tsx";
import { EmptyReadingPane, ReadingPane } from "./ReadingPane.tsx";
import { shortcutFor } from "./shortcuts.ts";
import { MailStore, useMailState } from "./store.ts";

type NarrowView = "folders" | "list" | "message";

export default function MailModule() {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const veryWide = useMediaQuery(theme.breakpoints.up("lg"));
  const settings = useSettings();
  const { locale } = useLocale();
  const { me } = useSession();
  const authLost = useAuthLost();
  const toast = useToast();
  const { searchText, setSearchText, setSearchPlaceholder } = useShell();

  const onError = useCallback(
    (error: unknown) => {
      if (!authLost(error)) toast(i18n._(requestErrorMessage(error)));
    },
    [authLost, toast, i18n],
  );
  const [store] = useState(() => new MailStore(jmap, me.accountId));
  useEffect(() => store.setErrorHandler(onError), [store, onError]);
  const rawMailboxes = useMailState(store, (state) => state.mailboxes);
  const mailboxStatus = useMailState(store, (state) => state.mailboxStatus);
  const mailboxId = useMailState(store, (state) => state.mailboxId);
  const selectedId = useMailState(store, (state) => state.selectedId);
  const emails = useMailState(store, (state) => state.emails);

  const [openId, setOpenId] = useState<string | null>(null);
  const [narrowView, setNarrowView] = useState<NarrowView>("list");
  const listRef = useRef<MessageListHandle>(null);

  const mailboxes = useMemo(() => sortMailboxes(rawMailboxes, locale), [rawMailboxes, locale]);
  const folderName = useCallback(
    (mailbox: Pick<Mailbox, "role" | "name">) => (mailbox.role ? i18n._(ROLE_LABELS[mailbox.role]) : mailbox.name),
    [i18n],
  );
  const current = mailboxes.find((mailbox) => mailbox.id === mailboxId);
  const currentName = current ? folderName(current) : "";

  // The reading pane shows the selection; without it, a message opens on its own.
  const paneVisible = !narrow && settings.readingPane !== "off";
  const shownId = paneVisible ? selectedId : openId;
  const fullView = !paneVisible && Boolean(openId);

  useEffect(() => {
    store.start().catch(store.report);
    return startPolling({ refresh: () => store.refresh(), onError: store.report });
  }, [store]);

  useEffect(() => {
    setSearchPlaceholder(currentName ? t`Search ${currentName}` : t`Search`);
  }, [currentName, setSearchPlaceholder, t]);

  // Debounced search within the current folder (the v1 server needs inMailbox).
  useEffect(() => {
    const timer = setTimeout(() => void store.setSearch(searchText), 300);
    return () => clearTimeout(timer);
  }, [searchText, store]);

  // Opening a message marks it read.
  useEffect(() => {
    if (!shownId) return;
    const email = store.getState().emails[shownId];
    if (email && !email.keywords.$seen) void store.setKeyword([shownId], "$seen", true);
  }, [shownId, store]);

  const openMailbox = useCallback(
    (id: string) => {
      setOpenId(null);
      setSearchText("");
      void store.openMailbox(id);
      setNarrowView("list");
    },
    [store, setSearchText],
  );

  const open = useCallback((id: string) => {
    setOpenId(id);
    setNarrowView("message");
  }, []);

  const select = useCallback(
    (id: string) => {
      store.select(id);
      if (narrow) open(id);
    },
    [store, narrow, open],
  );

  const closeMessage = useCallback(() => {
    setOpenId(null);
    setNarrowView("list");
    requestAnimationFrame(() => listRef.current?.focus());
  }, []);

  const toggle = useCallback(
    (id: string | null, keyword: "$seen" | "$flagged") => {
      const email = id ? store.getState().emails[id] : undefined;
      if (id && email) void store.setKeyword([id], keyword, !email.keywords[keyword]);
    },
    [store],
  );
  const toggleFlag = useCallback((id: string) => toggle(id, "$flagged"), [toggle]);

  // Mail shortcuts: j/k, Enter, u, s, Esc. "/" and "?" belong to the shell.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const action = shortcutFor(event);
      if (!action || document.querySelector("[role=dialog], [role=presentation].MuiPopover-root")) return;
      const state = store.getState();
      const index = state.selectedId ? state.ids.indexOf(state.selectedId) : -1;
      const moveTo = (next: number) => {
        const id = state.ids[Math.max(0, Math.min(state.ids.length - 1, next))];
        if (!id) return;
        store.select(id);
        if (openId || (narrow && narrowView === "message")) setOpenId(id);
      };
      switch (action) {
        case "next":
          event.preventDefault();
          moveTo(index + 1);
          break;
        case "previous":
          event.preventDefault();
          moveTo(index <= 0 ? 0 : index - 1);
          break;
        case "open":
          if (state.selectedId) {
            event.preventDefault();
            open(state.selectedId);
          }
          break;
        case "toggleRead":
          toggle(shownId ?? state.selectedId, "$seen");
          break;
        case "toggleFlag":
          toggle(shownId ?? state.selectedId, "$flagged");
          break;
        case "close":
          if (openId || (narrow && narrowView === "message")) closeMessage();
          else if (narrow && narrowView === "folders") setNarrowView("list");
          else if (searchText) setSearchText("");
          break;
        default:
          break;
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [store, openId, narrow, narrowView, open, toggle, shownId, closeMessage, searchText, setSearchText]);

  const shownEmail = shownId ? emails[shownId] : selectedId ? emails[selectedId] : undefined;
  const BackIcon = theme.direction === "rtl" ? ArrowForwardIcon : ArrowBackIcon;

  const folderPane = (
    <FolderPane
      mailboxes={mailboxes}
      status={mailboxStatus}
      selectedId={mailboxId}
      folderName={folderName}
      onSelect={openMailbox}
    />
  );

  const list = (
    <MessageList
      ref={listRef}
      store={store}
      mailbox={current}
      label={t`Messages in ${currentName}`}
      onOpen={open}
      onSelect={select}
      onToggleFlag={toggleFlag}
    />
  );

  const commandBar = (
    <CommandBar
      email={shownEmail}
      onToggleRead={() => toggle(shownEmail?.id ?? null, "$seen")}
      onToggleFlag={() => toggle(shownEmail?.id ?? null, "$flagged")}
      onBack={fullView || (narrow && narrowView === "message") ? closeMessage : undefined}
      compact={narrow || !veryWide}
      narrow={narrow}
    />
  );

  const listHeader = (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 2.5, pt: 1.5, pb: 1, flexShrink: 0 }}>
      {narrow && (
        <IconButton aria-label={t`Folders`} onClick={() => setNarrowView("folders")} edge="start">
          <MenuIcon />
        </IconButton>
      )}
      <Typography variant="h3" component="h2" noWrap sx={{ fontSize: 18 }}>
        {searchText ? t`Results in ${currentName}` : currentName}
      </Typography>
    </Box>
  );

  const surface = {
    backgroundColor: c.surface,
    borderRadius: { xs: 0, md: 4 },
    overflow: "hidden" as const,
    minHeight: 0,
  };

  if (narrow) {
    return (
      <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", ...surface }}>
        {narrowView === "folders" && (
          <>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1, py: 1 }}>
              <IconButton aria-label={t`Back`} onClick={() => setNarrowView("list")}>
                <BackIcon />
              </IconButton>
              <Typography variant="h3" component="h2" sx={{ fontSize: 18 }}>
                {t`Folders`}
              </Typography>
            </Box>
            <Box sx={{ flex: 1, minHeight: 0 }}>{folderPane}</Box>
          </>
        )}
        {narrowView === "list" && (
          <>
            {listHeader}
            {list}
          </>
        )}
        {narrowView === "message" && openId && (
          <>
            {commandBar}
            <ReadingPane key={openId} store={store} id={openId} />
          </>
        )}
      </Box>
    );
  }

  const bottom = settings.readingPane === "bottom";
  return (
    <Box sx={{ flex: 1, minWidth: 0, display: "flex", pb: 1, paddingInlineEnd: 1 }}>
      <Box sx={{ width: settings.folderPaneWidth, flexShrink: 0, minWidth: 0 }}>{folderPane}</Box>
      <Splitter
        label={t`Resize the folder pane`}
        value={settings.folderPaneWidth}
        min={180}
        max={420}
        onChange={(value) => updateSettings({ folderPaneWidth: value })}
      />
      <Box sx={{ flex: 1, display: "flex", flexDirection: "column", ...surface, marginInlineStart: 1 }}>
        {commandBar}
        <Box sx={{ height: "1px", backgroundColor: c.outlineVariant, flexShrink: 0 }} />
        {fullView && openId ? (
          <ReadingPane key={openId} store={store} id={openId} />
        ) : (
          <Box sx={{ flex: 1, minHeight: 0, display: "flex", flexDirection: bottom ? "column" : "row" }}>
            <Box
              sx={{
                display: "flex",
                flexDirection: "column",
                minWidth: 0,
                minHeight: 0,
                ...(paneVisible
                  ? bottom
                    ? { height: settings.listPaneHeight, flexShrink: 0 }
                    : { width: settings.listPaneWidth, flexShrink: 0 }
                  : { flex: 1 }),
              }}
            >
              {listHeader}
              {list}
            </Box>
            {paneVisible && (
              <>
                <Splitter
                  label={t`Resize the message list`}
                  line
                  orientation={bottom ? "horizontal" : "vertical"}
                  value={bottom ? settings.listPaneHeight : settings.listPaneWidth}
                  min={bottom ? 160 : 300}
                  max={bottom ? 640 : 720}
                  onChange={(value) => updateSettings(bottom ? { listPaneHeight: value } : { listPaneWidth: value })}
                />
                <Box sx={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", backgroundColor: c.surface }}>
                  {selectedId ? <ReadingPane key={selectedId} store={store} id={selectedId} /> : <EmptyReadingPane />}
                </Box>
              </>
            )}
          </Box>
        )}
      </Box>
    </Box>
  );
}
