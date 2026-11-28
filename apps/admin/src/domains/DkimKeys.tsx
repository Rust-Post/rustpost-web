import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import AddIcon from "@mui/icons-material/Add";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import HistoryIcon from "@mui/icons-material/HistoryOutlined";
import HourglassEmptyIcon from "@mui/icons-material/HourglassEmptyOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormLabel from "@mui/material/FormLabel";
import Radio from "@mui/material/Radio";
import RadioGroup from "@mui/material/RadioGroup";
import Skeleton from "@mui/material/Skeleton";
import type { SvgIconProps } from "@mui/material/SvgIcon";
import Typography from "@mui/material/Typography";
import { ConfirmDialog, MONO_STACK } from "@rustpost/ui";
import { useId, useState, type ComponentType, type FormEvent } from "react";
import { adminApi } from "../api/admin.ts";
import { problemCode } from "../api/http.ts";
import { problemMessage } from "../api/problems.ts";
import type { DkimAlgorithm, DkimKey, DnsRecordCheck } from "../api/types.ts";
import { useAuthLost } from "../auth/session.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { Surface } from "../components/Surface.tsx";
import { useLoad } from "../components/useLoad.ts";
import { formatDate } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { useToast } from "../shell/toasts.tsx";
import { CopyCell, mono } from "./DnsRecords.tsx";
import { Badge, StatusBadge, useToneColor, type Tone } from "./dnsStatus.tsx";

const ALGORITHMS: Record<string, MessageDescriptor> = {
  rsa: msg`RSA`,
  ed25519: msg`Ed25519`,
};

interface StateInfo {
  label: MessageDescriptor;
  icon: ComponentType<SvgIconProps>;
  tone: Tone;
  note: MessageDescriptor;
}

const STATES: Record<string, StateInfo> = {
  pending: {
    label: msg`Pending`,
    icon: HourglassEmptyIcon,
    tone: "warning",
    note: msg`Not used yet. Publish its record, check that DNS has it, then activate it.`,
  },
  active: { label: msg({ context: "DKIM key", message: "Active" }), icon: CheckCircleOutlineIcon, tone: "success", note: msg`Outgoing mail is signed with this key.` },
  retired: {
    label: msg`Retired`,
    icon: HistoryIcon,
    tone: "neutral",
    note: msg`No longer signs mail. Keep its record for about a week so mail already sent still verifies, then delete the key and the record.`,
  },
};

function StateBadge({ state }: { state: string }) {
  const { i18n } = useLingui();
  const color = useToneColor();
  const info = STATES[state];
  if (!info) return <Badge icon={null}>{state}</Badge>;
  const Icon = info.icon;
  return <Badge icon={<Icon aria-hidden sx={{ fontSize: 16, color: color(info.tone) }} />}>{i18n._(info.label)}</Badge>;
}

function CreateKeyDialog({ domain, open, onClose, onCreated }: { domain: string; open: boolean; onClose: () => void; onCreated: (key: DkimKey) => void }) {
  const { t, i18n } = useLingui();
  const authLost = useAuthLost();
  const titleId = useId();
  const [algorithm, setAlgorithm] = useState<DkimAlgorithm>("rsa");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const close = () => {
    if (busy) return;
    setError(null);
    onClose();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const key = await adminApi.createDkimKey(domain, algorithm);
      onCreated(key);
    } catch (failure) {
      if (!authLost(failure)) setError(failure);
    } finally {
      setBusy(false);
    }
  };

  const option = (value: DkimAlgorithm, hint: string) => (
    <FormControlLabel
      value={value}
      control={<Radio />}
      disabled={busy}
      sx={{ alignItems: "flex-start", mt: 0.5 }}
      label={
        <Box sx={{ pt: 1 }}>
          <Typography component="span" sx={{ display: "block", fontWeight: 600 }}>
            {i18n._(ALGORITHMS[value]!)}
          </Typography>
          <Typography component="span" variant="body2" color="text.secondary" sx={{ display: "block" }}>
            {hint}
          </Typography>
        </Box>
      }
    />
  );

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
        <Trans>Create a DKIM key</Trans>
      </DialogTitle>
      <DialogContent>
        <Typography color="text.secondary" sx={{ mb: 2 }}>
          <Trans>The new key starts as pending: nothing is signed with it until you publish its record and activate it.</Trans>
        </Typography>
        <FormControl>
          <FormLabel id={`${titleId}-kind`}>
            <Trans>Kind of key</Trans>
          </FormLabel>
          <RadioGroup aria-labelledby={`${titleId}-kind`} value={algorithm} onChange={(_event, value) => setAlgorithm(value as DkimAlgorithm)}>
            {option("rsa", t`Every receiver understands it. This is the key a domain must have.`)}
            {option("ed25519", t`Newer, with a much shorter record. Some receivers ignore it, so use it next to an RSA key, not instead of one.`)}
          </RadioGroup>
        </FormControl>
        {Boolean(error) && (
          <Alert severity="error" role="alert" sx={{ mt: 2 }}>
            {i18n._(problemMessage(error))}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={busy}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="contained" disabled={busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}>
          <Trans>Create key</Trans>
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/**
 * The domain's DKIM signing keys and their rotation: create a pending key,
 * publish its record, activate it, delete the retired one. Server admins only.
 */
export function DkimKeys({
  domain,
  checked,
  onChanged,
}: {
  domain: string;
  /** The latest DNS check, to show whether each key's record is published. */
  checked: readonly DnsRecordCheck[] | null;
  /** Called after any change, so the page checks the records again. */
  onChanged: () => void;
}) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const toast = useToast();
  const authLost = useAuthLost();
  const keys = useLoad((signal) => adminApi.dkimKeys(domain, signal), `dkim:${domain}`);
  const [creating, setCreating] = useState(false);
  const [activating, setActivating] = useState<string | null>(null);
  const [forcing, setForcing] = useState<DkimKey | null>(null);
  const [deleting, setDeleting] = useState<DkimKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [dialogError, setDialogError] = useState<unknown>(null);

  const changed = () => {
    keys.reload();
    onChanged();
  };

  const activate = async (key: DkimKey, force: boolean) => {
    setError(null);
    setDialogError(null);
    if (force) setBusy(true);
    else setActivating(key.selector);
    try {
      await adminApi.activateDkimKey(domain, key.selector, force);
      setForcing(null);
      toast(t`${key.selector} is now active. Outgoing mail is signed with it.`);
      changed();
    } catch (failure) {
      if (authLost(failure)) return;
      // The server looked the record up and didn't find this key: explain,
      // and let the administrator insist.
      if (!force && problemCode(failure) === "dkim.not_published") setForcing(key);
      else if (force) setDialogError(failure);
      else setError(failure);
    } finally {
      setBusy(false);
      setActivating(null);
    }
  };

  const remove = async (key: DkimKey) => {
    setBusy(true);
    setDialogError(null);
    try {
      await adminApi.deleteDkimKey(domain, key.selector);
      setDeleting(null);
      toast(t`${key.selector} deleted. You can remove its record from DNS.`);
      changed();
    } catch (failure) {
      if (!authLost(failure)) setDialogError(failure);
    } finally {
      setBusy(false);
    }
  };

  const dialogAlert = dialogError ? (
    <Alert severity="error" role="alert">
      {i18n._(problemMessage(dialogError))}
    </Alert>
  ) : null;
  const list = keys.data ?? [];
  const forcingSelector = forcing?.selector ?? "";
  const deletingSelector = deleting?.selector ?? "";

  return (
    <Surface
      title={t`DKIM keys`}
      description={
        <Trans>
          Outgoing mail is signed with the active key of each kind. To replace a key, create a new one, publish its
          record and activate it once the check finds it. Delete the retired key about a week later, so mail already
          sent still verifies.
        </Trans>
      }
      actions={
        <Button variant="outlined" startIcon={<AddIcon />} onClick={() => setCreating(true)}>
          <Trans>Create new key</Trans>
        </Button>
      }
    >
      {keys.error ? (
        <Box sx={{ px: { xs: 2, sm: 3 } }}>
          <LoadError error={keys.error} onRetry={keys.reload} />
        </Box>
      ) : null}
      {error ? (
        <Box sx={{ px: { xs: 2, sm: 3 }, pb: 2 }}>
          <Alert severity="error" role="alert" onClose={() => setError(null)} slotProps={{ closeButton: { "aria-label": t`Dismiss` } }}>
            {i18n._(problemMessage(error))}
          </Alert>
        </Box>
      ) : null}
      {keys.loading && !keys.data ? (
        <Box sx={{ px: 3, pb: 2 }}>
          <Skeleton height={44} />
          <Skeleton height={44} />
        </Box>
      ) : (
        <Box component="ul" aria-label={t`DKIM keys`} sx={{ listStyle: "none", m: 0, p: 0 }}>
          {list.map((key) => {
            const inDns = checked?.find((record) => record.purpose === "dkim" && record.name === key.record.name);
            const algorithm = ALGORITHMS[key.algorithm];
            const note = STATES[key.state]?.note;
            const created = formatDate(key.createdAt, intl);
            const activated = key.activatedAt ? formatDate(key.activatedAt, intl) : "";
            return (
              <Box component="li" key={key.selector} sx={{ px: { xs: 2, sm: 3 }, py: 2, borderTop: 1, borderColor: "divider" }}>
                <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                  <StateBadge state={key.state} />
                  <Typography component="span" dir="ltr" sx={{ fontFamily: MONO_STACK, fontWeight: 700, overflowWrap: "anywhere" }}>
                    {key.selector}
                  </Typography>
                  <Chip size="small" variant="outlined" label={algorithm ? i18n._(algorithm) : key.algorithm} />
                  <Box sx={{ flex: "1 1 auto" }} />
                  {key.state === "pending" && (
                    <Button
                      size="small"
                      variant="contained"
                      disabled={activating !== null}
                      startIcon={activating === key.selector ? <CircularProgress size={14} color="inherit" /> : null}
                      aria-label={t`Activate ${key.selector}`}
                      onClick={() => void activate(key, false)}
                    >
                      <Trans>Activate</Trans>
                    </Button>
                  )}
                  {(key.state === "pending" || key.state === "retired") && (
                    <Button
                      size="small"
                      color="error"
                      startIcon={<DeleteOutlineIcon />}
                      aria-label={t`Delete ${key.selector}`}
                      onClick={() => {
                        setDialogError(null);
                        setDeleting(key);
                      }}
                    >
                      <Trans>Delete</Trans>
                    </Button>
                  )}
                </Box>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                  {key.activatedAt ? <Trans>Created {created}, activated {activated}.</Trans> : <Trans>Created {created}, not activated yet.</Trans>}{" "}
                  {note ? i18n._(note) : null}
                </Typography>
                {inDns && key.state !== "retired" && (
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 1, flexWrap: "wrap" }}>
                    <Typography variant="body2" color="text.secondary">
                      <Trans>Its record in DNS:</Trans>
                    </Typography>
                    <StatusBadge record={inDns} />
                  </Box>
                )}
                <Box sx={{ display: "grid", columnGap: 3, rowGap: 1, mt: 1, gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "minmax(0, 2fr) minmax(0, 3fr)" } }}>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="caption" color="text.secondary" component="p">
                      <Trans>Name</Trans>
                    </Typography>
                    <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
                      <Box dir="ltr" sx={{ ...mono, flex: 1, pt: 0.5, textAlign: "start" }}>
                        {key.record.name}
                      </Box>
                      <CopyCell value={key.record.name} label={t`Copy record name of key ${key.selector}`} />
                    </Box>
                  </Box>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="caption" color="text.secondary" component="p">
                      <Trans>Value ({key.record.type} record)</Trans>
                    </Typography>
                    <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
                      <Box dir="ltr" sx={{ ...mono, flex: 1, pt: 0.5, textAlign: "start" }}>
                        {key.record.value}
                      </Box>
                      <CopyCell value={key.record.value} label={t`Copy record value of key ${key.selector}`} />
                    </Box>
                  </Box>
                </Box>
              </Box>
            );
          })}
        </Box>
      )}
      <CreateKeyDialog
        domain={domain}
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(key) => {
          setCreating(false);
          toast(t`${key.selector} created. Publish its record, then activate it.`);
          changed();
        }}
      />
      <ConfirmDialog
        open={Boolean(forcing)}
        title={t`${forcingSelector} isn't in DNS yet`}
        confirmLabel={t`Activate anyway`}
        destructive
        busy={busy}
        error={dialogAlert}
        onConfirm={() => forcing && void activate(forcing, true)}
        onClose={() => setForcing(null)}
      >
        <p>
          <Trans>
            The server looked for this key's record in DNS and didn't find it, so the key was not activated. Publish
            the record shown for this key first. A new record can take a few hours to appear: if you just added it,
            wait and check again.
          </Trans>
        </p>
        <p>
          <Trans>
            If you activate it anyway, mail is signed with a key that receivers can't look up, and it may be rejected
            or land in spam until the record is published.
          </Trans>
        </p>
      </ConfirmDialog>
      <ConfirmDialog
        open={Boolean(deleting)}
        title={t`Delete key ${deletingSelector}?`}
        confirmLabel={t`Delete key`}
        destructive
        busy={busy}
        error={dialogAlert}
        onConfirm={() => deleting && void remove(deleting)}
        onClose={() => setDeleting(null)}
      >
        {deleting?.state === "retired" ? (
          <Trans>
            Mail that was signed with this key stops verifying once its record is gone. If the key was retired less
            than a week ago, wait a little longer. Afterwards, remove its record from DNS too.
          </Trans>
        ) : (
          <Trans>This key was never used to sign mail. If you already published its record, remove it from DNS too.</Trans>
        )}
      </ConfirmDialog>
    </Surface>
  );
}
