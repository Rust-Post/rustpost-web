import { useLingui } from "@lingui/react/macro";
import EventOutlinedIcon from "@mui/icons-material/EventOutlined";
import WarningAmberOutlinedIcon from "@mui/icons-material/WarningAmberOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { CalendarEvent, Email, Invite, InviteAction, MailboxRole, ParticipationStatus } from "@rustpost/jmap-client";
export { hasInvitation } from "../calendar/invites.ts";
import { useEffect, useState } from "react";
import { jmap } from "../api.ts";
import { requestErrorMessage } from "../auth/problems.ts";
import { useSession } from "../auth/session.tsx";
import { DATE, formatDate, formatTime, longDay } from "../calendar/format.ts";
import { CALENDAR_MODULE, LATEST_PROPERTIES, addConflictQuery, answerAction, inviteTiming } from "../calendar/invites.ts";
import { PARTICIPATION_LABELS } from "../calendar/labels.ts";
import { useCalendarPrefs, type CalendarPrefs } from "../calendar/locale.ts";
import { requestOpenEvent } from "../calendar/navigation.ts";
import { localDateOf, parseUtc, toLocal } from "../calendar/time.ts";
import { useShell } from "../shell/ShellContext.tsx";
import { useToast } from "../shell/toasts.tsx";

type Shown = Pick<CalendarEvent, "title" | "start" | "timeZone" | "duration" | "showWithoutTime" | "locations" | "participants" | "uid">;

/** When an event happens, in the display zone. */
function eventWhen(event: Partial<Shown>, prefs: CalendarPrefs): { text: string; from: number; to: number } | null {
  const timing = inviteTiming(event, prefs.zone);
  if (!timing) return null;
  if (timing.allDay) {
    const first = longDay(timing.first, prefs);
    return { text: timing.first === timing.last ? first : `${first} – ${longDay(timing.last, prefs)}`, from: timing.from, to: timing.to };
  }
  const { from, to } = timing;
  const day = longDay(localDateOf(toLocal(from, prefs.zone)), prefs);
  const lastDay = localDateOf(toLocal(Math.max(from, to - 1), prefs.zone));
  const end = lastDay !== localDateOf(toLocal(from, prefs.zone)) ? `${formatDate(lastDay, prefs, DATE.weekdayDay)} ${formatTime(to, prefs)}` : formatTime(to, prefs);
  return { text: `${day}, ${formatTime(from, prefs)} – ${end}`, from, to };
}

/**
 * Above the body of a message that carries an invitation: what, when, where,
 * who, the situation, and the answers the server allows (section 8.3).
 */
export function InvitationBanner({ email, role }: { email: Email; role: MailboxRole | null }) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const narrow = useMediaQuery(theme.breakpoints.down("sm"));
  const { me } = useSession();
  const toast = useToast();
  const { openModule } = useShell();
  const prefs = useCalendarPrefs();
  const [invite, setInvite] = useState<Invite | null | "loading">("loading");
  const [latest, setLatest] = useState<Partial<CalendarEvent> | null>(null);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [done, setDone] = useState<InviteAction | null>(null);
  const [busy, setBusy] = useState(false);
  const accountId = me.accountId;

  useEffect(() => {
    let cancelled = false;
    jmap
      .call("CalendarInvite/get", { accountId, emailIds: [email.id] })
      .then((response) => !cancelled && setInvite(response.list[0] ?? null))
      .catch(() => !cancelled && setInvite(null));
    return () => {
      cancelled = true;
    };
  }, [accountId, email.id]);

  const current = invite && invite !== "loading" ? invite : null;
  // An updated invitation shows what is in the calendar now.
  useEffect(() => {
    if (!current || current.state !== "outdated" || !current.calendarEventId) return;
    let cancelled = false;
    jmap
      .call("CalendarEvent/get", { accountId, ids: [current.calendarEventId], properties: [...LATEST_PROPERTIES] })
      .then((response) => !cancelled && setLatest(response.list[0] ?? null))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [accountId, current]);

  const shown: Partial<Shown> = latest ?? current?.event ?? {};
  const when = current ? eventWhen(shown, prefs) : null;

  // A conflict note from the user's own events in that range.
  useEffect(() => {
    if (!current || !when || current.method !== "request" || current.state === "cancelled" || current.state === "notForMe") return;
    let cancelled = false;
    const batch = jmap.batch();
    const get = addConflictQuery(batch, accountId, when.from, when.to);
    batch
      .send()
      .then((result) => {
        if (cancelled) return;
        const list = result.get(get).list.filter(
          (event) => event.uid !== current.event.uid && event.status !== "cancelled" && event.freeBusyStatus !== "free" && !event.showWithoutTime && parseUtc(event.utcStart) < when.to && parseUtc(event.utcEnd) > when.from,
        );
        setConflicts(list.map((event) => event.title || t`(no title)`));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [accountId, current, when?.from, when?.to]); // eslint-disable-line react-hooks/exhaustive-deps

  if (invite === "loading") {
    return (
      <Box role="status" aria-label={t`Loading the invitation`} sx={{ mx: { xs: 2, md: 3 }, mb: 2 }}>
        <Skeleton variant="rounded" height={96} />
      </Box>
    );
  }
  if (!current) return null;

  const act = async (action: InviteAction) => {
    setBusy(true);
    try {
      const response = await jmap.call("CalendarInvite/act", { accountId, emailId: email.id, action });
      setInvite(response.invite);
      setDone(action);
    } catch (error) {
      toast(i18n._(requestErrorMessage(error)));
    } finally {
      setBusy(false);
    }
  };

  const participants = Object.values(shown.participants ?? {});
  const organizer = participants.find((participant) => participant.isOwner);
  const organizerName = organizer ? organizer.name || organizer.email || organizer.calendarAddress.replace(/^mailto:/i, "") : null;
  const location = Object.values(shown.locations ?? {})[0]?.name;
  const title = shown.title?.trim() || t`(no title)`;
  const junk = role === "junk";

  const notes: { text: string; warning?: boolean }[] = [];
  if (current.trust === "unverified") notes.push({ text: t`This sender could not be verified. Answer only if you expected this invitation.`, warning: true });
  if (junk) notes.push({ text: t`This message is in Junk; move it to respond.`, warning: true });
  if (current.state === "outdated" && current.method === "request") notes.push({ text: t`This invitation was updated: showing the latest.` });
  if (current.method === "cancel" || current.state === "cancelled") notes.push({ text: t`This event was cancelled.` });
  if (current.state === "notForMe") notes.push({ text: current.method === "reply" ? t`This answer is for an event you don't organize.` : t`This invitation is not addressed to you.` });
  if (current.method === "reply" && current.reply) {
    const name = current.reply.name || current.reply.calendarAddress.replace(/^mailto:/i, "");
    const status = current.reply.participationStatus;
    notes.push({ text: status === "accepted" ? t`${name} accepted.` : status === "declined" ? t`${name} declined.` : status === "tentative" ? t`${name} tentatively accepted.` : t`${name} answered.` });
    if (current.state === "applied") notes.push({ text: t`Your calendar already shows this answer.` });
  }
  if (current.method === "cancel" && current.state === "applied") notes.push({ text: t`Your calendar already shows it as cancelled.` });
  if (conflicts.length > 0) {
    const names = conflicts.slice(0, 3).join(", ");
    notes.push({ text: t`You have something else then: ${names}.` });
  }
  const myStatus = current.myParticipationStatus;
  const statusLabel = (status: ParticipationStatus) => i18n._(PARTICIPATION_LABELS[status]);
  const answered = myStatus && myStatus !== "needs-action" && current.method === "request" ? statusLabel(myStatus) : null;

  const actionLabels: Record<InviteAction, string> = {
    accept: t`Accept`,
    tentative: t`Tentative`,
    decline: t`Decline`,
    apply: t`Update my calendar`,
    remove: t`Remove from calendar`,
  };
  const doneLabels: Record<InviteAction, string> = {
    accept: t`Accepted`,
    tentative: t`Answered tentative`,
    decline: t`Declined`,
    apply: t`Your calendar is updated`,
    remove: t`Removed from your calendar`,
  };
  const actions = current.allowedActions;
  const answer = answerAction(myStatus);
  /** The current answer is the filled button; with none yet, the first one is. */
  const chosen = (action: InviteAction) => (answer ? action === answer : action === actions[0]);
  const showActions = !done && actions.length > 0;

  return (
    <Box
      component="section"
      aria-label={t`Invitation: ${title}`}
      sx={{ mx: { xs: 2, md: 3 }, mb: 2, p: 2, borderRadius: 3, backgroundColor: c.surfaceContainerLow, border: `1px solid ${c.outlineVariant}`, display: "flex", flexDirection: "column", gap: 1 }}
    >
      <Box sx={{ display: "flex", gap: 1.5, alignItems: "flex-start" }}>
        <Box aria-hidden sx={{ width: 40, height: 40, borderRadius: 2, backgroundColor: c.secondaryContainer, color: c.onSecondaryContainer, display: "grid", placeItems: "center", flexShrink: 0 }}>
          <EventOutlinedIcon />
        </Box>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography component="h3" dir="auto" sx={{ fontWeight: 700, fontSize: 16, overflowWrap: "anywhere", textDecoration: current.method === "cancel" ? "line-through" : undefined }}>
            {title}
          </Typography>
          {when && <Typography variant="body2">{when.text}</Typography>}
          {location && (
            <Typography variant="body2" color="text.secondary" dir="auto">
              {location}
            </Typography>
          )}
          {organizerName && (
            <Typography variant="body2" color="text.secondary">
              {t`Organizer: ${organizerName}`}
            </Typography>
          )}
        </Box>
      </Box>
      {notes.map((note) => (
        <Box key={note.text} sx={{ display: "flex", gap: 1, alignItems: "flex-start", color: note.warning ? c.error : c.onSurfaceVariant }}>
          {note.warning && <WarningAmberOutlinedIcon fontSize="small" sx={{ mt: "1px" }} aria-hidden />}
          <Typography variant="body2" sx={{ color: "inherit", fontWeight: note.warning ? 600 : 400 }}>
            {note.text}
          </Typography>
        </Box>
      ))}
      {answered && !done && (
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {t`Your answer: ${answered}`}
        </Typography>
      )}
      <Box role="status" sx={{ fontWeight: 600, fontSize: 14 }}>
        {done ? doneLabels[done] : ""}
      </Box>
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", flexDirection: narrow ? "column" : "row" }}>
        {showActions &&
          actions.map((action) => (
            <Button
              key={action}
              variant={chosen(action) ? "contained" : "outlined"}
              color={action === "remove" || action === "decline" ? "error" : "primary"}
              aria-pressed={action === "accept" ? myStatus === "accepted" : action === "tentative" ? myStatus === "tentative" : action === "decline" ? myStatus === "declined" : undefined}
              disabled={busy}
              onClick={() => void act(action)}
              fullWidth={narrow}
            >
              {actionLabels[action]}
            </Button>
          ))}
        {done && current.allowedActions.length > 0 && (
          <Button variant="outlined" onClick={() => setDone(null)} fullWidth={narrow}>
            {t`Change`}
          </Button>
        )}
        {current.calendarEventId && (
          <Button
            variant="text"
            fullWidth={narrow}
            onClick={() => {
              requestOpenEvent({ eventId: current.calendarEventId! });
              openModule(CALENDAR_MODULE);
            }}
          >
            {t`View in calendar`}
          </Button>
        )}
      </Box>
    </Box>
  );
}
