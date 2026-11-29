import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import BusinessOutlinedIcon from "@mui/icons-material/BusinessOutlined";
import ChecklistIcon from "@mui/icons-material/Checklist";
import ContactsOutlinedIcon from "@mui/icons-material/ContactsOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import DownloadOutlinedIcon from "@mui/icons-material/DownloadOutlined";
import DriveFileMoveOutlinedIcon from "@mui/icons-material/DriveFileMoveOutlined";
import DriveFileRenameOutlineIcon from "@mui/icons-material/DriveFileRenameOutline";
import GroupAddOutlinedIcon from "@mui/icons-material/GroupAddOutlined";
import PersonAddOutlinedIcon from "@mui/icons-material/PersonAddOutlined";
import SearchOffIcon from "@mui/icons-material/SearchOff";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import Drawer from "@mui/material/Drawer";
import Fab from "@mui/material/Fab";
import IconButton from "@mui/material/IconButton";
import LinearProgress from "@mui/material/LinearProgress";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { startPolling, type ContactCard, type ContactCardFilter, type Id } from "@rustpost/jmap-client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { jmap } from "../api.ts";
import { requestErrorMessage } from "../auth/problems.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { useLocale } from "../i18n/i18n.tsx";
import { ConfirmDialog } from "../mail/Dialogs.tsx";
import { updateSettings, useSettings } from "../settings/store.ts";
import { useShell } from "../shell/ShellContext.tsx";
import { Splitter } from "../shell/Splitter.tsx";
import { useToast } from "../shell/toasts.tsx";
import { BookList, type BookAction, type Selection } from "./BookList.tsx";
import { ContactDetail } from "./ContactDetail.tsx";
import { ContactEditor, type PhotoInput } from "./ContactEditor.tsx";
import { ContactList, type ContactListHandle } from "./ContactList.tsx";
import { VISUALLY_HIDDEN, davPaths, saveFile, vcfName } from "./format.ts";
import { contactName, isGroup, preferredEmail, resolveNameOrder, resolveSort } from "./names.ts";
import { takeOpenContactRequest } from "./navigation.ts";
import { JPEG } from "./photo.ts";
import { PeopleCommandBar } from "./PeopleCommandBar.tsx";
import { ConnectDeviceDialog, ImportDialog, NameDialog } from "./PeopleDialogs.tsx";
import { cardToDraft, createCard, createGroup, draftFromCopy, draftFromDirectory, emptyDraft, hasHiddenData, memberUri, membersPatch, updatePatch, type ContactDraft, type PhotoChange } from "./requests.ts";
import { ShareBookDialog } from "./ShareBookDialog.tsx";
import { peopleShortcutFor } from "./shortcuts.ts";
import { PeopleSetError, PeopleStore, bookRefs, cardKey, usePeopleState, type BookRef } from "./store.ts";

/** How long a delete can be undone before it is sent. Tests raise it. */
export const undoWindow = { ms: 5000 };
const DEFAULT_DAV_URL = "/dav/";
const VCARD = "text/vcard";

type EditorState = {
  title: string;
  draft: ContactDraft;
  /** Editing: the card and its account. */
  original?: { accountId: Id; card: ContactCard };
  books: BookRef[] | null;
  bookKey?: string;
  busy: boolean;
  error: string | null;
};

type Dialog =
  | { kind: "newBook" }
  | { kind: "renameBook"; book: BookRef }
  | { kind: "deleteBook"; book: BookRef }
  | { kind: "share"; book: BookRef }
  | { kind: "import"; bookKey: string }
  | { kind: "connect" }
  | { kind: "newGroup"; book: BookRef; members: string[] }
  | { kind: "renameGroup"; accountId: Id; group: ContactCard };

type MenuState = { kind: "detail" | "addToGroup" | "moveTo"; anchor: HTMLElement; accountId: Id; cards: ContactCard[]; groups?: ContactCard[] };

export default function PeopleModule() {
  const { t, i18n } = useLingui();
  const { locale } = useLocale();
  const theme = useTheme();
  const c = theme.m3;
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const settings = useSettings();
  const { me } = useSession();
  const authLost = useAuthLost();
  const toast = useToast();
  const shell = useShell();
  const { searchText, setSearchText, setSearchPlaceholder } = shell;

  const onError = useCallback(
    (error: unknown) => {
      if (!authLost(error)) toast(i18n._(requestErrorMessage(error)));
    },
    [authLost, toast, i18n],
  );
  const [store] = useState(() => new PeopleStore(jmap));
  useEffect(() => store.setErrorHandler(onError), [store, onError]);

  const status = usePeopleState(store, (state) => state.status);
  const accounts = usePeopleState(store, (state) => state.accounts);
  const rawBooks = usePeopleState(store, (state) => state.books);
  const owners = usePeopleState(store, (state) => state.owners);
  const counts = usePeopleState(store, (state) => state.counts);
  const list = usePeopleState(store, (state) => state.list);
  const cards = usePeopleState(store, (state) => state.cards);
  const version = usePeopleState(store, (state) => state.version);
  const cardStates = usePeopleState(store, (state) => state.cardStates);
  const rustpost = usePeopleState(store, (state) => state.rustpost);

  const refs = useMemo(() => bookRefs(accounts, rawBooks, owners), [accounts, rawBooks, owners]);
  const hidden = useMemo(() => new Set(settings.peopleHiddenBooks), [settings.peopleHiddenBooks]);
  const sort = resolveSort(settings.peopleSort, locale);
  const order = useMemo(() => resolveNameOrder(settings.peopleNameOrder, locale), [settings.peopleNameOrder, locale]);
  const ownAccount = accounts.find((account) => account.kind === "own");
  const directoryAccount = accounts.find((account) => account.kind === "directory");
  const ownBooks = refs.filter((ref) => ref.kind === "own");
  const defaultBook = ownBooks.find((ref) => ref.book.isDefault) ?? ownBooks[0];

  const [selection, setSelectionState] = useState<Selection>({ kind: "all" });
  const [groupFilter, setGroupFilter] = useState<ContactCard | null>(null);
  const [groups, setGroups] = useState<ContactCard[]>([]);
  const [search, setSearch] = useState("");
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const [selected, setSelected] = useState<Set<Id>>(new Set());
  const anchor = useRef<number>(-1);
  const [checkboxMode, setCheckboxMode] = useState(false);
  const [open, setOpen] = useState<{ accountId: Id; id: Id } | null>(null);
  const [detail, setDetail] = useState<ContactCard | null>(null);
  const [narrowView, setNarrowView] = useState<"list" | "detail">("list");
  const [drawer, setDrawer] = useState(false);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [confirm, setConfirm] = useState<{ accountId: Id; cards: ContactCard[] } | null>(null);
  const [deleting, setDeleting] = useState<Set<Id>>(new Set());
  const [announcement, setAnnouncement] = useState("");
  const pending = useRef<{ timer: number; send: () => Promise<void> } | null>(null);
  const listRef = useRef<ContactListHandle>(null);
  /** Set by Enter in the search box: the first result takes focus once it shows. */
  const goToResults = useRef<string | null>(null);

  const announce = useCallback((text: string) => {
    setAnnouncement("");
    requestAnimationFrame(() => setAnnouncement(text));
  }, []);

  // Loading ----------------------------------------------------------------------

  useEffect(() => {
    store.start().catch(store.report);
    return startPolling({ refresh: () => store.refresh(), onError: store.report });
  }, [store]);

  const selectedBook = selection.kind === "book" ? refs.find((ref) => ref.key === selection.key) : undefined;
  const listAccountId = selection.kind === "directory" ? (directoryAccount?.id ?? null) : selection.kind === "book" ? (selectedBook?.accountId ?? null) : (ownAccount?.id ?? null);
  const visibleOwn = ownBooks.filter((ref) => !hidden.has(ref.key));
  const selectionName = selection.kind === "directory" ? t`Directory` : selection.kind === "book" ? (selectedBook?.book.name ?? "") : t`All contacts`;

  const query = useMemo(() => {
    if (status !== "ready" || !listAccountId) return null;
    const conditions: ContactCardFilter[] = [];
    if (selection.kind === "all") {
      if (visibleOwn.length === 0) return null;
      conditions.push(visibleOwn.length === 1 ? { inAddressBook: visibleOwn[0]!.book.id } : { operator: "OR", conditions: visibleOwn.map((ref) => ({ inAddressBook: ref.book.id })) });
    } else if (selection.kind === "book") {
      if (!selectedBook) return null;
      conditions.push({ inAddressBook: selectedBook.book.id });
    }
    if (search) conditions.push({ text: search });
    if (groupFilter) {
      const members = Object.keys(groupFilter.members ?? {});
      // An empty group lists nobody.
      if (members.length === 0) return null;
      conditions.push({ operator: "OR", conditions: members.flatMap((member): ContactCardFilter[] => (member.startsWith("mailto:") ? [{ email: member.slice(7) }] : [{ uid: member }, { uid: member.replace(/^urn:uuid:/, "") }])) });
    }
    const filter: ContactCardFilter | undefined = conditions.length === 0 ? undefined : conditions.length === 1 ? conditions[0] : { operator: "AND", conditions };
    return { accountId: listAccountId, ...(filter ? { filter } : {}), sort };
  }, [status, listAccountId, selection.kind, selectedBook, visibleOwn.map((ref) => ref.key).join(), search, groupFilter, sort]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // Only once the list shows the query of that search.
    if (goToResults.current === null || goToResults.current !== search || list.key !== JSON.stringify(query) || list.status !== "ready" || list.total === 0 || !list.ids[0]) return;
    goToResults.current = null;
    focusIndex(0, false);
    requestAnimationFrame(() => listRef.current?.focus());
  });

  useEffect(() => {
    if (status !== "ready") return;
    setFocusedIndex(-1);
    setSelected(new Set());
    anchor.current = -1;
    store.setQuery(query).catch(store.report);
  }, [store, status, JSON.stringify(query)]); // eslint-disable-line react-hooks/exhaustive-deps

  // Groups of the selected book (or of the visible own books).
  const groupBooks = selection.kind === "book" && selectedBook ? [selectedBook] : selection.kind === "all" ? visibleOwn : [];
  const groupAccount = groupBooks[0]?.accountId ?? null;
  const groupKey = groupBooks.map((ref) => ref.key).join();
  useEffect(() => {
    if (!groupAccount) {
      setGroups([]);
      return;
    }
    let cancelled = false;
    store
      .groupsIn(groupAccount, groupBooks.map((ref) => ref.book.id))
      .then((list) => !cancelled && setGroups(list.sort((a, b) => (a.name?.full ?? "").localeCompare(b.name?.full ?? ""))))
      .catch(() => !cancelled && setGroups([]));
    return () => {
      cancelled = true;
    };
  }, [store, groupAccount, groupKey, version]); // eslint-disable-line react-hooks/exhaustive-deps

  // Search: the shell's box searches the selection (200 ms after typing stops).
  useEffect(() => {
    setSearchPlaceholder(selectionName ? t`Search ${selectionName}` : t`Search people`);
  }, [selectionName, setSearchPlaceholder, t]);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchText.trim()), 200);
    return () => clearTimeout(timer);
  }, [searchText]);
  // Enter in the search box (or ↓) goes to the results.
  const { searchInputRef } = shell;
  useEffect(() => {
    const input = searchInputRef.current;
    if (!input) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== "ArrowDown") return;
      event.preventDefault();
      setSearch(input.value.trim());
      goToResults.current = input.value.trim();
    };
    input.addEventListener("keydown", onKeyDown);
    return () => input.removeEventListener("keydown", onKeyDown);
  }, [searchInputRef]);

  // The detail pane follows the open card and reads it again after changes.
  useEffect(() => {
    if (!open) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    const known = store.getState().cards[cardKey(open.accountId, open.id)];
    if (known) setDetail((current) => (current?.id === open.id ? current : known));
    store
      .getCard(open.accountId, open.id)
      .then((card) => {
        if (cancelled) return;
        if (card) setDetail(card);
        else {
          setOpen(null);
          setNarrowView("list");
        }
      })
      .catch(store.report);
    return () => {
      cancelled = true;
    };
  }, [store, open, version]);

  // "Open contact" / "View in directory" from Mail.
  const [openRequest, setOpenRequest] = useState(() => takeOpenContactRequest());
  useEffect(() => {
    if (!openRequest || status !== "ready") return;
    setOpenRequest(null);
    if (openRequest.accountId === directoryAccount?.id) setSelectionState({ kind: "directory" });
    setOpen(openRequest);
    setNarrowView("detail");
  }, [openRequest, status, directoryAccount]);

  // Pending deletes go out when the module closes.
  const flush = useCallback(async () => {
    const current = pending.current;
    if (!current) return;
    pending.current = null;
    window.clearTimeout(current.timer);
    await current.send();
  }, []);
  useEffect(() => () => void flush(), [flush]);

  // Helpers ------------------------------------------------------------------------

  const errorText = (error: unknown): string => {
    if (error instanceof PeopleSetError) {
      const { type, description, properties } = error.setError;
      if (type === "forbidden") return t`You are not allowed to change this address book.`;
      if (type === "invalidProperties") {
        const fields = (properties ?? []).join(", ");
        return fields ? t`Some details were refused: ${fields}.` : t`Some details were refused.`;
      }
      if (type === "tooLarge") return t`The contact or its photo is too large.`;
      if (type === "overQuota") return t`This address book is full.`;
      if (type === "notFound") return t`The contact no longer exists.`;
      if (type === "alreadyExists") return t`A contact with the same identifier already exists.`;
      if (type === "addressBookHasContents") return t`The address book still has contacts.`;
      return description ? t`The change was refused: ${description}` : t`The change was refused (${type}).`;
    }
    return i18n._(requestErrorMessage(error));
  };

  const refOfCard = (accountId: Id, card: Pick<ContactCard, "addressBookIds">) => refs.find((ref) => ref.accountId === accountId && card.addressBookIds?.[ref.book.id]);
  const writableRef = (ref: BookRef | undefined) => Boolean(ref && ref.kind !== "directory" && ref.book.myRights.mayWrite);
  /** Where "New contact" goes: the selected book when writable, else the default book. */
  const targetBook = writableRef(selectedBook) ? selectedBook : defaultBook;
  const writableBooks = refs.filter((ref) => writableRef(ref) && (ref.kind === "own" || ref.book.isSubscribed));
  const listWritable = selection.kind === "directory" ? false : selection.kind === "book" ? writableRef(selectedBook) : Boolean(defaultBook);
  const cardsOf = (ids: Iterable<Id>) => [...ids].flatMap((id) => (listAccountId && cards[cardKey(listAccountId, id)] ? [cards[cardKey(listAccountId, id)]!] : []));
  const focusedCard = focusedIndex >= 0 && listAccountId ? cards[cardKey(listAccountId, list.ids[focusedIndex] ?? "")] : undefined;
  /** What commands act on: the selection, or the focused contact. */
  const targets = (): ContactCard[] => (selected.size > 0 ? cardsOf(selected) : focusedCard ? [focusedCard] : detail ? [detail] : []);

  const select = (next: Selection) => {
    void flush();
    setSelectionState(next);
    setGroupFilter(null);
    setOpen(null);
    setDrawer(false);
    setNarrowView("list");
  };

  const openIndex = (index: number) => {
    const id = list.ids[index];
    if (!id || !listAccountId) return;
    setOpen({ accountId: listAccountId, id });
    if (narrow) setNarrowView("detail");
  };

  const focusIndex = (index: number, extend: boolean) => {
    setFocusedIndex(index);
    if (extend) {
      const from = anchor.current >= 0 ? anchor.current : index;
      const range = list.ids.slice(Math.min(from, index), Math.max(from, index) + 1).filter((id): id is Id => Boolean(id));
      setSelected(new Set(range));
    } else {
      anchor.current = index;
      // On wide screens the detail pane follows the focused contact.
      const id = list.ids[index];
      if (!narrow && id && listAccountId && selected.size === 0) setOpen({ accountId: listAccountId, id });
    }
  };

  const toggle = (id: Id, index: number, range: boolean) => {
    if (range && anchor.current >= 0) {
      focusIndex(index, true);
      return;
    }
    anchor.current = index;
    setFocusedIndex(index);
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const clearSelection = () => {
    setSelected(new Set());
    setCheckboxMode(false);
  };

  // Actions ---------------------------------------------------------------------------

  const message = (to: { name: string | null; email: string }[]) => {
    if (to.length === 0) return;
    void flush();
    shell.compose({ to });
  };

  const emailCards = async (list: ContactCard[], accountId: Id) => {
    const recipients: { name: string | null; email: string }[] = [];
    for (const card of list) {
      if (isGroup(card)) {
        try {
          const expansion = await store.expand(accountId, card.id);
          recipients.push(...expansion.members.map((member) => ({ name: member.name, email: member.email })));
        } catch (error) {
          store.report(error);
        }
      } else {
        const email = preferredEmail(card);
        if (email) recipients.push({ name: contactName(card, order) || null, email });
      }
    }
    if (recipients.length === 0) toast(t`These contacts have no email address.`);
    else message(recipients);
  };

  const newContact = (draft: ContactDraft = emptyDraft(), bookKey?: string) => {
    void flush();
    if (writableBooks.length === 0) return;
    setEditor({ title: t`New contact`, draft, books: writableBooks, bookKey: bookKey ?? targetBook?.key, busy: false, error: null });
  };

  const editCard = (accountId: Id, card: ContactCard) => {
    if (isGroup(card)) {
      setDialog({ kind: "renameGroup", accountId, group: card });
      return;
    }
    setEditor({ title: t`Edit contact`, draft: cardToDraft(card), original: { accountId, card }, books: null, busy: false, error: null });
  };

  const photoChange = async (accountId: Id, photo: PhotoInput): Promise<PhotoChange> => {
    if (photo.kind !== "new") return photo;
    const upload = await store.uploadPhoto(accountId, photo.blob);
    return { kind: "upload", blobId: upload.blobId, mediaType: JPEG };
  };

  const saveEditor = async (draft: ContactDraft, bookKey: string | null, photo: PhotoInput) => {
    if (!editor) return;
    setEditor({ ...editor, draft, busy: true, error: null });
    try {
      if (editor.original) {
        const { accountId, card } = editor.original;
        const patch = updatePatch(card, draft, await photoChange(accountId, photo));
        if (Object.keys(patch).length > 0) await store.updateCard(accountId, card.id, patch);
        toast(t`Contact saved`);
      } else {
        const ref = refs.find((candidate) => candidate.key === bookKey) ?? targetBook;
        if (!ref) return;
        const created = await store.createCard(ref.accountId, createCard(draft, ref.book.id, await photoChange(ref.accountId, photo)));
        const name = draft.displayName.trim() || t`Contact`;
        const bookName = ref.book.name;
        announce(t`${name} added to ${bookName}`);
        toast(t`Contact created`);
        if (created.id) {
          setOpen({ accountId: ref.accountId, id: created.id });
          if (narrow) setNarrowView("detail");
        }
      }
      setEditor(null);
    } catch (error) {
      setEditor((current) => current && { ...current, busy: false, error: errorText(error) });
    }
  };

  /** Deletes after the undo window, as calendar moves do (section 7.2). */
  const deleteCards = (accountId: Id, list: ContactCard[]) => {
    void flush();
    const ids = list.map((card) => card.id);
    setDeleting(new Set(ids));
    clearSelection();
    const name = list.length === 1 ? contactName(list[0]!, order) : "";
    const text = list.length === 1 ? t`${name} deleted` : plural(list.length, { one: "# contact deleted", other: "# contacts deleted" });
    const send = async () => {
      try {
        await store.destroyCards(accountId, ids);
        if (open && ids.includes(open.id)) {
          setOpen(null);
          setNarrowView("list");
        }
        announce(text);
      } catch (error) {
        toast(errorText(error));
      } finally {
        setDeleting(new Set());
      }
    };
    const timer = window.setTimeout(() => {
      if (pending.current?.timer === timer) {
        pending.current = null;
        void send();
      }
    }, undoWindow.ms);
    pending.current = { timer, send };
    toast(text, {
      duration: undoWindow.ms,
      action: {
        label: t`Undo`,
        onClick: () => {
          if (pending.current?.timer !== timer) return;
          window.clearTimeout(timer);
          pending.current = null;
          setDeleting(new Set());
          announce(t`Delete undone`);
        },
      },
    });
  };

  const askDelete = (accountId: Id, list: ContactCard[]) => {
    if (list.length === 0) return;
    const ref = refOfCard(accountId, list[0]!);
    if (!writableRef(ref)) return;
    setConfirm({ accountId, cards: list });
  };

  const addToGroup = async (accountId: Id, group: ContactCard, list: ContactCard[]) => {
    const members = list.filter((card) => !isGroup(card)).map(memberUri);
    try {
      await store.updateCard(accountId, group.id, membersPatch(members));
      const groupName = group.name?.full ?? "";
      const count = members.length;
      const text = plural(count, { one: `# contact added to ${groupName}`, other: `# contacts added to ${groupName}` });
      announce(text);
      toast(text);
      clearSelection();
    } catch (error) {
      toast(errorText(error));
    }
  };

  const openAddToGroup = async (anchorElement: HTMLElement, accountId: Id, list: ContactCard[]) => {
    const books = new Set(list.map((card) => Object.keys(card.addressBookIds)[0]));
    let found: ContactCard[] = [];
    if (books.size === 1) {
      try {
        found = await store.groupsIn(accountId, [...books] as Id[]);
      } catch (error) {
        store.report(error);
      }
    }
    setMenu({ kind: "addToGroup", anchor: anchorElement, accountId, cards: list, groups: books.size === 1 ? found : undefined });
  };

  const moveTo = async (accountId: Id, list: ContactCard[], ref: BookRef) => {
    try {
      await store.moveCards(accountId, list.map((card) => card.id), ref.book.id);
      const count = list.length;
      const bookName = ref.book.name;
      const text = plural(count, { one: `# contact moved to ${bookName}`, other: `# contacts moved to ${bookName}` });
      announce(text);
      toast(text);
      clearSelection();
    } catch (error) {
      toast(errorText(error));
    }
  };

  const exportCards = async (accountId: Id, list: ContactCard[]) => {
    try {
      const blob = await store.exportCards(accountId, list.map((card) => card.id));
      saveFile(blob, vcfName(list.length === 1 ? contactName(list[0]!, order) : selectionName));
    } catch (error) {
      toast(errorText(error));
    }
  };

  const exportBooks = async (books: BookRef[]) => {
    try {
      const parts = await Promise.all(books.map((ref) => store.exportBook(ref.accountId, ref.book.id)));
      saveFile(new Blob(parts, { type: VCARD }), vcfName(books.length === 1 ? books[0]!.book.name : t`Contacts`));
    } catch (error) {
      toast(errorText(error));
    }
  };

  const copyToMine = (accountId: Id, card: ContactCard) => {
    const draft = accountId === directoryAccount?.id ? draftFromDirectory(card) : draftFromCopy(card);
    if (!defaultBook) return;
    setEditor({ title: t`Add to my contacts`, draft, books: writableBooks.filter((ref) => ref.kind === "own"), bookKey: defaultBook.key, busy: false, error: null });
  };

  const newGroup = () => {
    const book = targetBook;
    if (!book) return;
    const members = cardsOf(selected)
      .filter((card) => !isGroup(card) && card.addressBookIds[book.book.id])
      .map(memberUri);
    setDialog({ kind: "newGroup", book, members });
  };

  const bookAction = (book: BookRef, action: BookAction) => {
    const bookName = book.book.name;
    switch (action) {
      case "rename":
        setDialog({ kind: "renameBook", book });
        break;
      case "share":
        setDialog({ kind: "share", book });
        break;
      case "export":
        void exportBooks([book]);
        break;
      case "import":
        setDialog({ kind: "import", bookKey: book.key });
        break;
      case "default":
        store.setDefaultBook(book.accountId, book.book.id).then(() => toast(t`${bookName} is now the default address book`)).catch((error) => toast(errorText(error)));
        break;
      case "delete":
        setDialog({ kind: "deleteBook", book });
        break;
      case "unsubscribe":
        store
          .updateBook(book.accountId, book.book.id, { isSubscribed: false })
          .then(() => {
            toast(t`${bookName} removed from your list`);
            if (selection.kind === "book" && selection.key === book.key) select({ kind: "all" });
          })
          .catch((error) => toast(errorText(error)));
        break;
    }
  };

  const toggleBook = (book: BookRef) => {
    const next = hidden.has(book.key) ? settings.peopleHiddenBooks.filter((key) => key !== book.key) : [...settings.peopleHiddenBooks, book.key];
    updateSettings({ peopleHiddenBooks: next });
  };

  // Keyboard -----------------------------------------------------------------------

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const action = peopleShortcutFor(event);
      if (!action) return;
      if (document.querySelector("[role=dialog], .MuiPopover-root, .MuiMenu-root, .MuiDrawer-modal")) return;
      // Keys inside the book tree belong to it.
      if (event.target instanceof HTMLElement && event.target.closest("[role=tree]") && action !== "new" && action !== "newGroup") return;
      const run = (fn: () => void) => {
        event.preventDefault();
        fn();
      };
      const step = (delta: number) => {
        if (list.total === 0) return;
        const next = Math.max(0, Math.min(list.total - 1, focusedIndex + delta));
        focusIndex(next, false);
        listRef.current?.focus();
      };
      switch (action) {
        case "new":
          if (listWritable) run(() => newContact());
          break;
        case "newGroup":
          if (listWritable) run(newGroup);
          break;
        case "next":
          run(() => step(1));
          break;
        case "previous":
          run(() => step(-1));
          break;
        case "edit": {
          const card = focusedCard ?? detail;
          if (card && listAccountId && writableRef(refOfCard(listAccountId, card))) run(() => editCard(listAccountId, card));
          break;
        }
        case "message":
          if (listAccountId && targets().length > 0) run(() => void emailCards(targets(), listAccountId));
          break;
        case "delete":
          if (listAccountId && listWritable && targets().length > 0) run(() => askDelete(listAccountId, targets()));
          break;
        case "toggleSelect": {
          const id = list.ids[focusedIndex];
          if (id) run(() => toggle(id, focusedIndex, false));
          break;
        }
        case "close":
          if (selected.size > 0 || checkboxMode) clearSelection();
          else if (narrow && narrowView === "detail") setNarrowView("list");
          else if (searchText) setSearchText("");
          break;
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });

  // Rendering ----------------------------------------------------------------------

  const BackIcon = theme.direction === "rtl" ? ArrowForwardIcon : ArrowBackIcon;
  const showChecks = checkboxMode || selected.size > 0;
  const cardState = listAccountId ? cardStates[listAccountId] : undefined;
  const detailAccount = open?.accountId ?? null;
  const detailRef = detail && detailAccount ? refOfCard(detailAccount, detail) : undefined;
  const detailReadOnly = !writableRef(detailRef);
  const isDirectoryDetail = Boolean(detailAccount && detailAccount === directoryAccount?.id);
  const davUrl = new URL(rustpost?.davUrl ?? DEFAULT_DAV_URL, window.location.origin).href;
  const labelSuggestions = [...new Set(Object.values(cards).flatMap((card) => Object.keys(card.keywords ?? {})))];

  const bookList = (
    <BookList
      books={refs}
      counts={counts}
      hidden={hidden}
      selection={selection}
      loading={status === "loading"}
      canCreate={Boolean(ownAccount?.capability.mayCreateAddressBook)}
      groups={groups}
      groupId={groupFilter?.id ?? null}
      onSelect={select}
      onToggle={toggleBook}
      onAction={(book, action) => {
        setDrawer(false);
        bookAction(book, action);
      }}
      onGroup={(group) => {
        setGroupFilter(group);
        setOpen(null);
        setDrawer(false);
      }}
      onNewBook={() => {
        setDrawer(false);
        setDialog({ kind: "newBook" });
      }}
      onConnect={() => {
        setDrawer(false);
        setDialog({ kind: "connect" });
      }}
    />
  );

  const commandBar = (
    <PeopleCommandBar
      narrow={narrow}
      writable={listWritable}
      canImport={selection.kind !== "directory" && writableBooks.length > 0}
      canExport={selection.kind !== "directory"}
      selectionCount={selected.size}
      onMenu={() => setDrawer(true)}
      onNew={() => newContact()}
      onNewGroup={newGroup}
      onImport={() => setDialog({ kind: "import", bookKey: (writableRef(selectedBook) ? selectedBook : defaultBook)?.key ?? "" })}
      onExport={() => {
        if (selected.size > 0 && listAccountId) void exportCards(listAccountId, cardsOf(selected));
        else void exportBooks(selection.kind === "book" && selectedBook ? [selectedBook] : visibleOwn);
      }}
      onEmail={() => listAccountId && void emailCards(cardsOf(selected), listAccountId)}
      onAddToGroup={(element) => listAccountId && void openAddToGroup(element, listAccountId, cardsOf(selected))}
      onMove={(element) => listAccountId && setMenu({ kind: "moveTo", anchor: element, accountId: listAccountId, cards: cardsOf(selected) })}
      onDelete={() => listAccountId && askDelete(listAccountId, cardsOf(selected))}
      onClear={clearSelection}
    />
  );

  const heading = groupFilter ? (groupFilter.name?.full ?? "") : search ? t`Results in ${selectionName}` : selectionName;
  const listHeader = (
    <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1, px: 2.5, pt: 1.5, pb: 1, flexShrink: 0 }}>
      <Box sx={{ flex: "1 1 160px", minWidth: 0 }}>
        <Typography variant="h3" component="h2" noWrap dir="auto" sx={{ fontSize: 18 }}>
          {heading}
        </Typography>
        <Typography variant="caption" color="text.secondary" aria-live="polite">
          {list.status === "ready" && list.query ? plural(list.total, { one: "# contact", other: "# contacts" }) : ""}
        </Typography>
      </Box>
      {groupFilter && (
        <Button size="small" onClick={() => setGroupFilter(null)}>
          {t`Show all`}
        </Button>
      )}
      {search && selection.kind !== "directory" && directoryAccount && (
        <Button size="small" startIcon={<BusinessOutlinedIcon />} onClick={() => select({ kind: "directory" })}>
          {t`Results in Directory`}
        </Button>
      )}
      <Tooltip title={checkboxMode ? t`Stop selecting` : t`Select contacts`}>
        <IconButton
          aria-label={t`Select contacts`}
          aria-pressed={checkboxMode}
          onClick={() => {
            setCheckboxMode((value) => !value);
            if (checkboxMode) setSelected(new Set());
          }}
          sx={checkboxMode ? { backgroundColor: c.secondaryContainer, color: c.onSecondaryContainer } : undefined}
        >
          <ChecklistIcon />
        </IconButton>
      </Tooltip>
    </Box>
  );

  const emptyState = (icon: ReactNode, title: string, body: string, actions: ReactNode) => (
    <Box role="status" sx={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 1.5, p: 4, textAlign: "center" }}>
      <Box sx={{ width: 72, height: 72, borderRadius: 999, display: "grid", placeItems: "center", backgroundColor: c.surfaceContainerHigh, color: c.onSurfaceVariant }}>{icon}</Box>
      <Typography variant="subtitle1">{title}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 300 }}>
        {body}
      </Typography>
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", justifyContent: "center" }}>{actions}</Box>
    </Box>
  );

  let listBody: ReactNode;
  if (status === "error" || list.status === "error") {
    listBody = (
      <Alert
        severity="error"
        sx={{ m: 1 }}
        action={
          <Button color="inherit" size="small" onClick={() => (status === "error" ? store.start() : store.reloadList()).catch(store.report)}>
            {t`Retry`}
          </Button>
        }
      >
        {t`The contacts could not be loaded.`}
      </Alert>
    );
  } else if (status === "loading" || (list.status === "loading" && list.total === 0)) {
    listBody = <LinearProgress aria-label={t`Loading contacts`} sx={{ mx: 2, my: 2 }} />;
  } else if (list.total === 0 && search) {
    listBody = emptyState(
      <SearchOffIcon sx={{ fontSize: 36 }} />,
      t`No results`,
      t`Nothing matches “${search}” in ${selectionName}.`,
      selection.kind !== "directory" && directoryAccount ? (
        <Button variant="outlined" startIcon={<BusinessOutlinedIcon />} onClick={() => select({ kind: "directory" })}>
          {t`Search the directory`}
        </Button>
      ) : null,
    );
  } else if (list.total === 0) {
    listBody = emptyState(
      <ContactsOutlinedIcon sx={{ fontSize: 36 }} />,
      t`No contacts yet`,
      listWritable ? t`Add people you write to, or import them from another address book.` : t`This address book is empty.`,
      listWritable ? (
        <>
          <Button variant="contained" startIcon={<PersonAddOutlinedIcon />} onClick={() => newContact()} sx={{ boxShadow: "none" }}>
            {t`New contact`}
          </Button>
          <Button variant="outlined" onClick={() => setDialog({ kind: "import", bookKey: targetBook?.key ?? "" })}>
            {t`Import`}
          </Button>
        </>
      ) : null,
    );
  } else if (listAccountId) {
    listBody = (
      <ContactList
        ref={listRef}
        accountId={listAccountId}
        label={t`Contacts in ${selectionName}`}
        total={list.total}
        ids={list.ids}
        cards={cards}
        letters={list.letters}
        order={order}
        cardState={cardState}
        focusedIndex={focusedIndex}
        selected={selected}
        deleting={deleting}
        checkboxes={showChecks}
        touch={narrow}
        onFocusIndex={focusIndex}
        onOpen={openIndex}
        onToggle={toggle}
        onLongPress={(id, index) => {
          setCheckboxMode(true);
          toggle(id, index, false);
        }}
        onRange={(start, end) => store.ensureRange(start, end)}
      />
    );
  }

  const detailPane =
    detail && detailAccount ? (
      <ContactDetail
        key={`${detailAccount}/${detail.id}`}
        store={store}
        accountId={detailAccount}
        card={detail}
        order={order}
        cardState={cardStates[detailAccount]}
        readOnly={detailReadOnly}
        directory={isDirectoryDetail}
        narrow={narrow}
        actions={{
          onBack: narrow ? () => setNarrowView("list") : undefined,
          onEdit: () => editCard(detailAccount, detail),
          onMessage: message,
          onMenu: (element) => setMenu({ kind: "detail", anchor: element, accountId: detailAccount, cards: [detail] }),
          onCopyToMine: defaultBook ? () => copyToMine(detailAccount, detail) : undefined,
          onOpenGroup: (group) => setOpen({ accountId: detailAccount, id: group.id }),
          onAnnounce: announce,
          onError: (error) => toast(errorText(error)),
        }}
      />
    ) : (
      <Box sx={{ flex: 1, display: "grid", placeItems: "center", p: 4, textAlign: "center" }}>
        <Typography color="text.secondary">{t`Select a contact to see the details`}</Typography>
      </Box>
    );

  const menuCards = menu?.cards ?? [];
  const menuRef = menu && menuCards[0] ? refOfCard(menu.accountId, menuCards[0]) : undefined;
  const menuWritable = writableRef(menuRef);
  const menuItems: ReactNode[] = [];
  if (menu?.kind === "detail" && menuCards[0]) {
    const card = menuCards[0];
    const accountId = menu.accountId;
    const item = ({ key, label, icon, run }: { key: string; label: string; icon: ReactNode; run: (anchorElement: HTMLElement) => void }) => (
      <MenuItem
        key={key}
        onClick={() => {
          const anchorElement = menu.anchor;
          setMenu(null);
          run(anchorElement);
        }}
      >
        <ListItemIcon>{icon}</ListItemIcon>
        <ListItemText>{label}</ListItemText>
      </MenuItem>
    );
    if (menuWritable && !isGroup(card)) menuItems.push(item({ key: "group", label: t`Add to group`, icon: <GroupAddOutlinedIcon fontSize="small" />, run: (element) => void openAddToGroup(element, accountId, [card]) }));
    if (menuWritable && isGroup(card)) menuItems.push(item({ key: "rename", label: t`Rename group`, icon: <DriveFileRenameOutlineIcon fontSize="small" />, run: () => setDialog({ kind: "renameGroup", accountId, group: card }) }));
    if (menuWritable && refs.some((ref) => ref.accountId === accountId && ref !== menuRef && writableRef(ref))) menuItems.push(item({ key: "move", label: t`Move to`, icon: <DriveFileMoveOutlinedIcon fontSize="small" />, run: (element) => setMenu({ kind: "moveTo", anchor: element, accountId, cards: [card] }) }));
    menuItems.push(item({ key: "export", label: t`Export (.vcf)`, icon: <DownloadOutlinedIcon fontSize="small" />, run: () => void exportCards(accountId, [card]) }));
    if (!menuWritable && !isGroup(card) && defaultBook) menuItems.push(item({ key: "copy", label: accountId === directoryAccount?.id ? t`Add to my contacts` : t`Copy to my contacts`, icon: <PersonAddOutlinedIcon fontSize="small" />, run: () => copyToMine(accountId, card) }));
    if (menuWritable) {
      menuItems.push(<Divider key="divider" />);
      menuItems.push(item({ key: "delete", label: t`Delete`, icon: <DeleteOutlineIcon fontSize="small" />, run: () => askDelete(accountId, [card]) }));
    }
  } else if (menu?.kind === "addToGroup") {
    if (!menu.groups) {
      menuItems.push(
        <MenuItem key="mixed" disabled sx={{ whiteSpace: "normal", maxWidth: 320 }}>
          {t`Contacts can only be added to a group of their own address book. Select contacts from one address book.`}
        </MenuItem>,
      );
    } else {
      for (const group of menu.groups) {
        menuItems.push(
          <MenuItem
            key={group.id}
            onClick={() => {
              setMenu(null);
              void addToGroup(menu.accountId, group, menuCards);
            }}
          >
            {group.name?.full || t`(unnamed group)`}
          </MenuItem>,
        );
      }
      const ref = menuRef;
      menuItems.push(
        <MenuItem
          key="new"
          onClick={() => {
            setMenu(null);
            if (ref) setDialog({ kind: "newGroup", book: ref, members: menuCards.filter((card) => !isGroup(card)).map(memberUri) });
          }}
        >
          <ListItemIcon>
            <GroupAddOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t`New group…`}</ListItemText>
        </MenuItem>,
      );
    }
  } else if (menu?.kind === "moveTo") {
    const from = new Set(menuCards.map((card) => Object.keys(card.addressBookIds)[0]));
    for (const ref of refs.filter((candidate) => candidate.accountId === menu.accountId && writableRef(candidate) && !(from.size === 1 && from.has(candidate.book.id)))) {
      menuItems.push(
        <MenuItem
          key={ref.key}
          onClick={() => {
            setMenu(null);
            void moveTo(menu.accountId, menuCards, ref);
          }}
        >
          {ref.book.name}
        </MenuItem>,
      );
    }
    if (menuItems.length === 0) menuItems.push(<MenuItem key="none" disabled>{t`No other address book`}</MenuItem>);
  }

  const dialogBookName = dialog && "book" in dialog ? dialog.book.book.name : "";
  const overlays = (
    <>
      <Box role="status" aria-live="polite" sx={VISUALLY_HIDDEN}>
        {announcement}
      </Box>
      <Menu anchorEl={menu?.anchor} open={Boolean(menu)} onClose={() => setMenu(null)} slotProps={{ list: { dense: true, "aria-label": menu?.kind === "addToGroup" ? t`Add to group` : menu?.kind === "moveTo" ? t`Move to` : t`More actions` } }}>
        {menuItems}
      </Menu>
      {confirm && (
        <ConfirmDialog
          open
          title={confirm.cards.length === 1 && isGroup(confirm.cards[0]!) ? t`Delete the group? The contacts stay` : plural(confirm.cards.length, { one: "Delete # contact?", other: "Delete # contacts?" })}
          confirmLabel={t`Delete`}
          danger
          onConfirm={() => {
            const target = confirm;
            setConfirm(null);
            deleteCards(target.accountId, target.cards);
          }}
          onClose={() => setConfirm(null)}
        >
          {confirm.cards.length === 1 && isGroup(confirm.cards[0]!) ? t`Only the group is deleted; its members stay in your contacts.` : t`They are deleted here and on your devices. You can undo for a few seconds.`}
        </ConfirmDialog>
      )}
      {editor && (
        <ContactEditor
          title={editor.title}
          initial={editor.draft}
          books={editor.books}
          bookKey={editor.bookKey}
          photo={editor.original ? { accountId: editor.original.accountId, card: editor.original.card, state: cardStates[editor.original.accountId] } : null}
          labelSuggestions={labelSuggestions}
          hiddenData={editor.original ? hasHiddenData(editor.original.card) : false}
          busy={editor.busy}
          error={editor.error}
          onSave={(draft, bookKey, photo) => void saveEditor(draft, bookKey, photo)}
          onCancel={() => setEditor(null)}
        />
      )}
      {dialog?.kind === "newBook" && (
        <NameDialog
          title={t`New address book`}
          initial=""
          submitLabel={t`Create`}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            try {
              await store.createBook(name);
              setDialog(null);
              toast(t`${name} created`);
              return null;
            } catch (error) {
              return errorText(error);
            }
          }}
        />
      )}
      {dialog?.kind === "renameBook" && (
        <NameDialog
          title={t`Rename address book`}
          initial={dialog.book.book.name}
          submitLabel={t`Rename`}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            try {
              await store.updateBook(dialog.book.accountId, dialog.book.book.id, { name });
              setDialog(null);
              return null;
            } catch (error) {
              return errorText(error);
            }
          }}
        />
      )}
      {dialog?.kind === "newGroup" && (
        <NameDialog
          title={t`New group`}
          label={t`Group name`}
          initial=""
          submitLabel={t`Create`}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            try {
              const created = await store.createCard(dialog.book.accountId, createGroup(name, dialog.book.book.id, dialog.members));
              setDialog(null);
              clearSelection();
              const count = dialog.members.length;
              const text = count > 0 ? plural(count, { one: `Group ${name} created with # contact`, other: `Group ${name} created with # contacts` }) : t`Group ${name} created`;
              announce(text);
              toast(text);
              if (created.id) setOpen({ accountId: dialog.book.accountId, id: created.id });
              return null;
            } catch (error) {
              return errorText(error);
            }
          }}
        />
      )}
      {dialog?.kind === "renameGroup" && (
        <NameDialog
          title={t`Rename group`}
          label={t`Group name`}
          initial={dialog.group.name?.full ?? ""}
          submitLabel={t`Rename`}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            try {
              await store.updateCard(dialog.accountId, dialog.group.id, { name: { ...dialog.group.name, full: name } });
              setDialog(null);
              return null;
            } catch (error) {
              return errorText(error);
            }
          }}
        />
      )}
      {dialog?.kind === "deleteBook" && (
        <ConfirmDialog
          open
          title={t`Delete “${dialogBookName}”?`}
          confirmLabel={t`Delete`}
          danger
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const target = dialog.book;
            setDialog(null);
            store
              .destroyBook(target.accountId, target.book.id)
              .then(() => {
                const bookName = target.book.name;
                toast(t`${bookName} deleted`);
                if (selection.kind === "book" && selection.key === target.key) select({ kind: "all" });
              })
              .catch((error) => toast(errorText(error)));
          }}
        >
          {t`The address book and all its contacts are deleted, here and on your devices. People it is shared with lose access.`}
        </ConfirmDialog>
      )}
      {dialog?.kind === "share" && <ShareBookDialog book={refs.find((ref) => ref.key === dialog.book.key) ?? dialog.book} store={store} ownAddresses={[me.username]} onClose={() => setDialog(null)} />}
      {dialog?.kind === "import" && (
        <ImportDialog
          books={writableBooks}
          initialBook={dialog.bookKey}
          maxBytes={rustpost?.maxImportSize}
          onClose={() => setDialog(null)}
          onImport={async (book, file, onDuplicate, onProgress) => {
            const report = await store.importFile(book.accountId, book.book.id, file, onDuplicate, (loaded, total) => total > 0 && onProgress(loaded / total));
            const created = Object.keys(report.created).length;
            const bookName = book.book.name;
            announce(plural(created, { one: `# contact imported into ${bookName}`, other: `# contacts imported into ${bookName}` }));
            return report;
          }}
        />
      )}
      {dialog?.kind === "connect" && (
        <ConnectDeviceDialog
          davUrl={davUrl}
          username={me.username}
          principalUrl={davPaths(davUrl, me.accountId).principal}
          homeUrl={davPaths(davUrl, me.accountId).home}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );

  const surface = { backgroundColor: c.surface, borderRadius: { xs: 0, md: 4 }, overflow: "hidden" as const, minHeight: 0 };

  if (narrow) {
    return (
      <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", position: "relative", ...surface }}>
        {narrowView === "detail" && detail ? (
          detailPane
        ) : (
          <>
            {commandBar}
            {listHeader}
            <Box sx={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>{listBody}</Box>
            {listWritable && selected.size === 0 && (
              <Fab color="primary" aria-label={t`New contact`} onClick={() => newContact()} sx={{ position: "absolute", insetInlineEnd: 60, bottom: 16, backgroundColor: c.primaryContainer, color: c.onPrimaryContainer, "&:hover": { backgroundColor: c.primaryContainer } }}>
                <PersonAddOutlinedIcon />
              </Fab>
            )}
          </>
        )}
        <Drawer anchor="top" open={drawer} onClose={() => setDrawer(false)} slotProps={{ paper: { sx: { maxHeight: "85dvh" }, "aria-label": t`Address books` } as object }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1, pt: 1 }}>
            <IconButton aria-label={t`Close`} onClick={() => setDrawer(false)}>
              <BackIcon />
            </IconButton>
            <Typography component="h2" variant="h6">
              {t`Address books`}
            </Typography>
          </Box>
          {bookList}
        </Drawer>
        {overlays}
      </Box>
    );
  }

  return (
    <Box sx={{ flex: 1, minWidth: 0, display: "flex", pb: 1, paddingInlineEnd: 1 }}>
      <Box component="nav" aria-label={t`Address books`} sx={{ width: settings.peoplePaneWidth, flexShrink: 0, minWidth: 0, overflowY: "auto", pt: 1 }}>
        {bookList}
      </Box>
      <Splitter label={t`Resize the address book pane`} value={settings.peoplePaneWidth} min={200} max={420} onChange={(value) => updateSettings({ peoplePaneWidth: value })} />
      <Box sx={{ flex: 1, display: "flex", flexDirection: "column", ...surface, marginInlineStart: 1, minWidth: 0 }}>
        {commandBar}
        <Box sx={{ height: "1px", backgroundColor: c.outlineVariant, flexShrink: 0 }} />
        <Box sx={{ flex: 1, minHeight: 0, display: "flex" }}>
          <Box sx={{ width: settings.peopleListWidth, flexShrink: 0, display: "flex", flexDirection: "column", minHeight: 0 }}>
            {listHeader}
            <Box sx={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>{listBody}</Box>
          </Box>
          <Splitter label={t`Resize the contact list`} line value={settings.peopleListWidth} min={280} max={640} onChange={(value) => updateSettings({ peopleListWidth: value })} />
          <Box sx={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex" }}>{detailPane}</Box>
        </Box>
      </Box>
      {overlays}
    </Box>
  );
}
