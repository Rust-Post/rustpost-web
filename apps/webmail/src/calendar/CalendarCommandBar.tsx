import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import AddIcon from "@mui/icons-material/Add";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import MenuIcon from "@mui/icons-material/Menu";
import TodayOutlinedIcon from "@mui/icons-material/TodayOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import type { CalendarView } from "../settings/store.ts";
import { CALENDAR_KEYS } from "./shortcuts.ts";

export const VIEW_LABELS: Record<CalendarView, MessageDescriptor> = {
  day: msg`Day`,
  workweek: msg`Work week`,
  week: msg`Week`,
  month: msg`Month`,
  agenda: msg`Agenda`,
  threeday: msg`3 days`,
};

/** New event, Today, previous and next, the range, and the view switcher. */
export function CalendarCommandBar({
  view,
  views,
  rangeLabel,
  narrow,
  busy,
  onNew,
  onToday,
  onStep,
  onView,
  onMenu,
}: {
  view: CalendarView;
  views: CalendarView[];
  rangeLabel: string;
  narrow: boolean;
  busy: boolean;
  onNew: () => void;
  onToday: () => void;
  onStep: (delta: number) => void;
  onView: (view: CalendarView) => void;
  onMenu?: () => void;
}) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const rtl = theme.direction === "rtl";
  const Prev = rtl ? ChevronRightIcon : ChevronLeftIcon;
  const Next = rtl ? ChevronLeftIcon : ChevronRightIcon;
  const labels = Object.fromEntries(Object.entries(VIEW_LABELS).map(([key, label]) => [key, i18n._(label)])) as Record<CalendarView, string>;
  const keys: Partial<Record<CalendarView, string>> = { day: CALENDAR_KEYS.day, workweek: CALENDAR_KEYS.workweek, week: CALENDAR_KEYS.week, month: CALENDAR_KEYS.month };

  return (
    <Box role="toolbar" aria-label={t`Calendar commands`} sx={{ display: "flex", alignItems: "center", gap: 0.5, px: 1, minHeight: 52, flexShrink: 0, overflowX: "auto", scrollbarWidth: "none" }}>
      {narrow && onMenu && (
        <IconButton aria-label={t`Calendars and views`} onClick={onMenu} edge="start">
          <MenuIcon />
        </IconButton>
      )}
      {!narrow && (
        <>
          <Button
            variant="contained"
            startIcon={<AddIcon />}
            onClick={onNew}
            sx={{ flexShrink: 0, backgroundColor: c.primaryContainer, color: c.onPrimaryContainer, boxShadow: "none", "&:hover": { backgroundColor: alpha(c.primaryContainer, 0.85), boxShadow: "none" } }}
          >
            {t`New event`}
          </Button>
          <Divider orientation="vertical" flexItem sx={{ my: 1.5, mx: 0.5 }} />
        </>
      )}
      <Tooltip title={`${t`Today`} (${CALENDAR_KEYS.today})`}>
        {narrow ? (
          <IconButton aria-label={t`Today`} onClick={onToday}>
            <TodayOutlinedIcon />
          </IconButton>
        ) : (
          <Button color="inherit" startIcon={<TodayOutlinedIcon />} onClick={onToday} sx={{ color: "text.primary", flexShrink: 0 }}>
            {t`Today`}
          </Button>
        )}
      </Tooltip>
      <Tooltip title={`${t`Previous`} (${CALENDAR_KEYS.previous})`}>
        <IconButton aria-label={t`Previous`} onClick={() => onStep(-1)}>
          <Prev />
        </IconButton>
      </Tooltip>
      <Tooltip title={`${t`Next`} (${CALENDAR_KEYS.next})`}>
        <IconButton aria-label={t`Next`} onClick={() => onStep(1)}>
          <Next />
        </IconButton>
      </Tooltip>
      <Typography component="h2" aria-live="polite" aria-busy={busy || undefined} noWrap sx={{ fontSize: { xs: 16, md: 18 }, fontWeight: 600, px: 1, flexShrink: narrow ? 1 : 0, minWidth: 0 }}>
        {rangeLabel}
      </Typography>
      <Box sx={{ flex: 1 }} />
      {!narrow && (
        <ToggleButtonGroup exclusive size="small" value={view} onChange={(_event, value: CalendarView | null) => value && onView(value)} aria-label={t`View`} sx={{ flexShrink: 0 }}>
          {views.map((candidate) => (
            <Tooltip key={candidate} title={keys[candidate] ? `${labels[candidate]} (${keys[candidate]})` : ""}>
              <ToggleButton value={candidate} sx={{ px: 1.5, py: 0.5, borderRadius: 999 }}>
                {labels[candidate]}
              </ToggleButton>
            </Tooltip>
          ))}
        </ToggleButtonGroup>
      )}
    </Box>
  );
}
