import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import AddIcon from "@mui/icons-material/Add";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormLabel from "@mui/material/FormLabel";
import IconButton from "@mui/material/IconButton";
import Radio from "@mui/material/Radio";
import RadioGroup from "@mui/material/RadioGroup";
import Skeleton from "@mui/material/Skeleton";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { ConfirmDialog } from "@rustpost/ui";
import { useId, useState, type FormEvent } from "react";
import { antispamApi, type SenderEntry, type SenderKind, type SenderList } from "../api/antispam.ts";
import { problemMessage } from "../api/problems.ts";
import { useAuthLost } from "../auth/session.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { hideBelow, visuallyHidden } from "../components/styles.ts";
import { Surface } from "../components/Surface.tsx";
import { useLoad } from "../components/useLoad.ts";
import { useToast } from "../shell/toasts.tsx";
import { antispamErrors } from "./text.tsx";

const KINDS: Record<string, MessageDescriptor> = {
  address: msg`Address`,
  domain: msg`Domain`,
  ip: msg`IP address or network`,
};

/** Sample values; addresses and domains are not translated. */
const EXAMPLE_ADDRESS = "name@example.org";
const EXAMPLE_DOMAIN = "example.org";
const EXAMPLE_NETWORK = "192.0.2.0/24";
const example = (kind: SenderKind) => (kind === "address" ? EXAMPLE_ADDRESS : kind === "domain" ? EXAMPLE_DOMAIN : EXAMPLE_NETWORK);

/** Why an allowed address or domain needs proof. Shown where it matters. */
function ProofRule() {
  return (
    <Trans>
      An allowed address or domain only counts when the message proves it really comes from that domain: SPF passes
      for the sender the delivering server names, or a DKIM signature of the domain in the From line verifies. Anyone
      can write any sender address on a message, so without that proof the entry is ignored and the message is
      filtered like any other. Otherwise forging an allowed sender would be a way around the filter.
    </Trans>
  );
}

function SenderDialog({ list, onClose, onCreated }: { list: SenderList; onClose: () => void; onCreated: (entry: SenderEntry) => void }) {
  const { t, i18n } = useLingui();
  const authLost = useAuthLost();
  const titleId = useId();
  const [kind, setKind] = useState<SenderKind>("address");
  const [value, setValue] = useState("");
  const [action, setAction] = useState<"reject" | "junk">("reject");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, MessageDescriptor>>({});
  const [formError, setFormError] = useState<MessageDescriptor | null>(null);
  const allow = list === "allow";

  const close = () => {
    if (!busy) onClose();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (!value.trim()) {
      setErrors({ value: msg`Enter the sender.` });
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      onCreated(await antispamApi.createSender({ list, kind, value: value.trim(), note: note.trim(), ...(allow ? {} : { action }) }));
    } catch (failure) {
      if (authLost(failure)) return;
      const result = antispamErrors(failure, (field) => field === "value" || field === "note");
      setErrors(result.fields);
      setFormError(result.form);
    } finally {
      setBusy(false);
    }
  };

  const hints: Record<SenderKind, string> = {
    address: t`One e-mail address, such as name@example.org.`,
    domain: t`A domain, such as example.org. Its subdomains are included.`,
    ip: t`The address of the delivering server, or a network in CIDR notation such as 192.0.2.0/24.`,
  };

  return (
    <Dialog
      open
      onClose={close}
      aria-labelledby={titleId}
      fullWidth
      maxWidth="sm"
      slotProps={{ paper: { component: "form", onSubmit: submit, noValidate: true } as object }}
    >
      <DialogTitle id={titleId}>{allow ? <Trans>Allow a sender</Trans> : <Trans>Block a sender</Trans>}</DialogTitle>
      <DialogContent>
        {formError && (
          <Alert severity="error" role="alert" sx={{ mb: 2 }}>
            {i18n._(formError)}
          </Alert>
        )}
        <Box sx={{ display: "grid", gap: 2.5, pt: 1 }}>
          <FormControl>
            <FormLabel id={`${titleId}-kind`}>
              <Trans>Kind of entry</Trans>
            </FormLabel>
            <RadioGroup
              aria-labelledby={`${titleId}-kind`}
              value={kind}
              onChange={(_event, next) => {
                setKind(next as SenderKind);
                setErrors({});
              }}
            >
              {(Object.keys(KINDS) as SenderKind[]).map((option) => (
                <FormControlLabel key={option} value={option} control={<Radio />} disabled={busy} label={i18n._(KINDS[option]!)} />
              ))}
            </RadioGroup>
          </FormControl>
          <TextField
            label={t`Sender`}
            placeholder={example(kind)}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            error={Boolean(errors.value)}
            helperText={errors.value ? i18n._(errors.value) : hints[kind]}
            disabled={busy}
            fullWidth
            autoFocus
            slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none", autoComplete: "off" } }}
          />
          {allow && kind !== "ip" && (
            <Alert severity="info" variant="outlined" role="note">
              <ProofRule />
            </Alert>
          )}
          {allow && kind === "ip" && (
            <Alert severity="info" variant="outlined" role="note">
              <Trans>
                Mail from this address skips the blocklists and the score, whoever it claims to be from. Allow only
                servers you trust, such as your own relays.
              </Trans>
            </Alert>
          )}
          {!allow && (
            <FormControl>
              <FormLabel id={`${titleId}-action`}>
                <Trans>What happens to its mail</Trans>
              </FormLabel>
              <RadioGroup aria-labelledby={`${titleId}-action`} value={action} onChange={(_event, next) => setAction(next as "reject" | "junk")}>
                <FormControlLabel value="reject" control={<Radio />} disabled={busy} label={t`Refuse it: nothing is delivered and the sending server is told`} />
                <FormControlLabel value="junk" control={<Radio />} disabled={busy} label={t`Deliver it to the Junk folder`} />
              </RadioGroup>
            </FormControl>
          )}
          <TextField
            label={t`Note (optional)`}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            error={Boolean(errors.note)}
            helperText={errors.note ? i18n._(errors.note) : t`Why this entry exists, for whoever reads the list later.`}
            disabled={busy}
            fullWidth
            slotProps={{ htmlInput: { maxLength: 200 } }}
          />
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={busy}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="contained" disabled={busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}>
          {allow ? <Trans>Allow sender</Trans> : <Trans>Block sender</Trans>}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function SenderTable({ list, entries, loading, onRemove }: { list: SenderList; entries: SenderEntry[]; loading: boolean; onRemove: (entry: SenderEntry) => void }) {
  const { t, i18n } = useLingui();
  const allow = list === "allow";
  const columns = allow ? 4 : 5;
  return (
    <>
      <TableContainer>
        <Table aria-label={allow ? t`Allowed senders` : t`Blocked senders`}>
          <TableHead>
            <TableRow>
              <TableCell>
                <Trans>Sender</Trans>
              </TableCell>
              <TableCell>
                <Trans>Kind</Trans>
              </TableCell>
              {!allow && (
                <TableCell>
                  <Trans>Its mail is</Trans>
                </TableCell>
              )}
              <TableCell sx={hideBelow("sm")}>
                <Trans>Note</Trans>
              </TableCell>
              <TableCell align="right">
                <Box component="span" sx={visuallyHidden}>
                  <Trans>Actions</Trans>
                </Box>
              </TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading &&
              Array.from({ length: 2 }, (_, index) => (
                <TableRow key={index}>
                  <TableCell colSpan={columns}>
                    <Skeleton />
                  </TableCell>
                </TableRow>
              ))}
            {entries.map((entry) => (
              <TableRow key={entry.id} hover>
                <TableCell sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>
                  <span dir="ltr">{entry.value}</span>
                </TableCell>
                <TableCell>{KINDS[entry.kind] ? i18n._(KINDS[entry.kind]!) : entry.kind}</TableCell>
                {!allow && <TableCell>{entry.action === "junk" ? <Trans>Sent to Junk</Trans> : <Trans>Refused</Trans>}</TableCell>}
                <TableCell sx={{ ...hideBelow("sm"), overflowWrap: "anywhere" }}>{entry.note}</TableCell>
                <TableCell align="right" sx={{ py: 0.5 }}>
                  <Tooltip title={t`Remove ${entry.value}`}>
                    <IconButton aria-label={t`Remove ${entry.value}`} onClick={() => onRemove(entry)}>
                      <DeleteOutlineIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {!loading && entries.length === 0 && (
        <Typography color="text.secondary" sx={{ px: { xs: 2, sm: 3 }, py: 3 }}>
          {allow ? <Trans>No allowed senders. Mail from everyone goes through the filter.</Trans> : <Trans>No blocked senders.</Trans>}
        </Typography>
      )}
    </>
  );
}

/** Senders that always pass the filter, and senders that never do. */
export function SendersPanel() {
  const { t, i18n } = useLingui();
  const toast = useToast();
  const authLost = useAuthLost();
  const senders = useLoad((signal) => antispamApi.senders(signal), "antispam-senders");
  const [adding, setAdding] = useState<SenderList | null>(null);
  const [removing, setRemoving] = useState<SenderEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [removeError, setRemoveError] = useState<unknown>(null);
  const entries = senders.data ?? [];
  const loading = senders.loading && !senders.data;
  const removingValue = removing?.value ?? "";

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    setRemoveError(null);
    try {
      await antispamApi.deleteSender(removing.id);
      senders.setData(entries.filter((entry) => entry.id !== removing.id));
      toast(t`${removingValue} removed.`);
      setRemoving(null);
    } catch (failure) {
      if (!authLost(failure)) setRemoveError(failure);
    } finally {
      setBusy(false);
    }
  };

  const addButton = (list: SenderList) => (
    <Button variant="outlined" startIcon={<AddIcon />} onClick={() => setAdding(list)} disabled={!senders.data}>
      {list === "allow" ? <Trans>Allow a sender</Trans> : <Trans>Block a sender</Trans>}
    </Button>
  );

  return (
    <>
      {senders.error ? <LoadError error={senders.error} onRetry={senders.reload} /> : null}
      <Alert severity="info" variant="outlined" role="note" sx={{ mb: 3 }}>
        <AlertTitle>
          <Trans>How these lists are used</Trans>
        </AlertTitle>
        <Typography variant="body2" component="p" sx={{ mb: 1 }}>
          <Trans>
            They are checked before anything else, in this order: allowed IP addresses, blocked IP addresses, allowed
            addresses and domains, blocked addresses and domains. The first entry that matches decides, and the rest of
            the filter only sees mail that matches none.
          </Trans>
        </Typography>
        <Typography variant="body2" component="p">
          <ProofRule />
        </Typography>
      </Alert>
      <Surface
        title={t`Allowed senders`}
        description={t`Their mail is delivered to the inbox without blocklists or a score. SPF, DKIM and DMARC are still checked and recorded in the message's headers.`}
        actions={addButton("allow")}
      >
        <SenderTable list="allow" entries={entries.filter((entry) => entry.list === "allow")} loading={loading} onRemove={setRemoving} />
      </Surface>
      <Surface title={t`Blocked senders`} description={t`Their mail is refused or delivered to Junk, whatever else is true about it. No proof is needed to block.`} actions={addButton("block")}>
        <SenderTable list="block" entries={entries.filter((entry) => entry.list !== "allow")} loading={loading} onRemove={setRemoving} />
      </Surface>
      {adding && (
        <SenderDialog
          key={adding}
          list={adding}
          onClose={() => setAdding(null)}
          onCreated={(entry) => {
            setAdding(null);
            senders.setData([entry, ...entries]);
            toast(entry.list === "allow" ? t`${entry.value} is now allowed.` : t`${entry.value} is now blocked.`);
          }}
        />
      )}
      <ConfirmDialog
        open={Boolean(removing)}
        title={t`Remove ${removingValue}?`}
        confirmLabel={t`Remove entry`}
        destructive
        busy={busy}
        error={
          removeError ? (
            <Alert severity="error" role="alert">
              {i18n._(problemMessage(removeError))}
            </Alert>
          ) : null
        }
        onConfirm={() => void remove()}
        onClose={() => {
          setRemoving(null);
          setRemoveError(null);
        }}
      >
        {removing?.list === "allow" ? (
          <Trans>Mail from this sender goes through the filter again, like everyone else's.</Trans>
        ) : (
          <Trans>Mail from this sender is no longer blocked; the filter decides about it.</Trans>
        )}
      </ConfirmDialog>
    </>
  );
}
