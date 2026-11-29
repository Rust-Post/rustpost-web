import { useLingui } from "@lingui/react/macro";
import EventBusyOutlinedIcon from "@mui/icons-material/EventBusyOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useState } from "react";
import { useCalendarPrefs } from "../../calendar/locale.ts";
import { useShell } from "../../shell/ShellContext.tsx";
import { useToast } from "../../shell/toasts.tsx";
import { useOutOfOffice } from "./hooks.ts";
import { vacationActive, vacationBarText } from "./text.ts";

/** A slim bar above the message list while automatic replies go out (sieve.md 7.7). */
export function OutOfOfficeBar() {
  const { t, i18n } = useLingui();
  const c = useTheme().m3;
  const prefs = useCalendarPrefs();
  const toast = useToast();
  const { openSettings } = useShell();
  const { store, state, enabled } = useOutOfOffice();
  const [busy, setBusy] = useState(false);
  if (!enabled || state.status !== "ready" || !state.value || !vacationActive(state.value)) return null;
  const value = state.value;

  const turnOff = async () => {
    setBusy(true);
    try {
      const result = await store.save({ isEnabled: false });
      toast(result.ok ? t`Automatic replies turned off` : t`Automatic replies could not be turned off.`);
    } catch {
      toast(t`Automatic replies could not be turned off.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box
      role="region"
      aria-label={t`Automatic replies`}
      sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap", mx: 1.5, mt: 1, px: 1.5, py: 0.5, borderRadius: 2, backgroundColor: c.tertiaryContainer, color: c.onTertiaryContainer, flexShrink: 0 }}
    >
      <EventBusyOutlinedIcon fontSize="small" />
      <Typography variant="body2" sx={{ flex: 1, minWidth: 160, fontWeight: 600 }}>
        {vacationBarText(i18n, value, prefs.locale, prefs.zone)}
      </Typography>
      <Button size="small" color="inherit" onClick={() => void turnOff()} disabled={busy}>
        {t`Turn off`}
      </Button>
      <Button size="small" color="inherit" onClick={() => openSettings("out-of-office")}>
        {t`Settings`}
      </Button>
    </Box>
  );
}
