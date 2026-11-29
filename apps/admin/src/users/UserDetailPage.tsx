import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import AddIcon from "@mui/icons-material/Add";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import BlockIcon from "@mui/icons-material/Block";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutlined";
import CloseIcon from "@mui/icons-material/Close";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import IconButton from "@mui/material/IconButton";
import List from "@mui/material/List";
import ListItem from "@mui/material/ListItem";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import FormControlLabel from "@mui/material/FormControlLabel";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { ProblemError } from "@rustpost/jmap-client";
import { ConfirmDialog, CopyButton, PageHeader } from "@rustpost/ui";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { adminApi } from "../api/admin.ts";
import { formErrors, problemMessage } from "../api/problems.ts";
import type { Grant, User, UserDirectory, UserPatch } from "../api/types.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { Surface } from "../components/Surface.tsx";
import { useLoad } from "../components/useLoad.ts";
import { useDomains } from "../domains/DomainsContext.tsx";
import { bytesToQuota, formatDate, formatRelative } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { navigate, useLinkProps } from "../router.tsx";
import { domainOf } from "../roles.ts";
import { UserFilters } from "../sieve/UserFilters.tsx";
import { NotFoundPage } from "../shell/SimplePages.tsx";
import { PageLoading } from "../shell/Loading.tsx";
import { useToast } from "../shell/toasts.tsx";
import { validateLocalPart } from "./CreateUserDialog.tsx";
import { AddressField, PasswordField, QuotaField, parseQuota } from "./fields.tsx";
import { GrantsEditor, sameGrants, useRoleLabel } from "./grants.tsx";
import { MIN_PASSWORD_LENGTH } from "./password.ts";
import { StatusChip, UsageBar, UserAvatar } from "./UserBits.tsx";

/** `fields` are the form's fields, top-level (`displayName`) or nested (`directory.title`). */
type Save = (patch: UserPatch, fields: readonly (keyof UserPatch | `directory.${keyof UserDirectory}`)[], done: string) => Promise<Record<string, MessageDescriptor> | null>;

/** Sends a PATCH; returns field errors (or null on success). */
function useSave(user: User, onSaved: (user: User) => void): { save: Save; error: MessageDescriptor | null } {
  const authLost = useAuthLost();
  const toast = useToast();
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const save: Save = async (patch, fields, done) => {
    setError(null);
    try {
      onSaved(await adminApi.updateUser(user.id, patch));
      toast(done);
      return null;
    } catch (failure) {
      if (authLost(failure)) return null;
      const mapped = formErrors(failure, fields);
      setError(mapped.form);
      return mapped.fields;
    }
  };
  return { save, error };
}

function SectionError({ error }: { error: MessageDescriptor | null }) {
  const { i18n } = useLingui();
  return error ? (
    <Alert severity="error" role="alert" sx={{ mb: 2 }}>
      {i18n._(error)}
    </Alert>
  ) : null;
}

function SaveButton({ busy, disabled, children }: { busy: boolean; disabled?: boolean; children: ReactNode }) {
  return (
    <Button type="submit" variant="contained" disabled={busy || disabled} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}>
      {children}
    </Button>
  );
}

function ProfileSection({ user, onSaved }: { user: User; onSaved: (user: User) => void }) {
  const { t, i18n } = useLingui();
  const [name, setName] = useState(user.displayName);
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<MessageDescriptor | null>(null);
  const { save, error } = useSave(user, onSaved);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setFieldError(msg`Enter a display name.`);
      return;
    }
    setBusy(true);
    const errors = await save({ displayName: name.trim() }, ["displayName"], t`Display name saved.`);
    setFieldError(errors?.displayName ?? null);
    setBusy(false);
  };
  return (
    <Surface title={t`Profile`} padded>
      <Box component="form" onSubmit={submit} noValidate>
        <SectionError error={error} />
        <Box sx={{ display: "flex", gap: 1.5, alignItems: "flex-start", flexWrap: "wrap" }}>
          <TextField
            label={t`Display name`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            error={Boolean(fieldError)}
            helperText={fieldError ? i18n._(fieldError) : t`Shown to recipients next to the address.`}
            disabled={busy}
            sx={{ flex: "1 1 260px" }}
          />
          <Box sx={{ pt: 1 }}>
            <SaveButton busy={busy} disabled={name.trim() === user.displayName}>
              <Trans>Save</Trans>
            </SaveButton>
          </Box>
        </Box>
      </Box>
    </Surface>
  );
}

type DirectoryText = Exclude<keyof UserDirectory, "hidden">;
const DIRECTORY_TEXT: readonly DirectoryText[] = ["givenName", "surname", "title", "department", "workPhone", "mobilePhone"];

/** What other users see of this one in the directory (global address list), contacts.md 6.2. */
function DirectorySection({ user, onSaved }: { user: User; onSaved: (user: User) => void }) {
  const { t, i18n } = useLingui();
  const helpId = useId();
  const initial = user.directory;
  const [shown, setShown] = useState(!initial.hidden);
  const [values, setValues] = useState<Record<DirectoryText, string>>(
    () => Object.fromEntries(DIRECTORY_TEXT.map((field) => [field, initial[field] ?? ""])) as Record<DirectoryText, string>,
  );
  const [busy, setBusy] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, MessageDescriptor>>({});
  const { save, error } = useSave(user, onSaved);

  // Only what changed is sent; an emptied field is sent as null, which clears it.
  const patch: Partial<UserDirectory> = {};
  if (shown === initial.hidden) patch.hidden = !shown;
  for (const field of DIRECTORY_TEXT) {
    const value = values[field].trim();
    if (value !== (initial[field] ?? "")) patch[field] = value || null;
  }
  const changed = Object.keys(patch).length > 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const errors = await save({ directory: patch }, DIRECTORY_TEXT.map((field) => `directory.${field}` as const), t`Directory details saved.`);
    setFieldErrors(errors ?? {});
    setBusy(false);
  };

  const labels: Record<DirectoryText, string> = {
    givenName: t`Given name`,
    surname: t`Surname`,
    title: t`Job title`,
    department: t`Department`,
    workPhone: t`Work phone`,
    mobilePhone: t`Mobile`,
  };
  const field = (name: DirectoryText) => {
    const problem = fieldErrors[`directory.${name}`];
    const phone = name === "workPhone" || name === "mobilePhone";
    return (
      <TextField
        key={name}
        label={labels[name]}
        value={values[name]}
        onChange={(event) => setValues((current) => ({ ...current, [name]: event.target.value }))}
        error={Boolean(problem)}
        helperText={problem ? i18n._(problem) : " "}
        disabled={busy}
        autoComplete="off"
        type={phone ? "tel" : "text"}
        slotProps={{ htmlInput: phone ? { dir: "ltr", inputMode: "tel", maxLength: 40 } : { maxLength: 100 } }}
      />
    );
  };

  return (
    <Surface title={t`Directory`} description={t`The global address list: what other users of the organization see when they look this user up.`} padded>
      <Box component="form" onSubmit={submit} noValidate>
        <SectionError error={error} />
        <FormControlLabel
          control={<Switch checked={shown} onChange={(event) => setShown(event.target.checked)} disabled={busy} slotProps={{ input: { "aria-describedby": helpId } }} />}
          label={t`Show in the global address list`}
        />
        <Typography id={helpId} variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 2.5 }}>
          <Trans>Hidden users can still receive mail and sign in; other users cannot find them in the directory.</Trans>
        </Typography>
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, columnGap: 1.5, rowGap: 0.5 }}>
          {DIRECTORY_TEXT.map(field)}
        </Box>
        <Box sx={{ mt: 1 }}>
          <SaveButton busy={busy} disabled={!changed}>
            <Trans>Save directory details</Trans>
          </SaveButton>
        </Box>
      </Box>
    </Surface>
  );
}

/** `blocked` explains why disabling isn't available (own account, foreign admin). */
function SignInSection({ user, onSaved, blocked }: { user: User; onSaved: (user: User) => void; blocked: string | null }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<MessageDescriptor | null>(null);
  const [savingPassword, setSavingPassword] = useState(false);
  const [savingStatus, setSavingStatus] = useState(false);
  const busy = savingPassword || savingStatus;
  const [confirmDisable, setConfirmDisable] = useState(false);
  const { save, error } = useSave(user, onSaved);
  const address = user.address;

  const setPasswordSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if ([...password].length < MIN_PASSWORD_LENGTH) {
      setPasswordError(password ? msg`Too short: use at least 10 characters.` : msg`Enter a password or generate one.`);
      return;
    }
    setSavingPassword(true);
    const errors = await save({ password }, ["password"], t`New password set. ${address} is signed out of other web sessions.`);
    setPasswordError(errors?.password ?? null);
    if (!errors) setPassword("");
    setSavingPassword(false);
  };

  const setDisabled = async (disabled: boolean) => {
    setSavingStatus(true);
    await save({ disabled }, [], disabled ? t`${address} is disabled.` : t`${address} is enabled again.`);
    setSavingStatus(false);
    setConfirmDisable(false);
  };

  return (
    <Surface title={t`Sign-in`} padded>
      <SectionError error={error} />
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap", mb: 3 }}>
        <Box sx={{ flex: "1 1 280px" }}>
          <Typography sx={{ fontWeight: 600, mb: 0.5 }}>
            {user.disabled ? <Trans>This account is disabled</Trans> : <Trans>This account is active</Trans>}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {user.disabled ? (
              <Trans>The user can't sign in to the webmail, IMAP or SMTP. Mail sent to them is still accepted.</Trans>
            ) : user.lastLoginAt ? (
              <Trans>Last signed in {formatRelative(user.lastLoginAt, intl)}.</Trans>
            ) : (
              <Trans>Hasn't signed in yet.</Trans>
            )}
          </Typography>
        </Box>
        {user.disabled ? (
          <Button
            variant="contained"
            startIcon={savingStatus ? <CircularProgress size={16} color="inherit" /> : <CheckCircleOutlineIcon />}
            onClick={() => void setDisabled(false)}
            disabled={busy}
          >
            <Trans>Enable account</Trans>
          </Button>
        ) : (
          <Tooltip title={blocked ?? ""}>
            <span>
              <Button variant="outlined" color="error" startIcon={<BlockIcon />} onClick={() => setConfirmDisable(true)} disabled={busy || Boolean(blocked)}>
                <Trans>Disable account</Trans>
              </Button>
            </span>
          </Tooltip>
        )}
      </Box>
      <Box component="form" onSubmit={setPasswordSubmit} noValidate>
        <Typography sx={{ fontWeight: 600, mb: 0.5 }}>
          <Trans>Reset password</Trans>
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          <Trans>Setting a new password signs the user out of their other web sessions. Tell them the new password in person or another safe way.</Trans>
        </Typography>
        <Box sx={{ display: "flex", gap: 1.5, alignItems: "flex-start", flexWrap: "wrap" }}>
          <Box sx={{ flex: "1 1 320px" }}>
            <PasswordField
              label={t`New password`}
              value={password}
              onChange={setPassword}
              error={passwordError ? i18n._(passwordError) : null}
              disabled={busy}
            />
          </Box>
          <Box sx={{ pt: 1 }}>
            <SaveButton busy={savingPassword} disabled={!password}>
              <Trans>Set password</Trans>
            </SaveButton>
          </Box>
        </Box>
      </Box>
      <ConfirmDialog
        open={confirmDisable}
        title={t`Disable ${address}?`}
        confirmLabel={t`Disable`}
        destructive
        busy={savingStatus}
        onConfirm={() => void setDisabled(true)}
        onClose={() => setConfirmDisable(false)}
      >
        <Trans>
          They can no longer sign in to the webmail, IMAP or SMTP, and their open web sessions end. Mail sent to them is
          still accepted and kept. You can enable the account again at any time.
        </Trans>
      </ConfirmDialog>
    </Surface>
  );
}

function StorageSection({ user, onSaved }: { user: User; onSaved: (user: User) => void }) {
  const { t, i18n } = useLingui();
  const initial = user.quotaBytes === null ? { amount: "", unit: "GB" as const } : bytesToQuota(user.quotaBytes);
  const [quota, setQuota] = useState<{ amount: string; unit: "MB" | "GB" }>(initial);
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<MessageDescriptor | null>(null);
  const { save, error } = useSave(user, onSaved);
  const parsed = parseQuota(quota.amount, quota.unit);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (Number.isNaN(parsed)) {
      setFieldError(msg`Enter a number, or leave it empty for unlimited.`);
      return;
    }
    setBusy(true);
    const errors = await save({ quotaBytes: parsed }, ["quotaBytes"], t`Quota saved.`);
    setFieldError(errors?.quotaBytes ?? null);
    setBusy(false);
  };

  return (
    <Surface title={t`Storage`} padded>
      <SectionError error={error} />
      <Box sx={{ mb: 3 }}>
        <UsageBar used={user.usedBytes} quota={user.quotaBytes} />
      </Box>
      <Box component="form" onSubmit={submit} noValidate sx={{ display: "flex", gap: 1.5, alignItems: "flex-start", flexWrap: "wrap" }}>
        <Box sx={{ flex: "1 1 280px", maxWidth: 420 }}>
          <QuotaField
            amount={quota.amount}
            unit={quota.unit}
            onAmountChange={(amount) => setQuota((current) => ({ ...current, amount }))}
            onUnitChange={(unit) => setQuota((current) => ({ ...current, unit }))}
            error={fieldError ? i18n._(fieldError) : null}
            disabled={busy}
          />
        </Box>
        <Box sx={{ pt: 1 }}>
          <SaveButton busy={busy} disabled={parsed === user.quotaBytes}>
            <Trans>Save quota</Trans>
          </SaveButton>
        </Box>
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        <Trans>The server records the quota but doesn't enforce it yet: mail keeps arriving above it.</Trans>
      </Typography>
    </Surface>
  );
}

function AddressesSection({ user, onChanged }: { user: User; onChanged: () => void }) {
  const { t, i18n } = useLingui();
  const authLost = useAuthLost();
  const toast = useToast();
  const { names } = useDomains();
  const [local, setLocal] = useState("");
  const [domain, setDomain] = useState(domainOf(user.address));
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<MessageDescriptor | null>(null);
  const [formError, setFormError] = useState<MessageDescriptor | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const chosen = names.includes(domain) ? domain : (names[0] ?? "");
  const primary = user.address;

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const invalid = validateLocalPart(local.trim().toLowerCase());
    setFieldError(invalid);
    setFormError(null);
    if (invalid) return;
    const address = `${local.trim().toLowerCase()}@${chosen}`;
    setBusy(true);
    try {
      await adminApi.createAlias(address, user.id);
      setLocal("");
      toast(t`${address} now delivers to ${primary}.`);
      onChanged();
    } catch (failure) {
      if (!authLost(failure)) {
        const mapped = formErrors(failure, ["address"]);
        setFieldError(mapped.fields.address ?? null);
        setFormError(mapped.form);
      }
    } finally {
      setBusy(false);
    }
  };

  const remove = async (address: string) => {
    setRemoving(address);
    setFormError(null);
    try {
      await adminApi.deleteAlias(address);
      toast(t`${address} removed.`);
      onChanged();
    } catch (failure) {
      if (!authLost(failure)) setFormError(problemMessage(failure));
    } finally {
      setRemoving(null);
    }
  };

  return (
    <Surface title={t`Addresses`} description={t`Mail to any of these addresses arrives in this mailbox.`} padded>
      {formError && (
        <Alert severity="error" role="alert" sx={{ mb: 2 }}>
          {i18n._(formError)}
        </Alert>
      )}
      <List dense disablePadding aria-label={t`Addresses`} sx={{ mb: 2 }}>
        <ListItem disableGutters>
          <ListItemIcon sx={{ minWidth: 36 }}>
            <Tooltip title={t`The primary address is the sign-in name. It can't be removed; delete or disable the user instead.`}>
              <LockOutlinedIcon fontSize="small" aria-label={t`Primary address, can't be removed`} />
            </Tooltip>
          </ListItemIcon>
          <ListItemText primary={<span dir="ltr">{primary}</span>} slotProps={{ primary: { sx: { fontWeight: 600 } } }} />
          <Chip size="small" label={t`Primary`} color="primary" variant="outlined" />
        </ListItem>
        {user.aliases.map((alias) => (
          <ListItem
            key={alias}
            disableGutters
            secondaryAction={
              <Tooltip title={t`Remove ${alias}`}>
                <span>
                  <IconButton edge="end" aria-label={t`Remove ${alias}`} onClick={() => void remove(alias)} disabled={removing !== null}>
                    {removing === alias ? <CircularProgress size={18} /> : <CloseIcon fontSize="small" />}
                  </IconButton>
                </span>
              </Tooltip>
            }
          >
            <ListItemIcon sx={{ minWidth: 36 }} />
            <ListItemText primary={<span dir="ltr">{alias}</span>} secondary={t`Alias`} />
          </ListItem>
        ))}
      </List>
      <Box component="form" onSubmit={add} noValidate>
        <Typography sx={{ fontWeight: 600, mb: 1.5 }}>
          <Trans>Add an alias</Trans>
        </Typography>
        <Box sx={{ display: "flex", gap: 1.5, alignItems: "flex-start", flexWrap: "wrap" }}>
          <Box sx={{ flex: "1 1 360px" }}>
            <AddressField
              label={t`Alias`}
              local={local}
              domain={chosen}
              domains={names}
              onLocalChange={setLocal}
              onDomainChange={setDomain}
              error={fieldError ? i18n._(fieldError) : null}
              disabled={busy}
            />
          </Box>
          <Box sx={{ pt: 1 }}>
            <Button type="submit" variant="outlined" startIcon={busy ? <CircularProgress size={16} /> : <AddIcon />} disabled={busy || !local.trim()}>
              <Trans>Add alias</Trans>
            </Button>
          </Box>
        </Box>
      </Box>
    </Surface>
  );
}

function RolesSection({ user, onSaved, isSelf }: { user: User; onSaved: (user: User) => void; isSelf: boolean }) {
  const { t } = useLingui();
  const { can } = useSession();
  const { names } = useDomains();
  const roleLabel = useRoleLabel();
  const [grants, setGrants] = useState<Grant[]>(user.grants);
  const [busy, setBusy] = useState(false);
  const { save, error } = useSave(user, onSaved);

  if (!can.canEditGrants) {
    return (
      <Surface title={t`Admin roles`} padded>
        {user.grants.length === 0 ? (
          <Typography color="text.secondary">
            <Trans>No admin roles.</Trans>
          </Typography>
        ) : (
          <Box sx={{ display: "flex", gap: 0.5, flexWrap: "wrap" }}>
            {user.grants.map((grant) => (
              <Chip key={`${grant.role}:${grant.scope}`} label={roleLabel(grant)} />
            ))}
          </Box>
        )}
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
          <Trans>Only a server administrator can change admin roles.</Trans>
        </Typography>
      </Surface>
    );
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const errors = await save({ grants }, [], t`Admin roles saved.`);
    if (errors) setGrants(user.grants);
    setBusy(false);
  };

  return (
    <Surface title={t`Admin roles`} padded>
      <Box component="form" onSubmit={submit} noValidate>
        <SectionError error={error} />
        {isSelf && (
          <Alert severity="info" variant="outlined" sx={{ mb: 2 }}>
            <Trans>This is your own account. You can't remove your own server administrator role.</Trans>
          </Alert>
        )}
        <GrantsEditor value={grants} onChange={setGrants} domains={names} disabled={busy} />
        <Box sx={{ mt: 2 }}>
          <SaveButton busy={busy} disabled={sameGrants(grants, user.grants)}>
            <Trans>Save roles</Trans>
          </SaveButton>
        </Box>
      </Box>
    </Surface>
  );
}

function DangerSection({ user, blocked }: { user: User; blocked: string | null }) {
  const { t, i18n } = useLingui();
  const authLost = useAuthLost();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const address = user.address;

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await adminApi.deleteUser(user.id);
      toast(t`${address} deleted.`);
      navigate({ page: "users" }, { replace: true });
    } catch (failure) {
      if (!authLost(failure)) setError(problemMessage(failure));
      setBusy(false);
    }
  };

  return (
    <Surface title={t`Delete user`} tone="danger" padded>
      <Box sx={{ display: "flex", gap: 2, alignItems: "center", flexWrap: "wrap" }}>
        <Typography variant="body2" color="text.secondary" sx={{ flex: "1 1 320px" }}>
          <Trans>Deletes the account, its aliases and all of its mail. This can't be undone.</Trans>
        </Typography>
        <Tooltip title={blocked ?? ""}>
          <span>
            <Button variant="contained" color="error" startIcon={<DeleteOutlineIcon />} onClick={() => setOpen(true)} disabled={Boolean(blocked)}>
              <Trans>Delete user</Trans>
            </Button>
          </span>
        </Tooltip>
      </Box>
      <ConfirmDialog
        open={open}
        title={t`Delete ${address}?`}
        confirmLabel={t`Delete user and mail`}
        destructive
        busy={busy}
        requireText={address}
        error={error ? <Alert severity="error">{i18n._(error)}</Alert> : null}
        onConfirm={() => void confirm()}
        onClose={() => {
          setOpen(false);
          setError(null);
        }}
      >
        <Trans>
          The mailbox, every message in it and its aliases are deleted for good. To keep the mail but stop sign-in,
          disable the account instead.
        </Trans>
      </ConfirmDialog>
    </Surface>
  );
}

export function UserDetailPage({ id }: { id: string }) {
  const { t } = useLingui();
  const { intl } = useLocale();
  const { me, can } = useSession();
  const link = useLinkProps();
  const rtl = useTheme().direction === "rtl";
  const loaded = useLoad((signal) => adminApi.user(id, signal), `user:${id}`);
  const user = loaded.data;
  const BackIcon = rtl ? ArrowForwardIcon : ArrowBackIcon;

  if (loaded.error instanceof ProblemError && loaded.error.code === "not_found") return <NotFoundPage />;
  const back = (
    <Button size="small" startIcon={<BackIcon />} {...link({ page: "users" })} sx={{ marginInlineStart: -1 }}>
      <Trans>Users</Trans>
    </Button>
  );
  if (!user) {
    return (
      <>
        <PageHeader before={back} title={t`User`} />
        {loaded.error ? <LoadError error={loaded.error} onRetry={loaded.reload} /> : <PageLoading />}
      </>
    );
  }

  const isSelf = user.id === me.accountId || user.address === me.username;
  // A domain admin can't change users holding admin roles beyond their domains.
  const locked = !can.serverAdmin && user.grants.some((grant) => grant.role === "server_admin" || !can.manages(grant.scope));
  const lockedText = t`Only a server administrator can change this user.`;
  const disableBlocked = isSelf ? t`You can't disable your own account.` : locked ? lockedText : null;
  const deleteBlocked = isSelf ? t`You can't delete your own account.` : locked ? lockedText : null;
  const onSaved = (next: User) => loaded.setData(next);
  // Sections keep their own form state; a fresh user object resets them.
  const version = JSON.stringify([user.displayName, user.quotaBytes, user.grants, user.directory]);

  return (
    <>
      <PageHeader
        before={back}
        title={
          <Box component="span" sx={{ display: "flex", alignItems: "center", gap: 2 }}>
            <UserAvatar user={user} size={52} />
            <Box component="span" sx={{ minWidth: 0 }}>
              <Box component="span" sx={{ display: "block" }}>
                {user.displayName || user.address}
              </Box>
              <Box component="span" sx={{ display: "flex", alignItems: "center", gap: 0.5, fontSize: 15, fontWeight: 400, color: "text.secondary" }}>
                <span dir="ltr">{user.address}</span>
                <CopyButton value={user.address} label={t`Copy address`} />
              </Box>
            </Box>
          </Box>
        }
        actions={
          <Box sx={{ display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" }}>
            <StatusChip disabled={user.disabled} />
            <Typography variant="body2" color="text.secondary">
              {t`Created ${formatDate(user.createdAt, intl)}`}
            </Typography>
          </Box>
        }
      />
      {locked && (
        <Alert severity="info" variant="outlined" sx={{ mb: 3 }}>
          <Trans>
            This user holds admin roles outside the domains you manage, so only a server administrator can change or
            delete them.
          </Trans>
        </Alert>
      )}
      <Box sx={{ display: "grid", gap: 0, gridTemplateColumns: { xs: "1fr", lg: "1fr 1fr" }, columnGap: 3, alignItems: "start" }}>
        <Box>
          <ProfileSection key={`p${version}`} user={user} onSaved={onSaved} />
          <DirectorySection key={`d${version}`} user={user} onSaved={onSaved} />
          <SignInSection user={user} onSaved={onSaved} blocked={disableBlocked} />
          <StorageSection key={`s${version}`} user={user} onSaved={onSaved} />
        </Box>
        <Box>
          <AddressesSection user={user} onChanged={loaded.reload} />
          <RolesSection key={`r${version}`} user={user} onSaved={onSaved} isSelf={isSelf} />
          <UserFilters userId={user.id} address={user.address} />
          <DangerSection user={user} blocked={deleteBlocked} />
        </Box>
      </Box>
    </>
  );
}
