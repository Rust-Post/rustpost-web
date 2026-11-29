import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import Typography from "@mui/material/Typography";
import { RUSTPOST_CONTACTS_CAPABILITY, contactsAccounts } from "@rustpost/jmap-client";
import { useId, useState, type ReactNode } from "react";
import { jmap } from "../api.ts";
import { ConfirmDialog } from "../mail/Dialogs.tsx";
import { updateSettings, useSettings, type PeopleNameOrder, type PeopleSort } from "../settings.ts";

function Section({ title, id, children, description }: { title: ReactNode; id: string; children: ReactNode; description?: ReactNode }) {
  return (
    <Box component="section" aria-labelledby={id} sx={{ mb: 3.5 }}>
      <Typography id={id} variant="subtitle2" component="h3" sx={{ mb: description ? 0.5 : 1.25, color: "text.secondary" }}>
        {title}
      </Typography>
      {description && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.25 }}>
          {description}
        </Typography>
      )}
      {children}
    </Box>
  );
}

/**
 * People's page of the settings sheet (contacts.md 7.8): sort, name order,
 * and clearing suggested addresses. Self-contained, so it can move to
 * another settings shell unchanged.
 */
export function PeopleSettingsPage() {
  const { t } = useLingui();
  const settings = useSettings();
  const ids = { sort: useId(), order: useId(), recent: useId() };
  const [confirm, setConfirm] = useState(false);
  const [status, setStatus] = useState<string>("");
  const [busy, setBusy] = useState(false);

  const clear = async () => {
    setBusy(true);
    try {
      const session = await jmap.session();
      const own = contactsAccounts(session).find((account) => account.kind === "own");
      if (!own || !session.capabilities[RUSTPOST_CONTACTS_CAPABILITY]) throw new Error("no contacts");
      const { forgotten } = await jmap.call("Recipient/forget", { accountId: own.id, addresses: null });
      setStatus(plural(forgotten, { one: "# suggested address cleared.", other: "# suggested addresses cleared." }));
    } catch {
      setStatus(t`The suggested addresses could not be cleared. Try again.`);
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };

  return (
    <>
      <Section title={t`Sort by`} id={ids.sort}>
        <ToggleButtonGroup exclusive fullWidth value={settings.peopleSort} onChange={(_event, value: PeopleSort | null) => value && updateSettings({ peopleSort: value })} aria-labelledby={ids.sort}>
          <ToggleButton value="auto">{t`Automatic`}</ToggleButton>
          <ToggleButton value="given">{t`First name`}</ToggleButton>
          <ToggleButton value="surname">{t`Last name`}</ToggleButton>
        </ToggleButtonGroup>
      </Section>
      <Section title={t`Show names as`} id={ids.order} description={t`Automatic keeps the name each contact was saved with.`}>
        <ToggleButtonGroup exclusive fullWidth value={settings.peopleNameOrder} onChange={(_event, value: PeopleNameOrder | null) => value && updateSettings({ peopleNameOrder: value })} aria-labelledby={ids.order}>
          <ToggleButton value="auto">{t`Automatic`}</ToggleButton>
          <ToggleButton value="givenFirst">{t`First Last`}</ToggleButton>
          <ToggleButton value="surnameFirst">{t`Last, First`}</ToggleButton>
        </ToggleButtonGroup>
      </Section>
      <Section title={t`Suggested addresses`} id={ids.recent} description={t`Addresses you sent to are suggested when you write a message, on every device. They are not contacts and nobody else sees them.`}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
          <Button variant="outlined" color="error" onClick={() => setConfirm(true)} disabled={busy}>
            {t`Clear suggested addresses`}
          </Button>
          <Typography role="status" variant="body2" color="text.secondary">
            {status}
          </Typography>
        </Box>
      </Section>
      <ConfirmDialog open={confirm} title={t`Clear suggested addresses?`} confirmLabel={t`Clear`} danger busy={busy} onConfirm={() => void clear()} onClose={() => setConfirm(false)}>
        {t`Addresses you sent to are no longer suggested until you write to them again. Your contacts and the directory are not affected.`}
      </ConfirmDialog>
    </>
  );
}
