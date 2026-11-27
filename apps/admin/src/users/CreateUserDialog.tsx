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
import DialogTitle from "@mui/material/DialogTitle";
import Divider from "@mui/material/Divider";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useId, useState, type FormEvent } from "react";
import { adminApi } from "../api/admin.ts";
import { formErrors } from "../api/problems.ts";
import type { Grant, User } from "../api/types.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { useDomains } from "../domains/DomainsContext.tsx";
import { AddressField, PasswordField, QuotaField, parseQuota } from "./fields.tsx";
import { GrantsEditor } from "./grants.tsx";
import { MIN_PASSWORD_LENGTH } from "./password.ts";

const LOCAL_PART = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/i;

type Field = "address" | "displayName" | "password" | "quotaBytes" | "grants";
const FIELDS: Field[] = ["address", "displayName", "password", "quotaBytes", "grants"];

export function validateLocalPart(local: string): MessageDescriptor | null {
  if (!local) return msg`Enter the part before the @.`;
  if (!LOCAL_PART.test(local)) return msg`Use letters, digits, dots, hyphens, underscores or plus signs.`;
  return null;
}

export function CreateUserDialog({
  open,
  onClose,
  onCreated,
  defaultDomain,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (user: User) => void;
  defaultDomain?: string;
}) {
  const { t, i18n } = useLingui();
  const { can } = useSession();
  const { names } = useDomains();
  const authLost = useAuthLost();
  const fullScreen = useMediaQuery(useTheme().breakpoints.down("sm"));
  const titleId = useId();
  const [local, setLocal] = useState("");
  const [domain, setDomain] = useState(defaultDomain ?? "");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [quota, setQuota] = useState({ amount: "", unit: "GB" as "MB" | "GB" });
  const [grants, setGrants] = useState<Grant[]>([]);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<Field, MessageDescriptor>>>({});
  const [formError, setFormError] = useState<MessageDescriptor | null>(null);
  const chosenDomain = names.includes(domain) ? domain : (names[0] ?? "");

  const reset = () => {
    setLocal("");
    setDisplayName("");
    setPassword("");
    setQuota({ amount: "", unit: "GB" });
    setGrants([]);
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
    const quotaBytes = parseQuota(quota.amount, quota.unit);
    const local_ = local.trim().toLowerCase();
    const found: Partial<Record<Field, MessageDescriptor>> = {};
    const addressError = validateLocalPart(local_) ?? (chosenDomain ? null : msg`Add a domain first.`);
    if (addressError) found.address = addressError;
    if (!displayName.trim()) found.displayName = msg`Enter a display name.`;
    if (!password) found.password = msg`Enter a password or generate one.`;
    else if ([...password].length < MIN_PASSWORD_LENGTH) found.password = msg`Too short: use at least 10 characters.`;
    if (Number.isNaN(quotaBytes)) found.quotaBytes = msg`Enter a number, or leave it empty for unlimited.`;
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;

    setBusy(true);
    try {
      const user = await adminApi.createUser({
        address: `${local_}@${chosenDomain}`,
        displayName: displayName.trim(),
        password,
        quotaBytes,
        ...(can.canEditGrants && grants.length > 0 ? { grants } : {}),
      });
      reset();
      onCreated(user);
    } catch (failure) {
      if (authLost(failure)) return;
      const mapped = formErrors(failure, FIELDS);
      setErrors(mapped.fields);
      setFormError(mapped.form);
    } finally {
      setBusy(false);
    }
  };

  const text = (field: Field) => (errors[field] ? i18n._(errors[field]) : null);
  /** Wraps a setter so that editing a field clears its error. */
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
      fullScreen={fullScreen}
      slotProps={{ paper: { component: "form", onSubmit: submit, noValidate: true, sx: fullScreen ? { borderRadius: 0 } : undefined } as object }}
    >
      <DialogTitle id={titleId}>
        <Trans>Add a user</Trans>
      </DialogTitle>
      <DialogContent>
        <Typography color="text.secondary" sx={{ mb: 2.5 }}>
          <Trans>The user signs in to the webmail and mail apps with this address and password.</Trans>
        </Typography>
        {formError && (
          <Alert severity="error" role="alert" sx={{ mb: 2 }}>
            {i18n._(formError)}
          </Alert>
        )}
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
          <AddressField
            label={t`Address`}
            local={local}
            domain={chosenDomain}
            domains={names}
            onLocalChange={editing("address", setLocal)}
            onDomainChange={editing("address", setDomain)}
            error={text("address")}
            disabled={busy}
            autoFocus
          />
          <TextField
            label={t`Display name`}
            value={displayName}
            onChange={(event) => editing("displayName", setDisplayName)(event.target.value)}
            error={Boolean(errors.displayName)}
            helperText={text("displayName") ?? t`Shown to recipients, for example "Ana Souza".`}
            disabled={busy}
            fullWidth
            autoComplete="off"
          />
          <PasswordField label={t`Password`} value={password} onChange={editing("password", setPassword)} error={text("password")} disabled={busy} />
          <Box sx={{ mt: 1 }}>
            <QuotaField
              amount={quota.amount}
              unit={quota.unit}
              onAmountChange={editing("quotaBytes", (amount: string) => setQuota((current) => ({ ...current, amount })))}
              onUnitChange={(unit) => setQuota((current) => ({ ...current, unit }))}
              error={text("quotaBytes")}
              disabled={busy}
            />
          </Box>
          {can.canEditGrants && (
            <>
              <Divider />
              <Typography variant="subtitle1" component="h3">
                <Trans>Admin roles</Trans>
              </Typography>
              <GrantsEditor value={grants} onChange={setGrants} domains={names} disabled={busy} error={text("grants")} />
            </>
          )}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={busy}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="contained" disabled={busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}>
          <Trans>Add user</Trans>
        </Button>
      </DialogActions>
    </Dialog>
  );
}
