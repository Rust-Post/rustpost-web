import { useLingui } from "@lingui/react/macro";
import AddIcon from "@mui/icons-material/Add";
import CheckIcon from "@mui/icons-material/Check";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Drawer from "@mui/material/Drawer";
import Fab from "@mui/material/Fab";
import LinearProgress from "@mui/material/LinearProgress";
import List from "@mui/material/List";
import ListItemButton from "@mui/material/ListItemButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Popover from "@mui/material/Popover";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { startPolling, type CalendarEvent, type ParticipationStatus, type PatchObject } from "@rustpost/jmap-client";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { jmap } from "../api.ts";
import { requestErrorMessage } from "../auth/problems.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { ConfirmDialog } from "../mail/Dialogs.tsx";
import { updateSettings, useSettings, type CalendarView } from "../settings/store.ts";
import { useShell } from "../shell/ShellContext.tsx";
import { Splitter } from "../shell/Splitter.tsx";
import { useToast } from "../shell/toasts.tsx";
import { AgendaView } from "./AgendaView.tsx";
import { CalendarCommandBar, VIEW_LABELS } from "./CalendarCommandBar.tsx";
import { CalendarNameDialog, ColorDialog, ConnectDeviceDialog, DeleteCalendarDialog, RecurrenceChoiceDialog, ScheduleDialog, type ScheduleKind } from "./CalendarDialogs.tsx";
import { CalendarList, type CalendarAction } from "./CalendarList.tsx";
import { PRESET_COLORS } from "./colors.ts";
import { EventEditor } from "./EventEditor.tsx";
import { EventPopover } from "./EventPopover.tsx";
import { formatRangeLabel, longDay } from "./format.ts";
import { eventLabel, eventTitle, movedText, ruleTextFor, timeText } from "./labels.ts";
import { monthWeeks } from "./layout.ts";
import { useCalendarPrefs, type CalendarPrefs } from "./locale.ts";
import { MiniMonth } from "./MiniMonth.tsx";
import { attendeeCount, calendarRefs, eventsOnDay, hasAttendees, myParticipant, sortEvents, toViewEvent, type CalendarRef, type ViewEvent } from "./model.ts";
import { MonthView } from "./MonthView.tsx";
import { pendingOpenEventRequest, settleOpenEventRequest } from "./navigation.ts";
import {
  createEvent,
  defaultAlerts,
  deleteInstanceRequest,
  diffEvent,
  draftToEvent,
  editInstanceRequest,
  eventToDraft,
  placementPatch,
  recurrenceChoices,
  statusPath,
  type EventDraft,
  type Placement,
  type RecurrenceChoice,
  type SeriesContext,
} from "./requests.ts";
import { QuickCreate } from "./QuickCreate.tsx";
import { ShareDialog } from "./ShareDialog.tsx";
import { calendarShortcutFor } from "./shortcuts.ts";
import { CalendarSetError, CalendarStore, FULL_PROPERTIES, useCalendarState } from "./store.ts";
import { TimeGrid, type GridHandlers, type Selection } from "./TimeGrid.tsx";
import { DAY, addDays, addMonths, atMinutes, dayOfWeek, daysBetween, localDateOf, midnight, startOfMonth, startOfWeek, today, toInstant, toLocal, type LocalDate } from "./time.ts";
import { VISUALLY_HIDDEN } from "./styles.ts";
import { EventBlock } from "./EventBlock.tsx";

const DESKTOP_VIEWS: CalendarView[] = ["day", "workweek", "week", "month"];
const PHONE_VIEWS: CalendarView[] = ["agenda", "day", "threeday", "month"];
/** How long a moved event can be undone before the change is sent. Tests raise it. */
export const undoWindow = { ms: 5000 };
const WEEK = "week" as const;
const DEFAULT_DAV_URL = "/dav/";

/** The element of an event in the view, to anchor its popover. */
function eventElement(key: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>("[data-event-key]")].find((element) => element.dataset.eventKey === key && !element.closest("[role=dialog]")) ?? null;
}

/** Phones have no week views: a week becomes three days. */
function phoneViewFor(view: CalendarView): CalendarView {
  if (view === "week" || view === "workweek") return "threeday";
  return PHONE_VIEWS.includes(view) ? view : "agenda";
}

interface Range {
  days: LocalDate[];
  first: LocalDate;
  last: LocalDate;
  weeks?: LocalDate[][];
  month?: string;
}

export function rangeFor(view: CalendarView, anchor: LocalDate, prefs: Pick<CalendarPrefs, "firstDay" | "weekend">, agendaDays = 30): Range {
  const span = (first: LocalDate, count: number) => Array.from({ length: count }, (_, index) => addDays(first, index));
  switch (view) {
    case "day":
      return { days: [anchor], first: anchor, last: anchor };
    case "threeday": {
      const days = span(anchor, 3);
      return { days, first: anchor, last: days[2]! };
    }
    case "workweek": {
      const days = span(startOfWeek(anchor, prefs.firstDay), 7).filter((day) => !prefs.weekend.includes(dayOfWeek(day)));
      return { days, first: days[0]!, last: days[days.length - 1]! };
    }
    case "week": {
      const days = span(startOfWeek(anchor, prefs.firstDay), 7);
      return { days, first: days[0]!, last: days[6]! };
    }
    case "month": {
      const month = startOfMonth(anchor);
      const first = startOfWeek(month, prefs.firstDay);
      const lastOfMonth = addDays(addMonths(month, 1), -1);
      const weeks = Math.min(6, Math.ceil((daysBetween(first, lastOfMonth) + 1) / 7));
      const grid = monthWeeks(first, weeks);
      return { days: grid.flat(), first, last: grid[weeks - 1]![6]!, weeks: grid, month: month.slice(0, 7) };
    }
    case "agenda":
    default: {
      const days = span(anchor, agendaDays);
      return { days, first: anchor, last: days[days.length - 1]! };
    }
  }
}

export function stepAnchor(view: CalendarView, anchor: LocalDate, delta: number): LocalDate {
  switch (view) {
    case "day":
      return addDays(anchor, delta);
    case "threeday":
      return addDays(anchor, 3 * delta);
    case "month":
      return addMonths(startOfMonth(anchor), delta);
    case "agenda":
      return addDays(anchor, 7 * delta);
    default:
      return addDays(anchor, 7 * delta);
  }
}

type Ask = { kind: "choice"; action: "edit" | "delete"; choices: RecurrenceChoice[]; resolve: (choice: RecurrenceChoice | null) => void } | { kind: "schedule"; schedule: ScheduleKind; count: number; resolve: (answer: "send" | "skip" | null) => void } | { kind: "confirm"; title: string; body: string; label: string; resolve: (ok: boolean) => void };

type EditorState = {
  title: string;
  draft: EventDraft;
  /** Existing event: the instance or event as loaded, and its series. */
  original?: CalendarEvent;
  view?: ViewEvent;
  series?: SeriesContext;
  error: string | null;
  busy: boolean;
};

type CalendarDialog =
  | { kind: "new" }
  | { kind: "rename"; calendar: CalendarRef }
  | { kind: "color"; calendar: CalendarRef }
  | { kind: "share"; calendar: CalendarRef }
  | { kind: "delete"; calendar: CalendarRef; error: string | null }
  | { kind: "connect" };


export default function CalendarModule() {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const settings = useSettings();
  const prefs = useCalendarPrefs();
  const { me } = useSession();
  const authLost = useAuthLost();
  const toast = useToast();
  const { searchText, setSearchPlaceholder } = useShell();

  const onError = useCallback((error: unknown) => {
    if (!authLost(error)) toast(i18n._(requestErrorMessage(error)));
  }, [authLost, toast, i18n]);
  const [store] = useState(() => new CalendarStore(jmap, me.accountId));
  useEffect(() => store.setErrorHandler(onError), [store, onError]);

  const status = useCalendarState(store, (state) => state.status);
  const accounts = useCalendarState(store, (state) => state.accounts);
  const calendarsByAccount = useCalendarState(store, (state) => state.calendars);
  const owners = useCalendarState(store, (state) => state.owners);
  const identities = useCalendarState(store, (state) => state.identities);
  const eventsStatus = useCalendarState(store, (state) => state.eventsStatus);
  const rawEvents = useCalendarState(store, (state) => state.events);
  const rules = useCalendarState(store, (state) => state.rules);
  const search = useCalendarState(store, (state) => state.search);
  const davUrl = useCalendarState(store, (state) => state.davUrl);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const todayDate = today(prefs.zone, now);
  const [phoneView, setPhoneView] = useState<CalendarView>("agenda");
  const views = narrow ? PHONE_VIEWS : DESKTOP_VIEWS;
  const chosen = narrow ? phoneView : settings.calendarView;
  const view: CalendarView = views.includes(chosen) ? chosen : narrow ? "agenda" : "week";
  const setView = (next: CalendarView) => {
    if (narrow) setPhoneView(phoneViewFor(next));
    else if (DESKTOP_VIEWS.includes(next)) updateSettings({ calendarView: next });
  };
  const [anchor, setAnchor] = useState<LocalDate>(todayDate);
  const [agendaDays, setAgendaDays] = useState(30);
  const range = useMemo(() => rangeFor(view, anchor, prefs, agendaDays), [view, anchor, prefs, agendaDays]);

  const [popover, setPopover] = useState<{ key: string; anchor: HTMLElement } | null>(null);
  const [more, setMore] = useState<{ day: LocalDate; anchor: HTMLElement } | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [dialog, setDialog] = useState<CalendarDialog | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [stripOpen, setStripOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const pending = useRef<{ timer: number; send: () => Promise<void> } | null>(null);
  const [preview, setPreview] = useState<{ key: string; start: number; end: number; allDay: boolean; firstDay: LocalDate; lastDay: LocalDate } | null>(null);
  const swipe = useRef<{ x: number; y: number; id: number } | null>(null);

  const announce = (text: string) => {
    setAnnouncement("");
    requestAnimationFrame(() => setAnnouncement(text));
  };

  // Loading --------------------------------------------------------------------

  useEffect(() => {
    store.start().catch(store.report);
    const stop = startPolling({ refresh: () => store.refresh(), onError: store.report });
    const onFocus = () => void store.refreshOnFocus().catch(store.report);
    window.addEventListener("focus", onFocus);
    return () => {
      stop();
      window.removeEventListener("focus", onFocus);
    };
  }, [store]);

  useEffect(() => {
    if (status !== "ready") return;
    store.setRange({ first: range.first, last: range.last, zone: prefs.zone }).catch(store.report);
  }, [store, status, range.first, range.last, prefs.zone]);

  useEffect(() => {
    setSearchPlaceholder(t`Search events`);
  }, [setSearchPlaceholder, t]);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (searchText.trim()) store.search(searchText).catch(store.report);
      else store.clearSearch();
    }, 300);
    return () => clearTimeout(timer);
  }, [searchText, store, status, range.first]);

  // Calendars and events ---------------------------------------------------------

  const calendars = useMemo(() => calendarRefs(accounts, calendarsByAccount, owners), [accounts, calendarsByAccount, owners]);
  const calendarFor = useCallback(
    (accountId: string, event: Pick<CalendarEvent, "calendarIds">) => calendars.find((ref) => ref.accountId === accountId && event.calendarIds?.[ref.calendar.id]),
    [calendars],
  );
  const addresses = useMemo(() => identities.map((identity) => identity.calendarAddress.replace(/^mailto:/i, "").toLowerCase()), [identities]);
  const build = useCallback(
    (source: Record<string, CalendarEvent[]>) =>
      Object.entries(source).flatMap(([accountId, list]) =>
        list.flatMap((event) => {
          const calendar = calendarFor(accountId, event);
          return calendar ? [toViewEvent(accountId, event, calendar, prefs.zone, addresses)] : [];
        }),
      ),
    [calendarFor, prefs.zone, addresses],
  );
  const allEvents = useMemo(() => build(rawEvents), [build, rawEvents]);
  const events = useMemo(() => {
    const shown = allEvents.filter((view) => view.calendar.calendar.isVisible && view.calendar.calendar.isSubscribed && (settings.showDeclined || view.myStatus !== "declined"));
    if (!preview) return shown;
    return shown.map((view) => (view.key === preview.key ? { ...view, ...preview, inStrip: preview.allDay || preview.end - preview.start >= DAY } : view));
  }, [allEvents, settings.showDeclined, preview]);
  const searchEvents = useMemo(() => (search ? sortEvents(build(search.events)) : []), [build, search]);
  const eventDays = useMemo(() => {
    const days = new Set<LocalDate>();
    for (const view of events) for (let day = view.firstDay; day <= view.lastDay && days.size < 2000; day = addDays(day, 1)) days.add(day);
    return days;
  }, [events]);
  const writable = calendars.filter((ref) => ref.writable && ref.calendar.isSubscribed);
  const defaultCalendar = (writable.find((ref) => ref.isOwn && ref.calendar.isDefault) ?? writable[0])?.key ?? "";
  const ruleText = useCallback((view: ViewEvent) => ruleTextFor(view, rules, prefs.locale), [rules, prefs.locale]);

  // Open requests from mail ("View in calendar").
  const [openRequest, setOpenRequest] = useState(() => pendingOpenEventRequest());
  // The event is looked for only once the view has moved to its day: a
  // popover opened before that would be dropped when the grid re-renders.
  const [openAnchored, setOpenAnchored] = useState(false);
  useEffect(() => {
    if (!openRequest || status !== "ready") return;
    const accountId = openRequest.accountId ?? store.ownAccountId;
    let cancelled = false;
    void store
      .getEvent(accountId, openRequest.eventId, ["id", "start", "timeZone", "utcStart", "showWithoutTime"])
      .then((event) => {
        if (cancelled) return;
        if (!event) {
          settleOpenEventRequest(openRequest);
          setOpenRequest(null);
          return;
        }
        const day = event.showWithoutTime ? localDateOf(event.start) : localDateOf(toLocal(Date.parse(event.utcStart), prefs.zone));
        setAnchor(day);
        if (!narrow && settings.calendarView !== "month") updateSettings({ calendarView: WEEK });
        setOpenAnchored(true);
      })
      .catch(store.report);
    return () => {
      cancelled = true;
    };
  }, [openRequest, status]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!openRequest || !openAnchored || eventsStatus !== "ready") return;
    const accountId = openRequest.accountId ?? store.ownAccountId;
    const match = events.find((view) => view.accountId === accountId && (view.event.id === openRequest.eventId || view.event.baseEventId === openRequest.eventId));
    if (!match) return;
    const element = eventElement(match.key);
    if (element) {
      settleOpenEventRequest(openRequest);
      setOpenRequest(null);
      setOpenAnchored(false);
      element.focus();
      setPopover({ key: match.key, anchor: element });
    }
  }, [openRequest, openAnchored, eventsStatus, events, store]);

  // Questions ---------------------------------------------------------------------

  const askChoice = (action: "edit" | "delete", choices: RecurrenceChoice[]) => new Promise<RecurrenceChoice | null>((resolve) => setAsk({ kind: "choice", action, choices, resolve }));
  const askSchedule = (schedule: ScheduleKind, count: number) => new Promise<"send" | "skip" | null>((resolve) => setAsk({ kind: "schedule", schedule, count, resolve }));
  const askConfirm = (title: string, body: string, label: string) => new Promise<boolean>((resolve) => setAsk({ kind: "confirm", title, body, label, resolve }));

  const setErrorText = (error: unknown): string => {
    if (error instanceof CalendarSetError) {
      const { type, description, properties } = error.setError;
      if (type === "forbidden") return description ? t`Not allowed: ${description}` : t`You are not allowed to make this change.`;
      if (type === "invalidProperties") {
        const fields = (properties ?? []).join(", ");
        return fields ? t`Some details were refused: ${fields}.` : t`Some details were refused.`;
      }
      if (type === "overQuota") return t`This calendar is full.`;
      if (type === "tooLarge") return t`The event is too large.`;
      if (type === "notFound") return t`The event no longer exists.`;
      return t`The change was refused (${type}).`;
    }
    return i18n._(requestErrorMessage(error));
  };

  /** Sends a pending move now (another action starts). */
  const flush = useCallback(async () => {
    const current = pending.current;
    if (!current) return;
    pending.current = null;
    window.clearTimeout(current.timer);
    await current.send();
  }, []);
  useEffect(() => () => void flush(), [flush]);

  /** The base event of an instance, with what the edit requests need. */
  const seriesOf = async (view: ViewEvent, instance?: CalendarEvent): Promise<SeriesContext | undefined> => {
    if (!view.event.baseEventId) return undefined;
    const base = await store.getEvent(view.accountId, view.event.baseEventId);
    if (!base) return undefined;
    const current = instance ?? view.event;
    return { instance: { id: current.id, start: current.start, recurrenceId: current.recurrenceId, baseEventId: current.baseEventId }, base };
  };

  const scheduledByMe = (event: Pick<CalendarEvent, "participants" | "isOrigin">) => event.isOrigin !== false && hasAttendees(event);

  /** Runs one change: recurrence choice, scheduling question, request. Returns false when cancelled. */
  const change = async (view: ViewEvent, patch: PatchObject, original: CalendarEvent, series?: SeriesContext): Promise<boolean> => {
    let choice: RecurrenceChoice | null = null;
    if (series) {
      const choices = recurrenceChoices(series, patch);
      choice = choices.length === 1 ? choices[0]! : await askChoice("edit", choices);
      if (!choice) return false;
    }
    let send = true;
    if (scheduledByMe(original)) {
      const answer = await askSchedule("update", attendeeCount(original));
      if (!answer) return false;
      send = answer === "send";
    }
    if (series && choice) {
      let priorCount: number | undefined;
      if (choice === "following" && typeof series.base.recurrenceRule?.count === "number") {
        priorCount = await store.countBefore(view.accountId, series.base.uid, series.base.start, series.instance.recurrenceId ?? series.instance.start, series.base.timeZone ?? prefs.zone);
      }
      await store.setEvents(editInstanceRequest(choice, series, patch, { accountId: view.accountId, sendSchedulingMessages: send, newUid: crypto.randomUUID(), priorCount }));
    } else {
      await store.setEvents({ accountId: view.accountId, sendSchedulingMessages: send, update: { [view.event.id]: patch } });
    }
    return true;
  };

  // Actions -------------------------------------------------------------------------

  const openEvent = (view: ViewEvent, element: HTMLElement) => {
    void flush();
    setPopover({ key: view.key, anchor: element });
  };

  const editEvent = async (view: ViewEvent) => {
    await flush();
    setPopover(null);
    try {
      const full = await store.getEvent(view.accountId, view.event.id, FULL_PROPERTIES);
      if (!full) return;
      const series = await seriesOf(view, full);
      setEditor({ title: t`Edit event`, draft: eventToDraft(full, view.calendar.key, prefs.zone), original: full, view, series, error: null, busy: false });
    } catch (error) {
      store.report(error);
    }
  };

  const newEvent = (draft?: Partial<EventDraft>) => {
    void flush();
    const start = toLocal(Math.ceil(now / (30 * 60_000)) * 30 * 60_000, prefs.zone);
    const base: EventDraft = {
      title: "",
      description: "",
      location: "",
      allDay: false,
      start: anchor === todayDate ? start : atMinutes(anchor, 9 * 60),
      end: anchor === todayDate ? toLocal(Math.ceil(now / (30 * 60_000)) * 30 * 60_000 + 3_600_000, prefs.zone) : atMinutes(anchor, 10 * 60),
      timeZone: prefs.zone,
      recurrenceRule: null,
      calendarKey: defaultCalendar,
      participants: null,
      alerts: defaultAlerts(settings.defaultReminderMinutes, false),
      freeBusyStatus: "busy",
      privacy: "public",
      ...draft,
    };
    if (draft?.allDay) base.alerts = defaultAlerts(settings.defaultReminderMinutes, true);
    setEditor({ title: t`New event`, draft: base, error: null, busy: false });
  };

  const selectionDraft = (current: Selection, title: string, calendarKey: string): Partial<EventDraft> =>
    current.allDay
      ? { title, calendarKey, allDay: true, start: midnight(current.firstDay), end: midnight(current.lastDay), timeZone: null, alerts: defaultAlerts(settings.defaultReminderMinutes, true) }
      : { title, calendarKey, allDay: false, start: toLocal(current.start, prefs.zone), end: toLocal(current.end, prefs.zone), timeZone: prefs.zone };

  const saveEditor = async (draft: EventDraft) => {
    if (!editor) return;
    const ref = calendars.find((candidate) => candidate.key === draft.calendarKey);
    if (!ref) return;
    setEditor({ ...editor, draft, busy: true, error: null });
    try {
      if (!editor.original || !editor.view) {
        const body = createEvent(draft, ref.calendar.id, prefs.zone);
        let send = true;
        const count = Object.values(draft.participants ?? {}).filter((participant) => !participant.isOwner).length;
        if (count > 0) {
          const answer = await askSchedule("invite", count);
          if (!answer) {
            setEditor((current) => current && { ...current, busy: false });
            return;
          }
          send = answer === "send";
        }
        await store.setEvents({ accountId: ref.accountId, sendSchedulingMessages: send, create: { e1: body } });
        const title = draft.title.trim() || t`(no title)`;
        announce(t`${title} created`);
        toast(t`Event created`);
      } else {
        const original = editor.original;
        const next = draftToEvent(draft, prefs.zone);
        const before = Object.fromEntries(Object.keys(next).map((key) => [key, original[key as keyof CalendarEvent] ?? null])) as Partial<CalendarEvent>;
        const patch = diffEvent(before, next);
        if (draft.calendarKey !== editor.view.calendar.key) patch.calendarIds = { [ref.calendar.id]: true };
        if (Object.keys(patch).length === 0) {
          setEditor(null);
          return;
        }
        const done = await change(editor.view, patch, original, editor.series);
        if (!done) {
          setEditor((current) => current && { ...current, busy: false });
          return;
        }
        toast(t`Event saved`);
      }
      setEditor(null);
    } catch (error) {
      setEditor((current) => current && { ...current, busy: false, error: setErrorText(error) });
    }
  };

  const deleteEvent = async (view: ViewEvent) => {
    await flush();
    setPopover(null);
    try {
      const title = eventTitle(view);
      if (view.isInvitation) {
        const series = await seriesOf(view);
        let request;
        if (series) {
          const choice = await askChoice("delete", recurrenceChoices(series).filter((value) => value !== "following"));
          if (!choice) return;
          request = deleteInstanceRequest(choice, series, { accountId: view.accountId, sendSchedulingMessages: true });
        } else {
          if (!(await askConfirm(t`Decline and remove “${title}”?`, t`The organizer is told you declined, and the event is removed from your calendar.`, t`Decline and remove`))) return;
          request = { accountId: view.accountId, sendSchedulingMessages: true, destroy: [view.event.id] };
        }
        await store.setEvents(request);
      } else {
        const series = await seriesOf(view);
        let choice: RecurrenceChoice | null = null;
        if (series) {
          const choices = recurrenceChoices(series);
          choice = await askChoice("delete", choices);
          if (!choice) return;
        }
        let send = true;
        if (scheduledByMe(view.event)) {
          const answer = await askSchedule("cancel", attendeeCount(view.event));
          if (!answer) return;
          send = answer === "send";
        } else if (!series && !(await askConfirm(t`Delete “${title}”?`, t`The event is deleted here and on your devices.`, t`Delete`))) {
          return;
        }
        if (series && choice) await store.setEvents(deleteInstanceRequest(choice, series, { accountId: view.accountId, sendSchedulingMessages: send }));
        else await store.setEvents({ accountId: view.accountId, sendSchedulingMessages: send, destroy: [view.event.id] });
      }
      announce(t`${title} deleted`);
      toast(t`Event deleted`);
    } catch (error) {
      toast(setErrorText(error));
    }
  };

  const respond = async (view: ViewEvent, value: ParticipationStatus) => {
    await flush();
    const mine = myParticipant(view.event, addresses);
    if (!mine) return;
    try {
      const patch = { [statusPath(mine[0])]: value };
      const series = await seriesOf(view);
      if (series) {
        const choice = await askChoice("edit", recurrenceChoices(series, patch).filter((candidate) => candidate !== "following"));
        if (!choice) return;
        await store.setEvents(editInstanceRequest(choice, series, patch, { accountId: view.accountId, sendSchedulingMessages: true, newUid: crypto.randomUUID() }));
      } else {
        await store.setEvents({ accountId: view.accountId, sendSchedulingMessages: true, update: { [view.event.id]: patch } });
      }
      toast(value === "accepted" ? t`Accepted` : value === "tentative" ? t`Answered tentative` : t`Declined`);
    } catch (error) {
      toast(setErrorText(error));
    }
  };

  /** A move or resize: shown at once, sent after five seconds unless undone. */
  const place = async (view: ViewEvent, placement: Placement) => {
    await flush();
    if (!view.editable) return;
    const patch = placementPatch(view.event, placement, prefs.zone);
    let series: SeriesContext | undefined;
    try {
      series = await seriesOf(view);
    } catch (error) {
      store.report(error);
      return;
    }
    const startMs = placement.allDay ? toInstant(midnight(placement.firstDay), prefs.zone) : placement.start;
    const previewValue = placement.allDay
      ? { key: view.key, start: startMs, end: toInstant(midnight(addDays(placement.lastDay, 1)), prefs.zone), allDay: true, firstDay: placement.firstDay, lastDay: placement.lastDay }
      : { key: view.key, start: placement.start, end: placement.end, allDay: false, firstDay: localDateOf(toLocal(placement.start, prefs.zone)), lastDay: localDateOf(toLocal(Math.max(placement.start, placement.end - 1), prefs.zone)) };
    // Questions first, then the undo window.
    let choice: RecurrenceChoice | null = null;
    if (series) {
      const choices = recurrenceChoices(series, patch);
      choice = await askChoice("edit", choices);
      if (!choice) return;
    }
    let send = true;
    if (scheduledByMe(view.event)) {
      const answer = await askSchedule("update", attendeeCount(view.event));
      if (!answer) return;
      send = answer === "send";
    }
    setPreview(previewValue);
    const title = eventTitle(view);
    announce(movedText(title, previewValue.start, placement.allDay, prefs));
    const sendNow = async () => {
      try {
        if (series && choice) {
          let priorCount: number | undefined;
          if (choice === "following" && typeof series.base.recurrenceRule?.count === "number") {
            priorCount = await store.countBefore(view.accountId, series.base.uid, series.base.start, series.instance.recurrenceId ?? series.instance.start, series.base.timeZone ?? prefs.zone);
          }
          await store.setEvents(editInstanceRequest(choice, series, patch, { accountId: view.accountId, sendSchedulingMessages: send, newUid: crypto.randomUUID(), priorCount }));
        } else {
          await store.setEvents({ accountId: view.accountId, sendSchedulingMessages: send, update: { [view.event.id]: patch } });
        }
      } catch (error) {
        toast(setErrorText(error));
      } finally {
        setPreview((current) => (current?.key === view.key ? null : current));
      }
    };
    const timer = window.setTimeout(() => {
      if (pending.current?.timer === timer) {
        pending.current = null;
        void sendNow();
      }
    }, undoWindow.ms);
    pending.current = { timer, send: sendNow };
    toast(t`${title} moved`, {
      duration: undoWindow.ms,
      action: {
        label: t`Undo`,
        onClick: () => {
          if (pending.current?.timer !== timer) return;
          window.clearTimeout(timer);
          pending.current = null;
          setPreview(null);
          announce(t`Move undone`);
        },
      },
    });
  };

  const quickSave = async (title: string, calendarKey: string) => {
    if (!selection) return;
    const ref = calendars.find((candidate) => candidate.key === calendarKey);
    const current = selection;
    setSelection(null);
    if (!ref) return;
    const draft: EventDraft = {
      title,
      description: "",
      location: "",
      recurrenceRule: null,
      participants: null,
      alerts: defaultAlerts(settings.defaultReminderMinutes, current.allDay),
      freeBusyStatus: "busy",
      privacy: "public",
      ...(selectionDraft(current, title, calendarKey) as Pick<EventDraft, "allDay" | "start" | "end" | "timeZone" | "calendarKey">),
    };
    try {
      await store.setEvents({ accountId: ref.accountId, sendSchedulingMessages: false, create: { e1: createEvent(draft, ref.calendar.id, prefs.zone) } });
      const name = title.trim() || t`(no title)`;
      announce(t`${name} created`);
    } catch (error) {
      toast(setErrorText(error));
    }
  };

  const handlers: GridHandlers = {
    onOpen: openEvent,
    onEdit: (view) => void editEvent(view),
    onDelete: (view) => void deleteEvent(view),
    onSelect: (next) => {
      void flush();
      setPopover(null);
      setSelection(next);
    },
    onPlace: (view, placement) => void place(view, placement),
    onNavigate: (delta) => setAnchor((current) => stepAnchor(view, current, delta)),
    onMore: (day, element) => setMore({ day, anchor: element }),
    onDayClick: (day) => {
      setAnchor(day);
      setView(narrow ? "agenda" : "day");
    },
  };

  // Calendar list actions ---------------------------------------------------------------

  const calendarAction = (calendar: CalendarRef, action: CalendarAction) => {
    if (action === "rename") setDialog({ kind: "rename", calendar });
    else if (action === "color") setDialog({ kind: "color", calendar });
    else if (action === "share") setDialog({ kind: "share", calendar });
    else if (action === "delete") setDialog({ kind: "delete", calendar, error: null });
    else if (action === "default") store.setDefaultCalendar(calendar.calendar.id).catch((error) => toast(setErrorText(error)));
    else if (action === "unsubscribe") {
      const name = calendar.calendar.name;
      store
        .updateCalendar(calendar.accountId, calendar.calendar.id, { isSubscribed: false })
        .then(() => toast(t`${name} removed from your list`))
        .catch((error) => toast(setErrorText(error)));
    }
  };

  // Keyboard -----------------------------------------------------------------------------

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const action = calendarShortcutFor(event);
      if (!action) return;
      if (document.querySelector("[role=dialog], .MuiPopover-root, .MuiMenu-root, .MuiDrawer-modal")) return;
      event.preventDefault();
      switch (action) {
        case "day":
          setView("day");
          break;
        case "workweek":
          setView(narrow ? "threeday" : "workweek");
          break;
        case "week":
          setView(narrow ? "threeday" : "week");
          break;
        case "month":
          setView("month");
          break;
        case "today":
          setAnchor(todayDate);
          break;
        case "next":
          setAnchor((current) => stepAnchor(view, current, 1));
          break;
        case "previous":
          setAnchor((current) => stepAnchor(view, current, -1));
          break;
        case "new":
          newEvent();
          break;
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });

  // Rendering -----------------------------------------------------------------------------

  const monthMode = view === "month";
  const rangeLabel = monthMode ? formatRangeLabel(addDays(range.first, 7), addDays(range.first, 7), prefs, true) : formatRangeLabel(range.first, range.last, prefs);
  const viewName = i18n._(VIEW_LABELS[view]);
  const gridLabel = t`${viewName}: ${rangeLabel}`;
  const popoverView = popover ? (events.find((candidate) => candidate.key === popover.key) ?? allEvents.find((candidate) => candidate.key === popover.key)) : undefined;
  const searching = Boolean(search && searchText.trim());

  const main = (
    <Box sx={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", position: "relative" }}>
      {(eventsStatus === "loading" || status === "loading" || search?.status === "loading") && (
        <LinearProgress aria-label={t`Loading events`} sx={{ position: "absolute", top: 0, insetInline: 0, zIndex: 5, height: 2 }} />
      )}
      {(eventsStatus === "error" || status === "error") && (
        <Alert
          severity="error"
          sx={{ m: 1 }}
          action={
            <Button color="inherit" size="small" onClick={() => (status === "error" ? store.start() : store.reloadEvents()).catch(store.report)}>
              {t`Retry`}
            </Button>
          }
        >
          {t`The calendar could not be loaded.`}
        </Alert>
      )}
      {searching && search ? (
        <>
          <Typography component="h2" sx={{ px: 2, py: 1, fontWeight: 600 }}>
            {t`Results for “${search.text}”`}
          </Typography>
          <AgendaView
            first={addDays(range.first, -180)}
            last={addDays(range.last, 180)}
            events={searchEvents}
            prefs={prefs}
            today={todayDate}
            label={t`Search results`}
            rules={ruleText}
            onOpen={openEvent}
            onlyWithEvents
          />
        </>
      ) : monthMode && range.weeks ? (
        <MonthView weeks={range.weeks} month={range.month!} events={events} prefs={prefs} today={todayDate} label={gridLabel} rules={ruleText} selection={selection?.allDay ? selection : null} compact={narrow} handlers={handlers} />
      ) : view === "agenda" ? (
        <AgendaView first={range.first} last={range.last} events={events} prefs={prefs} today={todayDate} label={gridLabel} rules={ruleText} onOpen={openEvent} onEndReached={() => setAgendaDays((days) => Math.min(days + 30, 360))} />
      ) : (
        <TimeGrid days={range.days} events={events} prefs={prefs} today={todayDate} now={now} label={gridLabel} rules={ruleText} selection={selection} touch={narrow} handlers={handlers} />
      )}
    </Box>
  );

  const list = (
    <CalendarList
      calendars={calendars}
      loading={status === "loading"}
      canCreate={accounts.some((account) => account.isPersonal && account.capability.mayCreateCalendar)}
      onToggle={(calendar) => store.updateCalendar(calendar.accountId, calendar.calendar.id, { isVisible: !calendar.calendar.isVisible }).catch((error) => toast(setErrorText(error)))}
      onAction={(calendar, action) => {
        setDrawer(false);
        calendarAction(calendar, action);
      }}
      onAdd={() => setDialog({ kind: "new" })}
      onConnect={() => setDialog({ kind: "connect" })}
    />
  );
  const mini = (
    <MiniMonth
      anchor={anchor}
      prefs={prefs}
      today={todayDate}
      selected={monthMode ? [`${range.month}-01`, addDays(addMonths(`${range.month}-01`, 1), -1)] : [range.first, range.last]}
      eventDays={eventDays}
      onPick={(day) => {
        setAnchor(day);
        setDrawer(false);
        if (narrow && view === "month") setView("agenda");
      }}
    />
  );

  const surface = { backgroundColor: c.surface, borderRadius: { xs: 0, md: 4 }, overflow: "hidden" as const, minHeight: 0 };

  const overlays: ReactNode = (
    <>
      <Box role="status" aria-live="polite" sx={VISUALLY_HIDDEN}>
        {announcement}
      </Box>
      {popoverView && popover && (
        <EventPopover
          view={popoverView}
          anchor={popover.anchor}
          store={store}
          prefs={prefs}
          onClose={() => setPopover(null)}
          onEdit={(target) => void editEvent(target)}
          onDelete={(target) => void deleteEvent(target)}
          onRespond={(target, value) => {
            setPopover(null);
            void respond(target, value);
          }}
        />
      )}
      {more && (
        <Popover open anchorEl={more.anchor} onClose={() => setMore(null)} slotProps={{ paper: { role: "dialog", "aria-label": longDay(more.day, prefs), sx: { p: 1.5, width: 300, borderRadius: 3 } } as object }}>
          <Typography component="h2" sx={{ fontWeight: 600, mb: 1, px: 0.5 }}>
            {longDay(more.day, prefs)}
          </Typography>
          <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
            {sortEvents(eventsOnDay(events, more.day)).map((view) => (
              <EventBlock
                key={view.key}
                view={view}
                variant={view.inStrip ? "bar" : "chip"}
                label={eventLabel(view, prefs, ruleText(view) ? { text: ruleText(view)! } : null)}
                time={view.inStrip ? undefined : timeText(view, prefs, more.day)}
                onClick={(event) => {
                  const element = eventElement(view.key) ?? event.currentTarget;
                  setMore(null);
                  openEvent(view, element);
                }}
              />
            ))}
          </Box>
        </Popover>
      )}
      {selection && (
        <QuickCreate
          selection={selection}
          calendars={writable}
          defaultCalendar={defaultCalendar}
          prefs={prefs}
          onSave={(title, calendarKey) => void quickSave(title, calendarKey)}
          onMore={(title, calendarKey) => {
            const current = selection;
            setSelection(null);
            newEvent(selectionDraft(current, title, calendarKey));
          }}
          onClose={() => setSelection(null)}
        />
      )}
      {editor && (
        <EventEditor
          title={editor.title}
          initial={editor.draft}
          calendars={editor.view ? writable.filter((ref) => ref.accountId === editor.view!.accountId && (ref.isOwn || !hasAttendees(editor.original ?? { participants: null }))) : writable}
          prefs={prefs}
          store={store}
          identities={identities}
          uid={editor.original?.uid}
          busy={editor.busy}
          error={editor.error}
          onSave={(draft) => void saveEditor(draft)}
          onCancel={() => setEditor(null)}
        />
      )}
      {ask?.kind === "choice" && (
        <RecurrenceChoiceDialog
          action={ask.action}
          choices={ask.choices}
          onChoose={(choice) => {
            setAsk(null);
            ask.resolve(choice);
          }}
          onClose={() => {
            setAsk(null);
            ask.resolve(null);
          }}
        />
      )}
      {ask?.kind === "schedule" && (
        <ScheduleDialog
          kind={ask.schedule}
          count={ask.count}
          onAnswer={(answer) => {
            setAsk(null);
            ask.resolve(answer);
          }}
        />
      )}
      {ask?.kind === "confirm" && (
        <ConfirmDialog
          open
          title={ask.title}
          confirmLabel={ask.label}
          danger
          onConfirm={() => {
            setAsk(null);
            ask.resolve(true);
          }}
          onClose={() => {
            setAsk(null);
            ask.resolve(false);
          }}
        >
          {ask.body}
        </ConfirmDialog>
      )}
      {dialog?.kind === "new" && (
        <CalendarNameDialog
          title={t`New calendar`}
          initial=""
          submitLabel={t`Create`}
          withColor={PRESET_COLORS[calendars.length % PRESET_COLORS.length]}
          onClose={() => setDialog(null)}
          onSubmit={async (name, color) => {
            try {
              await store.createCalendar({ name, ...(color ? { color } : {}) });
              setDialog(null);
              return null;
            } catch (error) {
              return setErrorText(error);
            }
          }}
        />
      )}
      {dialog?.kind === "rename" && (
        <CalendarNameDialog
          title={t`Rename calendar`}
          initial={dialog.calendar.calendar.name}
          submitLabel={t`Rename`}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            try {
              await store.updateCalendar(dialog.calendar.accountId, dialog.calendar.calendar.id, { name });
              setDialog(null);
              return null;
            } catch (error) {
              return setErrorText(error);
            }
          }}
        />
      )}
      {dialog?.kind === "color" && (
        <ColorDialog
          name={dialog.calendar.calendar.name}
          initial={dialog.calendar.color}
          onClose={() => setDialog(null)}
          onSave={(color) => {
            const target = dialog.calendar;
            setDialog(null);
            store.updateCalendar(target.accountId, target.calendar.id, { color }).catch((error) => toast(setErrorText(error)));
          }}
        />
      )}
      {dialog?.kind === "share" && <ShareDialogLoader calendar={dialog.calendar} store={store} calendars={calendars} onClose={() => setDialog(null)} />}
      {dialog?.kind === "delete" && (
        <DeleteCalendarDialog
          name={dialog.calendar.calendar.name}
          error={dialog.error}
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const target = dialog.calendar;
            store
              .destroyCalendar(target.calendar.id, true)
              .then(() => {
                setDialog(null);
                const name = target.calendar.name;
                toast(t`${name} deleted`);
              })
              .catch((error) => setDialog({ kind: "delete", calendar: target, error: setErrorText(error) }));
          }}
        />
      )}
      {dialog?.kind === "connect" && <ConnectDeviceDialog davUrl={new URL(davUrl ?? DEFAULT_DAV_URL, window.location.origin).href} username={me.username} onClose={() => setDialog(null)} />}
    </>
  );

  if (narrow) {
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "touch" && view === "day") swipe.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
    };
    const onPointerUp = (event: PointerEvent) => {
      const start = swipe.current;
      swipe.current = null;
      if (!start || start.id !== event.pointerId) return;
      const dx = (event.clientX - start.x) * (theme.direction === "rtl" ? -1 : 1);
      if (Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(event.clientY - start.y) * 1.5) setAnchor((current) => stepAnchor(view, current, dx < 0 ? 1 : -1));
    };
    return (
      <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", position: "relative", ...surface }}>
        <CalendarCommandBar view={view} views={views} rangeLabel={rangeLabel} narrow busy={eventsStatus === "loading"} onNew={() => newEvent()} onToday={() => setAnchor(todayDate)} onStep={(delta) => setAnchor((current) => stepAnchor(view, current, delta))} onView={setView} onMenu={() => setDrawer(true)} />
        {view === "agenda" && (
          <Box sx={{ borderBottom: 1, borderColor: "divider" }}>
            <Button size="small" onClick={() => setStripOpen((open) => !open)} aria-expanded={stripOpen} endIcon={stripOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />} sx={{ mx: 1 }}>
              {stripOpen ? t`Hide month` : t`Show month`}
            </Button>
            {stripOpen && mini}
          </Box>
        )}
        <Box sx={{ flex: 1, minHeight: 0, display: "flex" }} onPointerDown={onPointerDown} onPointerUp={onPointerUp}>
          {main}
        </Box>
        <Fab color="primary" aria-label={t`New event`} onClick={() => newEvent()} sx={{ position: "absolute", insetInlineEnd: 16, bottom: 16, backgroundColor: c.primaryContainer, color: c.onPrimaryContainer, "&:hover": { backgroundColor: c.primaryContainer } }}>
          <AddIcon />
        </Fab>
        <Drawer open={drawer} onClose={() => setDrawer(false)} slotProps={{ paper: { sx: { width: 300, maxWidth: "85vw" }, "aria-label": t`Calendars and views` } as object }}>
          <Box sx={{ pt: 1 }}>
            <List aria-label={t`View`} dense>
              {views.map((candidate) => (
                <ListItemButton
                  key={candidate}
                  selected={candidate === view}
                  aria-current={candidate === view ? "true" : undefined}
                  onClick={() => {
                    setView(candidate);
                    setDrawer(false);
                  }}
                  sx={{ borderRadius: 999, mx: 1 }}
                >
                  <ListItemIcon sx={{ minWidth: 32 }}>{candidate === view ? <CheckIcon fontSize="small" /> : null}</ListItemIcon>
                  <ListItemText primary={i18n._(VIEW_LABELS[candidate])} />
                </ListItemButton>
              ))}
            </List>
            {mini}
            {list}
          </Box>
        </Drawer>
        {overlays}
      </Box>
    );
  }

  return (
    <Box sx={{ flex: 1, minWidth: 0, display: "flex", pb: 1, paddingInlineEnd: 1 }}>
      <Box sx={{ width: settings.calendarPaneWidth, flexShrink: 0, minWidth: 0, overflowY: "auto" }}>
        {mini}
        {list}
      </Box>
      <Splitter label={t`Resize the calendar pane`} value={settings.calendarPaneWidth} min={220} max={420} onChange={(value) => updateSettings({ calendarPaneWidth: value })} />
      <Box sx={{ flex: 1, display: "flex", flexDirection: "column", ...surface, marginInlineStart: 1 }}>
        <CalendarCommandBar
          view={view}
          views={views}
          rangeLabel={rangeLabel}
          narrow={false}
          busy={eventsStatus === "loading"}
          onNew={() => newEvent()}
          onToday={() => setAnchor(todayDate)}
          onStep={(delta) => setAnchor((current) => stepAnchor(view, current, delta))}
          onView={setView}
        />
        <Box sx={{ height: "1px", backgroundColor: c.outlineVariant, flexShrink: 0 }} />
        {main}
      </Box>
      {overlays}
    </Box>
  );
}

function ShareDialogLoader({ calendar, store, calendars, onClose }: { calendar: CalendarRef; store: CalendarStore; calendars: CalendarRef[]; onClose: () => void }) {
  // The dialog follows the calendar as the server answers each change.
  const current = calendars.find((candidate) => candidate.key === calendar.key) ?? calendar;
  return <ShareDialog calendar={current} store={store} onClose={onClose} />;
}
