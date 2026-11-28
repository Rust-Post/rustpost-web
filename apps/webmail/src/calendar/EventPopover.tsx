import { useLingui } from "@lingui/react/macro";
import AccessTimeOutlinedIcon from "@mui/icons-material/AccessTimeOutlined";
import CheckIcon from "@mui/icons-material/Check";
import CloseIcon from "@mui/icons-material/Close";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import EventOutlinedIcon from "@mui/icons-material/EventOutlined";
import HelpOutlinedIcon from "@mui/icons-material/HelpOutlined";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import NotesIcon from "@mui/icons-material/Notes";
import NotificationsNoneIcon from "@mui/icons-material/NotificationsNone";
import PeopleOutlinedIcon from "@mui/icons-material/PeopleOutlined";
import PlaceOutlinedIcon from "@mui/icons-material/PlaceOutlined";
import PublicOutlinedIcon from "@mui/icons-material/PublicOutlined";
import RepeatIcon from "@mui/icons-material/Repeat";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Link from "@mui/material/Link";
import Popover from "@mui/material/Popover";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { CalendarEvent, Participant, ParticipationStatus } from "@rustpost/jmap-client";
import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import { eventTones } from "./colors.ts";
import { ANSWERS } from "./invites.ts";
import { formatTime, zoneLabel } from "./format.ts";
import { PARTICIPATION_LABELS, eventTitle, reminderText, statusWords, whenText } from "./labels.ts";
import type { CalendarPrefs } from "./locale.ts";
import type { ViewEvent } from "./model.ts";
import { describeRule } from "./recurrence.ts";
import { alertMinutes } from "./requests.ts";
import type { CalendarStore } from "./store.ts";
import { sameZone } from "./time.ts";

const URL_PATTERN = /(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]])/g;

/** Plain text with web links made clickable. */
export function LinkedText({ text }: { text: string }) {
  const parts = text.split(URL_PATTERN);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <Link key={index} href={part} target="_blank" rel="noopener noreferrer" sx={{ overflowWrap: "anywhere" }}>
            {part}
          </Link>
        ) : (
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
    </>
  );
}

export function StatusIcon({ status }: { status: ParticipationStatus | undefined }) {
  if (status === "accepted") return <CheckIcon sx={{ fontSize: 16, color: "success.main" }} />;
  if (status === "declined") return <CloseIcon sx={{ fontSize: 16, color: "error.main" }} />;
  return <HelpOutlinedIcon sx={{ fontSize: 16, color: "text.secondary" }} />;
}

function Row({ icon, children, label }: { icon: ReactNode; children: ReactNode; label?: string }) {
  return (
    <Box sx={{ display: "flex", gap: 1.5, alignItems: "flex-start", py: 0.5 }}>
      <Box sx={{ color: "text.secondary", display: "grid", placeItems: "center", pt: 0.25 }} aria-hidden>
        {icon}
      </Box>
      <Box sx={{ flex: 1, minWidth: 0, fontSize: 14 }} aria-label={label}>
        {children}
      </Box>
    </Box>
  );
}

export function participantName(participant: Participant): string {
  return participant.name || participant.email || participant.calendarAddress.replace(/^mailto:/i, "");
}

/** Details of an event and its actions (section 8.3). Escape closes; focus returns to the event. */
export function EventPopover({
  view,
  anchor,
  store,
  prefs,
  onClose,
  onEdit,
  onDelete,
  onRespond,
}: {
  view: ViewEvent;
  anchor: HTMLElement | null;
  store: CalendarStore;
  prefs: CalendarPrefs;
  onClose: () => void;
  onEdit: (view: ViewEvent) => void;
  onDelete: (view: ViewEvent) => void;
  onRespond: (view: ViewEvent, status: ParticipationStatus) => void;
}) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const titleId = useId();
  const [full, setFull] = useState<{ key: string; event: CalendarEvent | null; base: CalendarEvent | null } | null>(null);
  const tones = eventTones(view.calendar.color, theme.palette.mode === "dark");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const event = view.isHidden ? null : await store.getEvent(view.accountId, view.event.id);
        const base = view.event.baseEventId ? await store.getEvent(view.accountId, view.event.baseEventId, ["id", "recurrenceRule", "start", "timeZone"]) : null;
        if (!cancelled) setFull({ key: view.key, event, base });
      } catch (error) {
        if (!cancelled) setFull({ key: view.key, event: null, base: null });
        store.report(error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [store, view.key, view.accountId, view.event.id, view.event.baseEventId, view.isHidden]);

  const event = full?.key === view.key ? (full.event ?? view.event) : view.event;
  const base = full?.key === view.key ? full.base : null;
  const rule = base?.recurrenceRule ?? (view.event.baseEventId ? null : event.recurrenceRule);
  const participants = Object.values(event.participants ?? {});
  const organizer = participants.find((participant) => participant.isOwner);
  const attendees = participants.filter((participant) => !participant.isOwner);
  const location = Object.values(event.locations ?? {})[0]?.name;
  const otherZone = !view.allDay && event.timeZone && !sameZone(event.timeZone, prefs.zone) ? event.timeZone : null;
  const status = statusWords(view);
  const alerts = Object.values(event.alerts ?? {});
  const zoneTime = (() => {
    if (!otherZone) return "";
    const from = formatTime(view.start, prefs, otherZone);
    const to = formatTime(view.end, prefs, otherZone);
    const zone = zoneLabel(otherZone, prefs.locale, view.start);
    return t`${from} – ${to} in ${zone}`;
  })();
  const calendarName = view.calendar.calendar.name;
  const organizerName = organizer ? participantName(organizer) : "";
  const ownerName = view.calendar.ownerName;
  const answer = view.myStatus ? i18n._(PARTICIPATION_LABELS[view.myStatus]) : "";

  return (
    <Popover
      open={Boolean(anchor)}
      anchorEl={anchor}
      onClose={onClose}
      anchorOrigin={{ vertical: "center", horizontal: "right" }}
      transformOrigin={{ vertical: "center", horizontal: "left" }}
      slotProps={{ paper: { role: "dialog", "aria-labelledby": titleId, sx: { width: 380, maxWidth: "calc(100vw - 32px)", borderRadius: 4, backgroundColor: c.surfaceContainerHigh } } as object }}
    >
      <Box sx={{ p: 2.5, pt: 1.5 }}>
        <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 0.5, mb: 0.5 }}>
          {view.editable && (
            <Tooltip title={t`Edit`}>
              <IconButton aria-label={t`Edit`} onClick={() => onEdit(view)}>
                <EditOutlinedIcon />
              </IconButton>
            </Tooltip>
          )}
          {view.deletable && (
            <Tooltip title={view.isInvitation ? t`Decline and remove` : t`Delete`}>
              <IconButton aria-label={view.isInvitation ? t`Decline and remove` : t`Delete`} onClick={() => onDelete(view)}>
                <DeleteOutlineIcon />
              </IconButton>
            </Tooltip>
          )}
          <Tooltip title={t`Close`}>
            <IconButton aria-label={t`Close`} onClick={onClose}>
              <CloseIcon />
            </IconButton>
          </Tooltip>
        </Box>
        <Box sx={{ display: "flex", gap: 1.5, alignItems: "flex-start", mb: 1 }}>
          <Box aria-hidden sx={{ width: 14, height: 14, mt: 0.75, borderRadius: 1, backgroundColor: tones.accent, flexShrink: 0 }} />
          <Box sx={{ minWidth: 0 }}>
            <Typography id={titleId} variant="h3" component="h2" dir="auto" sx={{ fontSize: 20, overflowWrap: "anywhere", textDecoration: view.event.status === "cancelled" ? "line-through" : undefined }}>
              {eventTitle(view)}
            </Typography>
            {status.length > 0 && (
              <Typography variant="body2" color="text.secondary" sx={{ textTransform: "capitalize" }}>
                {status.join(" · ")}
              </Typography>
            )}
          </Box>
        </Box>
        <Row icon={<AccessTimeOutlinedIcon fontSize="small" />}>
          <span>{whenText(view, prefs)}</span>
          {otherZone && (
            <Typography variant="body2" color="text.secondary">
              {zoneTime}
            </Typography>
          )}
        </Row>
        {rule && (
          <Row icon={<RepeatIcon fontSize="small" />}>
            {describeRule(rule, base?.start ?? event.start, prefs.locale)}
          </Row>
        )}
        {view.isRecurring && !rule && (
          <Row icon={<RepeatIcon fontSize="small" />}>{t`Repeats`}</Row>
        )}
        {location && (
          <Row icon={<PlaceOutlinedIcon fontSize="small" />}>
            <Box component="span" dir="auto">
              {location}
            </Box>
          </Row>
        )}
        <Row icon={<EventOutlinedIcon fontSize="small" />}>
          {view.calendar.isOwn ? calendarName : t`${calendarName} (${ownerName})`}
        </Row>
        {view.isHidden && <Row icon={<LockOutlinedIcon fontSize="small" />}>{t`This is a private event. Only its time is shown.`}</Row>}
        {organizer && attendees.length > 0 && (
          <Row icon={<PeopleOutlinedIcon fontSize="small" />}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              {t`Organizer: ${organizerName}`}
            </Typography>
            <Box component="ul" sx={{ listStyle: "none", m: 0, p: 0, mt: 0.5 }}>
              {attendees.map((participant) => {
                const name = participantName(participant);
                const statusLabel = i18n._(PARTICIPATION_LABELS[participant.participationStatus ?? "needs-action"]);
                return (
                  <Box component="li" key={participant.calendarAddress} sx={{ display: "flex", alignItems: "center", gap: 0.75, fontSize: 13 }}>
                    <StatusIcon status={participant.participationStatus} />
                    <Box component="span" dir="auto" sx={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {name}
                    </Box>
                    <Box component="span" sx={{ color: "text.secondary" }}>
                      {`· ${statusLabel}`}
                    </Box>
                  </Box>
                );
              })}
            </Box>
          </Row>
        )}
        {alerts.length > 0 && (
          <Row icon={<NotificationsNoneIcon fontSize="small" />}>
            {alerts
              .map((alert) => alertMinutes(alert))
              .map((minutes) => (minutes === null ? t`Custom reminder` : reminderText(minutes, view.allDay, prefs)))
              .join(", ")}
          </Row>
        )}
        {otherZone && <Row icon={<PublicOutlinedIcon fontSize="small" />}>{zoneLabel(otherZone, prefs.locale, view.start)}</Row>}
        {event.description && (
          <Row icon={<NotesIcon fontSize="small" />}>
            <Typography variant="body2" dir="auto" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 180, overflowY: "auto" }}>
              <LinkedText text={event.description} />
            </Typography>
          </Row>
        )}
        {view.isInvitation && (
          <Box sx={{ mt: 1.5 }}>
            <Typography variant="body2" sx={{ mb: 1, fontWeight: 600 }}>
              {view.myStatus && view.myStatus !== "needs-action" ? t`Your answer: ${answer}` : t`Will you attend?`}
            </Typography>
            <Box role="group" aria-label={t`Your answer`} sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
              {ANSWERS.map((value) => [value, value === "accepted" ? t`Accept` : value === "tentative" ? t`Tentative` : t`Decline`] as const).map(([value, label]) => (
                <Button key={value} size="small" variant={view.myStatus === value ? "contained" : "outlined"} aria-pressed={view.myStatus === value} onClick={() => onRespond(view, value)}>
                  {label}
                </Button>
              ))}
            </Box>
          </Box>
        )}
      </Box>
    </Popover>
  );
}
