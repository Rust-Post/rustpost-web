import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import { useId, useState, type FormEvent } from "react";
import { adminApi } from "../api/admin.ts";
import { formErrors } from "../api/problems.ts";
import type { Alias, User } from "../api/types.ts";
import { useAuthLost } from "../auth/session.tsx";
import { useDomains } from "../domains/DomainsContext.tsx";
import { validateLocalPart } from "../users/CreateUserDialog.tsx";
import { AddressField } from "../users/fields.tsx";
import { UserPicker } from "./UserPicker.tsx";

type Field = "address" | "userId";

export function CreateAliasDialog({
  open,
  onClose,
  onCreated,
  defaultDomain,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (alias: Alias) => void;
  defaultDomain?: string;
}) {
  const { t, i18n } = useLingui();
  const { names } = useDomains();
  const authLost = useAuthLost();
  const titleId = useId();
  const [local, setLocal] = useState("");
  const [domain, setDomain] = useState(defaultDomain ?? "");
  const [user, setUser] = useState<User | null>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<Field, MessageDescriptor>>>({});
  const [formError, setFormError] = useState<MessageDescriptor | null>(null);
  const chosen = names.includes(domain) ? domain : (names[0] ?? "");

  const reset = () => {
    setLocal("");
    setUser(null);
    setErrors({});
    setFormError(null);
  };
  const close = () => {
    if (busy) return;
    reset();
    onClose();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found: Partial<Record<Field, MessageDescriptor>> = {};
    const invalid = validateLocalPart(local.trim().toLowerCase());
    if (invalid) found.address = invalid;
    if (!user) found.userId = msg`Choose the user who receives the mail.`;
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0 || !user) return;
    setBusy(true);
    try {
      const alias = await adminApi.createAlias(`${local.trim().toLowerCase()}@${chosen}`, user.id);
      reset();
      onCreated(alias);
    } catch (failure) {
      if (authLost(failure)) return;
      const mapped = formErrors(failure, ["address", "userId"]);
      setErrors(mapped.fields);
      setFormError(mapped.form);
    } finally {
      setBusy(false);
    }
  };

  const text = (field: Field) => (errors[field] ? i18n._(errors[field]) : null);
  const editing =
    <T,>(field: Field, set: (value: T) => void) =>
    (value: T) => {
      set(value);
      if (errors[field]) setErrors(({ [field]: _cleared, ...rest }) => rest);
    };

  return (
    <Dialog
      open={open}
      onClose={close}
      aria-labelledby={titleId}
      fullWidth
      maxWidth="sm"
      slotProps={{ paper: { component: "form", onSubmit: submit, noValidate: true } as object }}
    >
      <DialogTitle id={titleId}>
        <Trans>Add an alias</Trans>
      </DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ mb: 2.5 }}>
          <Trans>Mail sent to the alias arrives in the chosen user's mailbox. The user can't sign in with it.</Trans>
        </DialogContentText>
        {formError && (
          <Alert severity="error" role="alert" sx={{ mb: 2 }}>
            {i18n._(formError)}
          </Alert>
        )}
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
          <AddressField
            label={t`Alias`}
            local={local}
            domain={chosen}
            domains={names}
            onLocalChange={editing("address", setLocal)}
            onDomainChange={editing("address", setDomain)}
            error={text("address")}
            disabled={busy}
            autoFocus
          />
          <UserPicker value={user} onChange={editing("userId", setUser)} error={text("userId")} disabled={busy} />
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={busy}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="contained" disabled={busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}>
          <Trans>Add alias</Trans>
        </Button>
      </DialogActions>
    </Dialog>
  );
}
