import { useLingui } from "@lingui/react/macro";
import FormControlLabel from "@mui/material/FormControlLabel";
import Switch from "@mui/material/Switch";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import Typography from "@mui/material/Typography";
import { useId, useState } from "react";
import { playChime } from "../../shell/chime.ts";
import { requestNotificationAccess, secureContext, useNotificationAccess } from "../../shell/notifications.ts";
import { Section } from "../Section.tsx";
import { updateSettings, useSettings, type ReadingPane } from "../store.ts";

export default function MailPage() {
  const { t } = useLingui();
  const settings = useSettings();
  const ids = { pane: useId(), conversation: useId(), notifications: useId() };
  return (
    <>
      <Section title={t`Reading pane`} id={ids.pane}>
        <ToggleButtonGroup
          exclusive
          fullWidth
          value={settings.readingPane}
          onChange={(_event, value: ReadingPane | null) => value && updateSettings({ readingPane: value })}
          aria-labelledby={ids.pane}
        >
          <ToggleButton value="right">{t`Right`}</ToggleButton>
          <ToggleButton value="bottom">{t`Bottom`}</ToggleButton>
          <ToggleButton value="off">{t`Off`}</ToggleButton>
        </ToggleButtonGroup>
      </Section>
      <Section
        title={t`Conversations`}
        id={ids.conversation}
        description={t`Group messages that belong to the same conversation into one row, and show them together when you open it.`}
      >
        <FormControlLabel
          control={<Switch checked={settings.conversationView} onChange={(event) => updateSettings({ conversationView: event.target.checked })} />}
          label={t`Conversation view`}
        />
      </Section>
      <NotificationsSection id={ids.notifications} />
    </>
  );
}

/**
 * New-mail notifications, in this browser. On needs the setting and the
 * browser's permission; turning it on asks for the permission, and shows one
 * notification to say it works (some browsers show none from a page).
 */
const ON_TAG = "rustpost-notifications-on";
const ICON = "/icon-192.png";
const GRANTED = "granted";
const DENIED = "denied";
const FAILED = "failed";
const UNSUPPORTED = "unsupported";

function NotificationsSection({ id }: { id: string }) {
  const { t } = useLingui();
  const settings = useSettings();
  const access = useNotificationAccess();
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<"denied" | "failed" | null>(null);
  const on = settings.newMailNotifications && access === GRANTED && secureContext();

  const turnOn = async () => {
    setProblem(null);
    setAsking(true);
    const answer = await requestNotificationAccess();
    setAsking(false);
    if (answer !== GRANTED) {
      setProblem(answer === DENIED ? DENIED : null);
      return;
    }
    try {
      new Notification(t`Notifications are on`, { body: t`You will see one here when new mail comes into your Inbox.`, tag: ON_TAG, icon: ICON });
    } catch {
      setProblem(FAILED);
      return;
    }
    updateSettings({ newMailNotifications: true, ...(settings.newMailSound ? {} : { newMailOnSince: Date.now() }) });
  };

  const insecure = !secureContext();
  const note = insecure
    ? t`Desktop notifications need the webmail to be open over a secure (HTTPS) connection.`
    : access === "unsupported"
      ? t`This browser cannot show desktop notifications.`
      : access === DENIED || problem === DENIED
        ? t`Desktop notifications are blocked for this site. Allow them in your browser's site settings, then turn them on.`
        : problem === FAILED
          ? t`This browser does not show desktop notifications from a web page.`
          : null;

  return (
    <Section
      title={t`Notifications`}
      id={id}
      description={t`When new mail comes into your Inbox while the webmail is open in a tab. These settings apply to this browser only.`}
    >
      <FormControlLabel
        sx={{ display: "flex" }}
        control={
          <Switch
            checked={settings.newMailSound}
            onChange={(event) => {
              const on = event.target.checked;
              // Alerts were all off: what came meanwhile is not alerted when they come back.
              updateSettings({ newMailSound: on, ...(on && !settings.newMailNotifications ? { newMailOnSince: Date.now() } : {}) });
              // How it sounds; this click also lets the page play it later.
              if (event.target.checked) playChime();
            }}
          />
        }
        label={t`Play a sound`}
      />
      <FormControlLabel
        sx={{ display: "flex" }}
        control={
          <Switch
            checked={on}
            disabled={asking || insecure || access === UNSUPPORTED || access === DENIED}
            onChange={(event) => {
              if (event.target.checked) void turnOn();
              else updateSettings({ newMailNotifications: false });
            }}
          />
        }
        label={t`Show desktop notifications`}
      />
      {note && (
        <Typography variant="body2" color="text.secondary" role="status" sx={{ mt: 0.5 }}>
          {note}
        </Typography>
      )}
    </Section>
  );
}
