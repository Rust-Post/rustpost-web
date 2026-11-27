import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import TextField from "@mui/material/TextField";
import { useId, useState, type FormEvent } from "react";
import { adminApi } from "../api/admin.ts";
import { formErrors } from "../api/problems.ts";
import type { Domain } from "../api/types.ts";
import { useAuthLost } from "../auth/session.tsx";

/** A sample name; domain names are not translated. */
const EXAMPLE_DOMAIN = "example.org";
const DOMAIN_NAME = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/** Client-side check before the server's (422 `domain.invalid`). */
export function validateDomainName(name: string): MessageDescriptor | null {
  if (!name) return msg`Enter a domain name.`;
  if (!DOMAIN_NAME.test(name)) return msg`Enter a domain name such as example.org.`;
  return null;
}

export function AddDomainDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (domain: Domain) => void }) {
  const { t, i18n } = useLingui();
  const authLost = useAuthLost();
  const titleId = useId();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<MessageDescriptor | null>(null);
  const [formError, setFormError] = useState<MessageDescriptor | null>(null);

  const reset = () => {
    setName("");
    setFieldError(null);
    setFormError(null);
  };
  const close = () => {
    if (busy) return;
    reset();
    onClose();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = name.trim().toLowerCase().replace(/\.$/, "");
    const invalid = validateDomainName(value);
    setFieldError(invalid);
    setFormError(null);
    if (invalid) return;
    setBusy(true);
    try {
      const domain = await adminApi.createDomain(value);
      reset();
      onCreated(domain);
    } catch (failure) {
      if (authLost(failure)) return;
      const errors = formErrors(failure, ["name"]);
      setFieldError(errors.fields.name ?? null);
      setFormError(errors.form);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      aria-labelledby={titleId}
      fullWidth
      maxWidth="xs"
      slotProps={{ paper: { component: "form", onSubmit: submit, noValidate: true } as object }}
    >
      <DialogTitle id={titleId}>
        <Trans>Add a domain</Trans>
      </DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ mb: 2 }}>
          <Trans>The server will accept mail for this domain. Then publish the DNS records it shows you.</Trans>
        </DialogContentText>
        {formError && (
          <Alert severity="error" role="alert" sx={{ mb: 2 }}>
            {i18n._(formError)}
          </Alert>
        )}
        <TextField
          label={t`Domain name`}
          placeholder={EXAMPLE_DOMAIN}
          value={name}
          onChange={(event) => setName(event.target.value)}
          error={Boolean(fieldError)}
          helperText={fieldError ? i18n._(fieldError) : t`Without "www" or "mail", for example example.org.`}
          fullWidth
          autoFocus
          disabled={busy}
          autoComplete="off"
          slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none", inputMode: "url" } }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={busy}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="contained" disabled={busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}>
          <Trans>Add domain</Trans>
        </Button>
      </DialogActions>
    </Dialog>
  );
}
