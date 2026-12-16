import { useLingui } from "@lingui/react/macro";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import FormControlLabel from "@mui/material/FormControlLabel";
import Radio from "@mui/material/Radio";
import RadioGroup from "@mui/material/RadioGroup";
import Switch from "@mui/material/Switch";
import Typography from "@mui/material/Typography";
import type { SpamSensitivity } from "@rustpost/jmap-client";
import { useEffect, useId, type FormEvent } from "react";
import { useAuthLost, useSession } from "../../auth/session.tsx";
import { spamPreferences } from "../../api.ts";
import { useToast } from "../../shell/toasts.tsx";
import type { SettingsPageProps } from "../pages.ts";
import { Section } from "../Section.tsx";
import { isDirty, shownPreferences } from "./preferences.ts";
import { useSpamPreferences } from "./usePreferences.ts";

/** Settings → Junk email: the user's own content filter preferences (web-api.md "Spam preferences"). */
export default function JunkPage({ setDirty }: SettingsPageProps) {
  const { t } = useLingui();
  const toast = useToast();
  const { me } = useSession();
  const authLost = useAuthLost();
  // For the signed-in account only: another sign-in's preferences are never shown or saved.
  const { state, store } = useSpamPreferences(spamPreferences, me.accountId);
  const dirty = isDirty(state);
  const ids = { sensitivity: useId(), quarantine: useId(), low: useId(), normal: useId(), high: useId(), switchHelp: useId() };

  useEffect(() => setDirty(dirty), [dirty, setDirty]);
  // A lost session ends like everywhere else in the app, not as "try again".
  useEffect(() => {
    if (state.error) authLost(state.error);
  }, [state.error, authLost]);

  if (state.load === "other") {
    return (
      <Alert severity="warning" role="alert">
        {t`Someone signed in to another account in this browser. Reload the page to see that account's junk email settings.`}
      </Alert>
    );
  }
  if (state.load === "loading") return <CircularProgress size={24} aria-label={t`Loading`} />;
  if (state.load === "error") {
    return (
      <Alert
        severity="error"
        action={
          <Button color="inherit" size="small" onClick={() => store.controller?.load()}>
            {t`Try again`}
          </Button>
        }
      >
        {t`Your junk email settings could not be loaded.`}
      </Alert>
    );
  }

  const shown = shownPreferences(state)!;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const outcome = await store.controller?.save();
    if (outcome === "saved") toast(t`Junk email settings saved`);
  };

  const levels: { value: SpamSensitivity; label: string; help: string; id: string }[] = [
    { value: "low", label: t({ message: "Low", context: "junk sensitivity" }), help: t`Fewer messages go to Junk. Some unwanted mail may reach your inbox.`, id: ids.low },
    { value: "normal", label: t({ message: "Normal", context: "junk sensitivity" }), help: t`Recommended for most people.`, id: ids.normal },
    { value: "high", label: t({ message: "High", context: "junk sensitivity" }), help: t`More messages go to Junk. Look in Junk now and then for mail you want.`, id: ids.high },
  ];

  return (
    <Box component="form" noValidate onSubmit={(event) => void submit(event)} sx={{ maxWidth: 720 }}>
      <Section
        title={t`Sensitivity`}
        id={ids.sensitivity}
        description={t`How readily the filter moves messages to Junk. When you move a message into Junk, or out of it, the filter learns from it.`}
      >
        <RadioGroup
          aria-labelledby={ids.sensitivity}
          name="sensitivity"
          value={shown.sensitivity}
          onChange={(event) => store.controller?.change({ ...shown, sensitivity: event.target.value as SpamSensitivity })}
        >
          {levels.map((level) => (
            <Box key={level.value} sx={{ mb: 1 }}>
              <FormControlLabel value={level.value} control={<Radio slotProps={{ input: { "aria-describedby": level.id } }} />} label={level.label} />
              <Typography id={level.id} variant="body2" color="text.secondary" sx={{ paddingInlineStart: 4, mt: -0.75 }}>
                {level.help}
              </Typography>
            </Box>
          ))}
        </RadioGroup>
      </Section>
      <Section title={t`Quarantine`} id={ids.quarantine}>
        <FormControlLabel
          control={
            <Switch
              checked={shown.quarantine}
              onChange={(event) => store.controller?.change({ ...shown, quarantine: event.target.checked })}
              slotProps={{ input: { "aria-describedby": ids.switchHelp } }}
            />
          }
          label={t`Hold dangerous messages in quarantine`}
        />
        <Typography id={ids.switchHelp} variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          {t`Messages that look dangerous are held in quarantine, where an administrator reviews them. When this is off, they go to your Junk folder instead.`}
        </Typography>
      </Section>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        {t`Your domain administrator may turn off personal preferences. Your choices are then kept, but not used.`}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
        {t`No message is ever refused because of these preferences: at most it goes to Junk or to quarantine.`}
      </Typography>
      {state.saveFailed && (
        <Alert severity="error" role="alert" sx={{ mb: 2 }}>
          {t`Your junk email settings could not be saved. Your choices are still here: try again.`}
        </Alert>
      )}
      <Box sx={{ display: "flex", gap: 1 }}>
        <Button type="submit" variant="contained" disabled={state.saving || !dirty}>
          {state.saving ? t`Saving…` : t`Save`}
        </Button>
        <Button onClick={() => store.controller?.discard()} disabled={!dirty || state.saving}>
          {t`Discard changes`}
        </Button>
      </Box>
    </Box>
  );
}
