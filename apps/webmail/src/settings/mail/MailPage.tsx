import { useLingui } from "@lingui/react/macro";
import FormControlLabel from "@mui/material/FormControlLabel";
import Switch from "@mui/material/Switch";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import { useId } from "react";
import { Section } from "../Section.tsx";
import { updateSettings, useSettings, type ReadingPane } from "../store.ts";

export default function MailPage() {
  const { t } = useLingui();
  const settings = useSettings();
  const ids = { pane: useId(), conversation: useId() };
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
    </>
  );
}
