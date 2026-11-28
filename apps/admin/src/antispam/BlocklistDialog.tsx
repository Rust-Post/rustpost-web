import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import AddIcon from "@mui/icons-material/Add";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import Alert from "@mui/material/Alert";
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
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useId, useState, type FormEvent } from "react";
import {
  antispamApi,
  type Blocklist,
  type BlocklistAction,
  type BlocklistKind,
  type BlocklistPreset,
  type ReturnCode,
} from "../api/antispam.ts";
import { useAuthLost } from "../auth/session.tsx";
import { antispamErrors, numberText, parseNumber } from "./text.tsx";

/** Sample values; zones and addresses are not translated. */
const EXAMPLE_ZONE = "bl.example.org";
const EXAMPLE_CODE = "127.0.0.2";
const ltr = { dir: "ltr", spellCheck: false, autoCapitalize: "none", autoComplete: "off" } as const;

interface CodeRow {
  first: string;
  last: string;
  meaning: string;
}

const rowsOf = (codes: readonly ReturnCode[]): CodeRow[] =>
  codes.map((rule) => ({ first: rule.first, last: rule.last && rule.last !== rule.first ? rule.last : "", meaning: rule.meaning ?? "" }));

const KNOWN = /^(name|zone|dqsKey|weight|codes(\[\d+\]\.(first|last|meaning))?)$/;

/**
 * Adds a blocklist by hand (`blocklist` null) or changes one. A blocklist
 * from a preset with a Data Query Service also takes the key.
 */
export function BlocklistDialog({
  open,
  blocklist,
  preset,
  onClose,
  onSaved,
}: {
  open: boolean;
  blocklist: Blocklist | null;
  /** The preset `blocklist` was made from, if any. */
  preset: BlocklistPreset | null;
  onClose: () => void;
  onSaved: (blocklist: Blocklist, created: boolean) => void;
}) {
  const { t, i18n } = useLingui();
  const authLost = useAuthLost();
  const titleId = useId();
  const [name, setName] = useState(blocklist?.name ?? "");
  const [zone, setZone] = useState(blocklist?.zone ?? "");
  const [kind, setKind] = useState<BlocklistKind>(blocklist?.kind === "domain" ? "domain" : "ip");
  const [dqsKey, setDqsKey] = useState(blocklist?.dqsKey ?? "");
  const [ipv6, setIpv6] = useState(blocklist?.ipv6 ?? false);
  const [action, setAction] = useState<BlocklistAction>((blocklist?.action as BlocklistAction | undefined) ?? "reject");
  const [weight, setWeight] = useState(numberText(blocklist?.weight ?? 5));
  const [codes, setCodes] = useState<CodeRow[]>(() => rowsOf(blocklist?.codes ?? []));
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, MessageDescriptor>>({});
  const [formError, setFormError] = useState<MessageDescriptor | null>(null);

  const close = () => {
    if (!busy) onClose();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found: Record<string, MessageDescriptor> = {};
    if (!name.trim()) found.name = msg`Give the blocklist a name.`;
    if (!zone.trim()) found.zone = msg`Enter the blocklist's DNS zone, such as bl.example.org.`;
    const weightValue = parseNumber(weight);
    if (weightValue === null) found.weight = msg`Enter a number from 0 to 100.`;
    codes.forEach((row, index) => {
      if (!row.first.trim()) found[`codes[${index}].first`] = msg`Enter an address such as 127.0.0.2, or remove this row.`;
    });
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0 || weightValue === null) return;
    const body = {
      name: name.trim(),
      zone: zone.trim(),
      action,
      weight: weightValue,
      ipv6: kind === "ip" && ipv6,
      codes: codes.map((row) => ({ first: row.first.trim(), ...(row.last.trim() ? { last: row.last.trim() } : {}), meaning: row.meaning.trim() })),
    };
    setBusy(true);
    try {
      const saved = blocklist
        ? await antispamApi.updateBlocklist(blocklist.id, { ...body, ...(preset?.dqsZone ? { dqsKey: dqsKey.trim() || null } : {}) })
        : await antispamApi.createBlocklist({ ...body, kind });
      onSaved(saved, !blocklist);
    } catch (failure) {
      if (authLost(failure)) return;
      const result = antispamErrors(failure, (field) => KNOWN.test(field));
      setErrors(result.fields);
      setFormError(result.form);
    } finally {
      setBusy(false);
    }
  };

  const helper = (error: MessageDescriptor | undefined, fallback?: string) => (error ? i18n._(error) : fallback);
  const setRow = (index: number, change: Partial<CodeRow>) => setCodes((rows) => rows.map((row, at) => (at === index ? { ...row, ...change } : row)));
  const dqsZone = preset?.dqsZone ?? "";

  return (
    <Dialog
      open={open}
      onClose={close}
      aria-labelledby={titleId}
      fullWidth
      maxWidth="sm"
      slotProps={{ paper: { component: "form", onSubmit: submit, noValidate: true } as object }}
    >
      <DialogTitle id={titleId}>{blocklist ? <Trans>Edit {blocklist.name}</Trans> : <Trans>Add a custom blocklist</Trans>}</DialogTitle>
      <DialogContent>
        {formError && (
          <Alert severity="error" role="alert" sx={{ mb: 2 }}>
            {i18n._(formError)}
          </Alert>
        )}
        <Box sx={{ display: "grid", gap: 2.5, pt: 1 }}>
          <TextField
            label={t`Name`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            error={Boolean(errors.name)}
            helperText={helper(errors.name, t`How the blocklist is called in this console.`)}
            disabled={busy}
            fullWidth
            autoFocus={!blocklist}
          />
          <TextField
            label={t`DNS zone`}
            placeholder={EXAMPLE_ZONE}
            value={zone}
            onChange={(event) => setZone(event.target.value)}
            error={Boolean(errors.zone)}
            helperText={helper(errors.zone, t`The domain the blocklist is queried under. Its operator's documentation names it.`)}
            disabled={busy}
            fullWidth
            slotProps={{ htmlInput: { ...ltr, inputMode: "url" } }}
          />
          {!blocklist && (
            <FormControl>
              <FormLabel id={`${titleId}-kind`}>
                <Trans>What it lists</Trans>
              </FormLabel>
              <RadioGroup aria-labelledby={`${titleId}-kind`} value={kind} onChange={(_event, value) => setKind(value as BlocklistKind)}>
                <FormControlLabel value="ip" control={<Radio />} disabled={busy} label={t`IP addresses: the address of the server that delivers the mail is looked up`} />
                <FormControlLabel value="domain" control={<Radio />} disabled={busy} label={t`Domains: the sender's domain and the name the server introduces itself with are looked up`} />
              </RadioGroup>
            </FormControl>
          )}
          {blocklist && dqsZone && (
            <TextField
              label={t`Data Query Service key`}
              value={dqsKey}
              onChange={(event) => setDqsKey(event.target.value)}
              error={Boolean(errors.dqsKey)}
              helperText={helper(
                errors.dqsKey,
                t`Optional. Spamhaus gives you this key when you register for its Data Query Service. With it, queries go to your own zone under ${dqsZone} and work through any DNS resolver, also a public one. Leave it empty to use the public zone.`,
              )}
              disabled={busy}
              fullWidth
              slotProps={{ htmlInput: ltr }}
            />
          )}
          {kind === "ip" && (
            <Box>
              <FormControlLabel
                control={<Switch checked={ipv6} onChange={(_event, checked) => setIpv6(checked)} disabled={busy} />}
                label={t`Also check IPv6 clients`}
              />
              <Typography variant="body2" color="text.secondary">
                <Trans>Turn this on only if the blocklist has IPv6 data; the test tells you.</Trans>
              </Typography>
            </Box>
          )}
          <FormControl>
            <FormLabel id={`${titleId}-action`}>
              <Trans>When a sender is listed</Trans>
            </FormLabel>
            <RadioGroup aria-labelledby={`${titleId}-action`} value={action} onChange={(_event, value) => setAction(value as BlocklistAction)}>
              <FormControlLabel value="reject" control={<Radio />} disabled={busy} label={t`Refuse the mail`} />
              <FormControlLabel value="junk" control={<Radio />} disabled={busy} label={t`Deliver to Junk`} />
              <FormControlLabel value="score" control={<Radio />} disabled={busy} label={t`Add to the score`} />
            </RadioGroup>
          </FormControl>
          {action === "score" && (
            <TextField
              label={t`Weight`}
              value={weight}
              onChange={(event) => setWeight(event.target.value)}
              error={Boolean(errors.weight)}
              helperText={helper(errors.weight, t`What a listing adds to the message's score, from 0 to 100.`)}
              disabled={busy}
              sx={{ maxWidth: 240 }}
              slotProps={{ htmlInput: { ...ltr, inputMode: "decimal" } }}
            />
          )}
          <Box role="group" aria-labelledby={`${titleId}-codes`}>
            <Typography id={`${titleId}-codes`} component="h3" sx={{ fontWeight: 600, fontSize: 15 }}>
              <Trans>Return codes</Trans>
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
              <Trans>
                A blocklist answers with an address in 127.0.0.0/8 that says why a sender is listed. With no rows, every
                answer counts as a listing. With rows, only answers inside one of them count, so you can leave out the
                parts of a list you don't want to act on.
              </Trans>
            </Typography>
            {errors.codes && (
              <Alert severity="error" role="alert" sx={{ mb: 1.5 }}>
                {i18n._(errors.codes)}
              </Alert>
            )}
            {codes.map((row, index) => {
              const number = index + 1;
              return (
                <Box
                  key={index}
                  sx={{ display: "grid", gap: 1, mb: 1.5, alignItems: "start", gridTemplateColumns: { xs: "minmax(0, 1fr) auto", sm: "minmax(0, 3fr) minmax(0, 3fr) minmax(0, 4fr) auto" } }}
                >
                  <TextField
                    size="small"
                    label={t`From`}
                    placeholder={EXAMPLE_CODE}
                    value={row.first}
                    onChange={(event) => setRow(index, { first: event.target.value })}
                    error={Boolean(errors[`codes[${index}].first`])}
                    helperText={helper(errors[`codes[${index}].first`])}
                    disabled={busy}
                    sx={{ gridColumn: { xs: "1 / -1", sm: "auto" } }}
                    slotProps={{ htmlInput: { ...ltr, inputMode: "decimal", "aria-label": t`Rule ${number}: first address` } }}
                  />
                  <TextField
                    size="small"
                    label={t`To (optional)`}
                    value={row.last}
                    onChange={(event) => setRow(index, { last: event.target.value })}
                    error={Boolean(errors[`codes[${index}].last`])}
                    helperText={helper(errors[`codes[${index}].last`])}
                    disabled={busy}
                    sx={{ gridColumn: { xs: "1 / -1", sm: "auto" } }}
                    slotProps={{ htmlInput: { ...ltr, inputMode: "decimal", "aria-label": t`Rule ${number}: last address` } }}
                  />
                  <TextField
                    size="small"
                    label={t`Meaning`}
                    value={row.meaning}
                    onChange={(event) => setRow(index, { meaning: event.target.value })}
                    error={Boolean(errors[`codes[${index}].meaning`])}
                    helperText={helper(errors[`codes[${index}].meaning`])}
                    disabled={busy}
                    slotProps={{ htmlInput: { "aria-label": t`Rule ${number}: meaning` } }}
                  />
                  <Tooltip title={t`Remove rule ${number}`}>
                    <IconButton aria-label={t`Remove rule ${number}`} disabled={busy} onClick={() => setCodes((rows) => rows.filter((_row, at) => at !== index))}>
                      <DeleteOutlineIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </Box>
              );
            })}
            <Button size="small" startIcon={<AddIcon />} disabled={busy || codes.length >= 32} onClick={() => setCodes((rows) => [...rows, { first: "", last: "", meaning: "" }])}>
              <Trans>Add a return code</Trans>
            </Button>
          </Box>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={busy}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="contained" disabled={busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}>
          {blocklist ? <Trans>Save changes</Trans> : <Trans>Add blocklist</Trans>}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
