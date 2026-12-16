import { useLingui } from "@lingui/react/macro";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import ChecklistIcon from "@mui/icons-material/Checklist";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import MenuIcon from "@mui/icons-material/Menu";
import Box from "@mui/material/Box";
import Checkbox from "@mui/material/Checkbox";
import Fab from "@mui/material/Fab";
import IconButton from "@mui/material/IconButton";
import Tab from "@mui/material/Tab";
import Tabs from "@mui/material/Tabs";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { NOTE_KINDS, startPolling, type Id, type Mailbox, type NoteKind } from "@rustpost/jmap-client";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useCompose } from "../compose/context.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { OutOfOfficeBar } from "../settings/out-of-office/OutOfOfficeBar.tsx";
import { updateSettings, useSettings } from "../settings/store.ts";
import { useShell } from "../shell/ShellContext.tsx";
import { Splitter } from "../shell/Splitter.tsx";
import { useToast } from "../shell/toasts.tsx";
import { MailActionsProvider, useMailActions } from "./actions.tsx";
import { CommandBar } from "./CommandBar.tsx";
import { FolderPane } from "./FolderPane.tsx";
import { folderLabel, sortMailboxes } from "./folders.tsx";
import { useMailStore } from "./MailProvider.tsx";
import { MessageList, type MessageListHandle } from "./MessageList.tsx";
import { NOTE_TAB_LABELS } from "./noteLabels.ts";
import { BulkPane, EmptyReadingPane, ReadingPane } from "./ReadingPane.tsx";
import { shortcutFor } from "./shortcuts.ts";
import { useMailState, type MailStore } from "./store.ts";
import { threadRows } from "./threads.ts";

type NarrowView = "folders" | "list" | "message";

export default function MailModule() {
  const { i18n } = useLingui();
  const { locale } = useLocale();
  const store = useMailStore();
  const rawMailboxes = useMailState(store, (state) => state.mailboxes);
  const mailboxes = useMemo(() => sortMailboxes(rawMailboxes, locale), [rawMailboxes, locale]);
  const folderName = useCallback((mailbox: Pick<Mailbox, "role" | "name" | "isNotes">) => folderLabel(i18n, mailbox), [i18n]);

  useEffect(() => {
    // Back from another module: what was loaded before may be old.
    if (store.getState().mailboxStatus === "ready") store.refresh().catch(store.report);
    else store.start().catch(store.report);
    const stop = startPolling({ refresh: () => store.refresh(), onError: store.report });
    return () => {
      stop();
      // On the way out: coming back, the reading pane asks for them before this effect runs.
      store.forgetThreads();
    };
  }, [store]);

  return (
    <MailActionsProvider store={store} mailboxes={mailboxes} folderName={folderName}>
      <MailView store={store} mailboxes={mailboxes} folderName={folderName} />
    </MailActionsProvider>
  );
}

function MailView({ store, mailboxes, folderName }: { store: MailStore; mailboxes: Mailbox[]; folderName: (mailbox: Pick<Mailbox, "role" | "name" | "isNotes">) => string }) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const veryWide = useMediaQuery(theme.breakpoints.up("lg"));
  const settings = useSettings();
  const actions = useMailActions();
  const compose = useCompose();
  const toast = useToast();
  const { searchText, setSearchText, setSearchPlaceholder, composeIntent, takeComposeIntent, messageIntent, takeMessageIntent } = useShell();

  const mailboxStatus = useMailState(store, (state) => state.mailboxStatus);
  const mailboxId = useMailState(store, (state) => state.mailboxId);
  const selectedId = useMailState(store, (state) => state.selectedId);
  const selection = useMailState(store, (state) => state.selection);
  const ids = useMailState(store, (state) => state.ids);
  const emails = useMailState(store, (state) => state.emails);
  const noteKind = useMailState(store, (state) => state.noteKind);

  // Whether the selected message is open on its own, where there is no reading
  // pane: "open", or "left" when nothing is selected any more (its last
  // message is being deleted), so that it opens again if that fails. Which
  // message is open, only the store says: `id` only remembers it, and a command
  // never acts on it, since it need not be the one on screen.
  const [opened, setOpened] = useState<{ id: string; now: "open" | "left" } | null>(null);
  const [narrowView, setNarrowView] = useState<NarrowView>("list");
  const [checkboxMode, setCheckboxMode] = useState(false);
  const listRef = useRef<MessageListHandle>(null);

  // The reading pane shows the selection; without it, a message opens on its own.
  const paneVisible = !narrow && settings.readingPane !== "off";
  if (opened) {
    if (!selectedId) {
      if (opened.now === "open") setOpened({ id: opened.id, now: "left" });
    } else if (opened.now === "open") {
      if (opened.id !== selectedId) setOpened({ id: selectedId, now: "open" });
    } else setOpened(opened.id === selectedId ? { id: selectedId, now: "open" } : null);
  }
  const openId = !paneVisible && opened?.now === "open" ? selectedId : null;
  const view: NarrowView = narrowView === "message" && !openId ? "list" : narrowView;
  const current = mailboxes.find((mailbox) => mailbox.id === mailboxId);
  const currentName = current ? folderName(current) : "";
  const rows = useMemo(() => threadRows(ids, emails, settings.conversationView), [ids, emails, settings.conversationView]);

  const shownId = paneVisible ? selectedId : openId;
  const fullView = !paneVisible && Boolean(openId);
  // The message a link opened takes the focus once, unless the user went on to another first.
  const [focusId, setFocusId] = useState<string | null>(null);
  if (focusId && shownId !== focusId) setFocusId(null);
  const focused = useCallback(() => setFocusId(null), []);
  // Commands act on what is on screen: the message open on its own, or the selection.
  const multiple = !openId && selection.length > 1;
  const targets = rows.expand(openId ? [openId] : selection.length > 0 ? selection : selectedId ? [selectedId] : []);

  // "New message" from People: a waiting intent opens a composer here.
  useEffect(() => {
    const draft = takeComposeIntent();
    if (draft) compose.newMessage(draft.to ?? [], draft.cc ?? []);
  }, [composeIntent, takeComposeIntent, compose]);

  useEffect(() => {
    setSearchPlaceholder(currentName ? t`Search ${currentName}` : t`Search`);
  }, [currentName, setSearchPlaceholder, t]);

  /** The search typed and not yet asked for: following a link, which comes later, does not let it take over. */
  const pendingSearch = useRef<{ timer: ReturnType<typeof setTimeout>; run: () => void } | null>(null);
  /** Links followed so far: one that another followed asks for no search. */
  const links = useRef(0);
  // Debounced search within the current folder (the v1 server needs inMailbox).
  useEffect(() => {
    const run = () => {
      pendingSearch.current = null;
      // Another list: what was open in the one before stays closed.
      if (searchText.trim() !== store.getState().search) setOpened(null);
      void store.setSearch(searchText);
    };
    const pending = { timer: setTimeout(run, 300), run };
    pendingSearch.current = pending;
    return () => {
      clearTimeout(pending.timer);
      if (pendingSearch.current === pending) pendingSearch.current = null;
    };
  }, [searchText, store]);

  // Opening a message marks it read (not when several are selected).
  useEffect(() => {
    if (!shownId || multiple) return;
    const email = store.getState().emails[shownId];
    if (email && !email.keywords.$seen) void store.setKeyword([shownId], "$seen", true);
  }, [shownId, store, multiple]);

  const openMailbox = useCallback(
    (id: string) => {
      setOpened(null);
      setSearchText("");
      setCheckboxMode(false);
      void store.openMailbox(id);
      setNarrowView("list");
    },
    [store, setSearchText],
  );

  const open = useCallback(
    (id: string) => {
      if (store.getState().mailboxes.find((mailbox) => mailbox.id === store.getState().mailboxId)?.role === "drafts") {
        compose.editDraft(id);
        return;
      }
      store.select(id);
      setOpened({ id, now: "open" });
      setNarrowView("message");
    },
    [store, compose],
  );

  const select = useCallback(
    (id: string) => {
      store.select(id);
      if (narrow && !checkboxMode) open(id);
    },
    [store, narrow, open, checkboxMode],
  );

  /** A link to a message (a note's source, the note on a card): its folder opens with it selected and shown. */
  const openLinked = useCallback(
    (id: Id) => {
      // Whatever the user does meanwhile (a key, a click: a dialog, a menu, a
      // new message, going back) is not for the message the link opens.
      const typed = pendingSearch.current;
      if (typed) clearTimeout(typed.timer);
      const link = ++links.current;
      const waiting = new AbortController();
      const options = { capture: true, signal: waiting.signal };
      document.addEventListener("pointerdown", () => store.cancelLink(), options);
      // Assistive technology may click with no pointer. The click that followed the link is past the capture of `document`.
      document.addEventListener("click", () => store.cancelLink(), options);
      document.addEventListener("keydown", (event) => !event.repeat && store.cancelLink(), options);
      const opening = () => {
        setSearchText("");
        setCheckboxMode(false);
      };
      void store
        .reveal(id, opening)
        .then((outcome) => {
          if (outcome === "gone") toast(t`This message no longer exists.`);
          if (outcome !== "opened") {
            if (typed && pendingSearch.current === typed && links.current === link) typed.run();
            return;
          }
          setOpened({ id, now: "open" });
          setNarrowView("message");
          setFocusId(id);
        })
        .finally(() => waiting.abort());
    },
    [store, setSearchText, toast, t],
  );

  // A new-mail notification was clicked: its message opens, or the Inbox for several, with nothing selected.
  // Before the first load is over it waits for it (which would otherwise open the Inbox over it); what the user
  // does meanwhile, another click, or leaving Mail cancels it. Not a re-render: the intent is taken once.
  const opens = useRef({ openLinked, openMailbox });
  useEffect(() => {
    opens.current = { openLinked, openMailbox };
  });
  const pendingOpen = useRef<(() => void) | null>(null);
  useEffect(() => () => pendingOpen.current?.(), []);
  useEffect(() => {
    const intent = takeMessageIntent();
    if (!intent) return;
    pendingOpen.current?.();
    let live = true;
    const waiting = new AbortController();
    const cancel = () => {
      live = false;
      waiting.abort();
      if (pendingOpen.current === cancel) pendingOpen.current = null;
    };
    const go = () => {
      if (!live) return;
      cancel();
      if (intent.id) {
        opens.current.openLinked(intent.id);
        return;
      }
      const inbox = store.mailboxByRole("inbox");
      if (!inbox) return;
      store.select(null);
      opens.current.openMailbox(inbox.id);
    };
    if (store.getState().mailboxStatus === "ready") {
      go();
      return;
    }
    pendingOpen.current = cancel;
    const options = { capture: true, signal: waiting.signal };
    document.addEventListener("pointerdown", cancel, options);
    document.addEventListener("keydown", cancel, options);
    // Assistive technology may click with no pointer (as for links).
    document.addEventListener("click", cancel, options);
    store.start().then(go, cancel);
  }, [messageIntent, takeMessageIntent, store]);

  const chooseNoteKind = useCallback(
    (kind: NoteKind | null) => {
      setSearchText("");
      setCheckboxMode(false);
      void store.setNoteKind(kind);
    },
    [store, setSearchText],
  );

  const closeMessage = useCallback(() => {
    setOpened(null);
    setNarrowView("list");
    requestAnimationFrame(() => listRef.current?.focus());
  }, []);

  const toggleFlag = useCallback((id: string) => actions.toggleFlag([id]), [actions]);

  // Mail shortcuts. "/" and "?" belong to the shell.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const action = shortcutFor(event);
      if (!action) return;
      if (document.querySelector("[role=dialog], [role=presentation].MuiPopover-root, [role=presentation].MuiMenu-root")) return;
      if (event.target instanceof HTMLElement && event.target.closest("[data-composer]")) return;
      const state = store.getState();
      const order = rows.ids;
      const index = state.selectedId ? order.indexOf(state.selectedId) : -1;
      const moveTo = (next: number) => {
        const id = order[Math.max(0, Math.min(order.length - 1, next))];
        if (id) store.select(id);
      };
      const single = openId ?? state.selectedId;
      const run = (fn: () => void) => {
        event.preventDefault();
        fn();
      };
      switch (action) {
        case "next":
          run(() => moveTo(index + 1));
          break;
        case "previous":
          run(() => moveTo(index <= 0 ? 0 : index - 1));
          break;
        case "open":
          if (state.selectedId) run(() => open(state.selectedId!));
          break;
        case "toggleRead":
          run(() => actions.toggleRead(targets));
          break;
        case "markRead":
          run(() => actions.setRead(targets, true));
          break;
        case "markUnread":
          run(() => actions.setRead(targets, false));
          break;
        case "toggleFlag":
          run(() => actions.toggleFlag(targets));
          break;
        case "delete":
          run(() => actions.remove(targets));
          break;
        case "archive":
          if (current?.role !== "archive") run(() => actions.archive(targets));
          break;
        case "move":
          run(() => actions.pickMoveTarget(targets));
          break;
        case "junk":
          run(() => (current?.role === "junk" ? actions.notJunk(targets) : actions.junk(targets)));
          break;
        case "reply":
        case "replyAll":
          if (single && !multiple && current?.role !== "drafts" && !store.fromAssistant(single)) run(() => compose.reply(single, action === "replyAll"));
          break;
        case "forward":
          if (single && !multiple && current?.role !== "drafts") run(() => compose.forward(single));
          break;
        case "compose":
          run(() => compose.newMessage());
          break;
        case "toggleSelect":
          if (state.selectedId && !openId) run(() => store.toggleSelected(state.selectedId!));
          break;
        case "selectAll":
          if (!openId) run(() => store.selectAll());
          break;
        case "close":
          if (multiple) store.clearSelection();
          else if (openId || (narrow && view === "message")) closeMessage();
          else if (narrow && view === "folders") setNarrowView("list");
          else if (searchText) setSearchText("");
          break;
        default:
          break;
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [store, openId, narrow, view, open, closeMessage, searchText, setSearchText, actions, compose, targets, multiple, current, rows]);

  const BackIcon = theme.direction === "rtl" ? ArrowForwardIcon : ArrowBackIcon;

  const folderPane = (
    <FolderPane
      mailboxes={mailboxes}
      status={mailboxStatus}
      selectedId={mailboxId}
      folderName={folderName}
      onSelect={openMailbox}
      onCompose={() => compose.newMessage()}
    />
  );

  // The list is the panel of the notes folder's tabs, when they show.
  const panelId = useId();
  const showTabs = Boolean(current?.isNotes) && !searchText;
  const tabProps = (value: NoteKind | "all") => ({ id: `${panelId}-${value}`, "aria-controls": panelId });
  const list = (
    <Box
      id={panelId}
      {...(showTabs ? { role: "tabpanel", "aria-labelledby": `${panelId}-${noteKind ?? "all"}` } : {})}
      sx={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}
    >
      <MessageList
        ref={listRef}
        store={store}
        mailbox={current}
        label={t`Messages in ${currentName}`}
        rows={rows}
        checkboxes={checkboxMode}
        onOpen={open}
        onSelect={select}
        onToggleFlag={toggleFlag}
      />
    </Box>
  );

  const commandBar = (
    <CommandBar
      store={store}
      mailbox={current}
      ids={targets}
      selectionCount={openId ? 1 : selection.length}
      onClearSelection={() => store.clearSelection()}
      onBack={fullView || (narrow && view === "message") ? closeMessage : undefined}
      compact={narrow || !veryWide}
      narrow={narrow}
    />
  );

  const allSelected = rows.ids.length > 0 && selection.length >= rows.ids.length;
  const showChecks = checkboxMode || multiple;
  const listHeader = (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 2.5, paddingInlineStart: showChecks ? 1.75 : 2.5, pt: 1.5, pb: 1, flexShrink: 0 }}>
      {narrow && (
        <IconButton aria-label={t`Folders`} onClick={() => setNarrowView("folders")} edge="start">
          <MenuIcon />
        </IconButton>
      )}
      {showChecks && rows.ids.length > 0 && (
        <Checkbox
          size="small"
          checked={allSelected}
          indeterminate={selection.length > 0 && !allSelected}
          onChange={() => (allSelected ? store.select(null) : store.selectAll())}
          slotProps={{ input: { "aria-label": t`Select all messages in this view` } }}
        />
      )}
      <Typography variant="h3" component="h2" noWrap sx={{ fontSize: 18, flex: 1 }}>
        {searchText ? t`Results in ${currentName}` : currentName}
      </Typography>
      <Tooltip title={checkboxMode ? t`Stop selecting` : t`Select messages`}>
        <IconButton
          aria-label={t`Select messages`}
          aria-pressed={checkboxMode}
          onClick={() => {
            setCheckboxMode((value) => !value);
            if (checkboxMode) store.clearSelection();
          }}
          sx={checkboxMode ? { backgroundColor: c.secondaryContainer, color: c.onSecondaryContainer } : undefined}
        >
          <ChecklistIcon />
        </IconButton>
      </Tooltip>
    </Box>
  );
  // The notes folder shows its notes by kind; a search covers the whole folder, so the tabs give way to it.
  const noteTabs = showTabs && (
    <Tabs
      value={noteKind ?? "all"}
      onChange={(_event, value: NoteKind | "all") => chooseNoteKind(value === "all" ? null : value)}
      variant="scrollable"
      allowScrollButtonsMobile
      aria-label={t`Kinds of note`}
      sx={{ px: 1.5, minHeight: 40, flexShrink: 0, "& .MuiTab-root": { minHeight: 40, minWidth: 0, px: 1.5, textTransform: "none" } }}
    >
      <Tab value="all" {...tabProps("all")} label={t({ message: "All", context: "note tab" })} />
      {NOTE_KINDS.map((kind) => (
        <Tab key={kind} value={kind} {...tabProps(kind)} label={i18n._(NOTE_TAB_LABELS[kind])} />
      ))}
    </Tabs>
  );

  const surface = {
    backgroundColor: c.surface,
    borderRadius: { xs: 0, md: 4 },
    overflow: "hidden" as const,
    minHeight: 0,
  };

  if (narrow) {
    return (
      <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", position: "relative", ...surface }}>
        {view === "folders" && (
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
        {view === "list" && (
          <>
            {(multiple || checkboxMode) && commandBar}
            <OutOfOfficeBar />
            {listHeader}
            {noteTabs}
            {list}
            <Fab
              color="primary"
              variant="extended"
              aria-label={t`New message`}
              onClick={() => compose.newMessage()}
              sx={{ position: "absolute", insetInlineEnd: 16, bottom: 16, gap: 1, backgroundColor: c.primaryContainer, color: c.onPrimaryContainer, "&:hover": { backgroundColor: c.primaryContainer } }}
            >
              <EditOutlinedIcon />
              {t`New`}
            </Fab>
          </>
        )}
        {view === "message" && openId && (
          <>
            {commandBar}
            <ReadingPane key={openId} store={store} id={openId} conversation={settings.conversationView} onOpenLinked={openLinked} focusId={focusId} onFocused={focused} />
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
          <ReadingPane key={openId} store={store} id={openId} conversation={settings.conversationView} onOpenLinked={openLinked} focusId={focusId} onFocused={focused} />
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
              <OutOfOfficeBar />
              {listHeader}
              {noteTabs}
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
                  {multiple ? (
                    <BulkPane count={targets.length} onClear={() => store.clearSelection()} />
                  ) : selectedId ? (
                    <ReadingPane key={selectedId} store={store} id={selectedId} conversation={settings.conversationView} onOpenLinked={openLinked} focusId={focusId} onFocused={focused} />
                  ) : (
                    <EmptyReadingPane />
                  )}
                </Box>
              </>
            )}
          </Box>
        )}
      </Box>
    </Box>
  );
}
