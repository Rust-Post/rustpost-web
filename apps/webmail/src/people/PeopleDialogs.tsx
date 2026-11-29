import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import CheckIcon from "@mui/icons-material/Check";
import ContentCopyOutlinedIcon from "@mui/icons-material/ContentCopyOutlined";
import UploadFileOutlinedIcon from "@mui/icons-material/UploadFileOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import LinearProgress from "@mui/material/LinearProgress";
import MenuItem from "@mui/material/MenuItem";
import Radio from "@mui/material/Radio";
import RadioGroup from "@mui/material/RadioGroup";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { ImportReport, OnDuplicate } from "@rustpost/jmap-client";
import { useId, useRef, useState, type DragEvent, type FormEvent } from "react";
import type { BookRef } from "./store.ts";

/** Names a new address book or group, or renames one; `onSubmit` answers an error, or null when done. */
export function NameDialog({ title, label, initial, submitLabel, onSubmit, onClose }: { title: string; label?: string; initial: string; submitLabel: string; onSubmit: (name: string) => Promise<string | null>; onClose: () => void }) {
  const { t } = useLingui();
  const titleId = useId();
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t`Enter a name.`);
      return;
    }
    setBusy(true);
    const problem = await onSubmit(trimmed);
    setBusy(false);
    setError(problem);
  };
  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} maxWidth="xs" fullWidth>
      <Box component="form" onSubmit={(event) => void submit(event)}>
        <DialogTitle id={titleId}>{title}</DialogTitle>
        <DialogContent>
          <TextField autoFocus label={label ?? t`Name`} value={name} onChange={(event) => setName(event.target.value)} error={Boolean(error)} helperText={error ?? " "} fullWidth sx={{ mt: 1 }} slotProps={{ htmlInput: { maxLength: 255, dir: "auto" } }} />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={onClose}>{t`Cancel`}</Button>
          <Button type="submit" variant="contained" disabled={busy}>
            {submitLabel}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

const MAX_IMPORT = 5 * 1024 * 1024;

/**
 * Import (section 7.2): a drop zone or file picker, the target book and the
 * duplicate rule; then progress, then the summary with details on demand.
 */
export function ImportDialog({
  books,
  initialBook,
  maxBytes = MAX_IMPORT,
  onImport,
  onClose,
}: {
  books: BookRef[];
  initialBook: string;
  maxBytes?: number;
  onImport: (book: BookRef, file: File, onDuplicate: OnDuplicate, onProgress: (fraction: number) => void) => Promise<ImportReport>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const c = useTheme().m3;
  const titleId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [bookKey, setBookKey] = useState(books.some((book) => book.key === initialBook) ? initialBook : (books[0]?.key ?? ""));
  const [duplicates, setDuplicates] = useState<OnDuplicate>("skip");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [details, setDetails] = useState(false);
  const [over, setOver] = useState(false);
  const megabytes = Math.round(maxBytes / (1024 * 1024));

  const pick = (chosen: File | undefined) => {
    setError(null);
    if (!chosen) return;
    if (!/\.(vcf|vcard)$/i.test(chosen.name) && !/vcard/i.test(chosen.type)) {
      setError(t`Choose a .vcf file.`);
      return;
    }
    if (chosen.size > maxBytes) {
      setError(t`The file is larger than ${megabytes} MB.`);
      return;
    }
    setFile(chosen);
  };

  const start = async () => {
    const book = books.find((candidate) => candidate.key === bookKey);
    if (!file || !book) return;
    setProgress(0);
    setError(null);
    try {
      setReport(await onImport(book, file, duplicates, (fraction) => setProgress(fraction)));
    } catch {
      setError(t`The file could not be imported. Try again.`);
    } finally {
      setProgress(null);
    }
  };

  const created = report ? Object.keys(report.created).length : 0;
  const skipped = report?.skipped.length ?? 0;
  const failed = report ? Object.keys(report.notCreated).length : 0;
  const summary = report
    ? [
        plural(created, { one: "# imported", other: "# imported" }),
        ...(skipped > 0 ? [plural(skipped, { one: "# skipped (already there)", other: "# skipped (already there)" })] : []),
        ...(failed > 0 ? [plural(failed, { one: "# could not be read", other: "# could not be read" })] : []),
      ].join(", ")
    : "";

  return (
    <Dialog open onClose={progress === null ? onClose : undefined} aria-labelledby={titleId} maxWidth="sm" fullWidth>
      <DialogTitle id={titleId}>{t`Import contacts`}</DialogTitle>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {error && <Alert severity="error">{error}</Alert>}
        {report ? (
          <>
            <Alert severity={failed > 0 ? "warning" : "success"} role="status">
              {summary}
            </Alert>
            {(skipped > 0 || failed > 0) && (
              <Button size="small" onClick={() => setDetails((value) => !value)} aria-expanded={details} sx={{ alignSelf: "flex-start" }}>
                {details ? t`Hide details` : t`Show details`}
              </Button>
            )}
            {details && (
              <Box component="ul" sx={{ m: 0, pl: 3, fontSize: 14 }}>
                {report.skipped.map((entry) => {
                  const number = entry.index + 1;
                  return <li key={`s${entry.index}`}>{t`Card ${number}: already in your contacts`}</li>;
                })}
                {Object.entries(report.notCreated).map(([index, problem]) => {
                  const number = Number(index) + 1;
                  const reason = problem.description ?? problem.type;
                  return <li key={`f${index}`}>{t`Card ${number}: ${reason}`}</li>;
                })}
              </Box>
            )}
          </>
        ) : (
          <>
            <Box
              onDragOver={(event: DragEvent) => {
                event.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(event: DragEvent) => {
                event.preventDefault();
                setOver(false);
                pick(event.dataTransfer.files[0]);
              }}
              sx={{ border: `2px dashed ${over ? c.primary : c.outlineVariant}`, borderRadius: 3, p: 3, textAlign: "center", backgroundColor: over ? c.surfaceContainerHigh : "transparent" }}
            >
              <UploadFileOutlinedIcon aria-hidden sx={{ fontSize: 40, color: c.onSurfaceVariant }} />
              <Typography sx={{ mt: 1 }}>{file ? file.name : t`Drop a .vcf file here`}</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                {t`Up to ${megabytes} MB, exported from any address book.`}
              </Typography>
              <Button variant="outlined" onClick={() => input.current?.click()}>
                {file ? t`Choose another file` : t`Choose a file`}
              </Button>
              <input
                ref={input}
                type="file"
                accept=".vcf,.vcard,text/vcard,text/x-vcard"
                hidden
                aria-label={t`Choose a .vcf file`}
                onChange={(event) => {
                  pick(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
            </Box>
            <TextField select size="small" label={t`Import into`} value={bookKey} onChange={(event) => setBookKey(event.target.value)}>
              {books.map((book) => (
                <MenuItem key={book.key} value={book.key}>
                  {book.book.name}
                </MenuItem>
              ))}
            </TextField>
            <Box component="fieldset" sx={{ border: 0, m: 0, p: 0 }}>
              <Typography component="legend" variant="subtitle2" color="text.secondary">
                {t`Contacts that are already there`}
              </Typography>
              <RadioGroup value={duplicates} onChange={(event) => setDuplicates(event.target.value as OnDuplicate)}>
                <FormControlLabel value="skip" control={<Radio />} label={t`Skip`} />
                <FormControlLabel value="replace" control={<Radio />} label={t`Replace`} />
                <FormControlLabel value="copy" control={<Radio />} label={t`Keep both`} />
              </RadioGroup>
            </Box>
            {progress !== null && <LinearProgress variant={progress > 0 && progress < 1 ? "determinate" : "indeterminate"} value={progress * 100} aria-label={t`Importing`} />}
          </>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        {report ? (
          <Button variant="contained" onClick={onClose}>
            {t`Done`}
          </Button>
        ) : (
          <>
            <Button onClick={onClose} disabled={progress !== null}>
              {t`Cancel`}
            </Button>
            <Button variant="contained" onClick={() => void start()} disabled={!file || progress !== null}>
              {t`Import`}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}

/** The CardDAV address, user name and principal for devices (section 7.3), with copy buttons. */
export function ConnectDeviceDialog({ davUrl, username, principalUrl, homeUrl, onClose }: { davUrl: string; username: string; principalUrl: string; homeUrl: string; onClose: () => void }) {
  const { t } = useLingui();
  const titleId = useId();
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
    } catch {
      setCopied(null);
    }
  };
  const field = ({ key, label, value }: { key: string; label: string; value: string }) => (
    <TextField
      key={key}
      label={label}
      value={value}
      fullWidth
      size="small"
      slotProps={{
        htmlInput: { readOnly: true, dir: "ltr" },
        input: {
          endAdornment: (
            <InputAdornment position="end">
              <Tooltip title={copied === key ? t`Copied` : t`Copy`}>
                <IconButton aria-label={t`Copy ${label}`} onClick={() => void copy(key, value)} edge="end">
                  {copied === key ? <CheckIcon /> : <ContentCopyOutlinedIcon />}
                </IconButton>
              </Tooltip>
            </InputAdornment>
          ),
        },
      }}
    />
  );
  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} maxWidth="sm" fullWidth>
      <DialogTitle id={titleId}>{t`Connect a device`}</DialogTitle>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <DialogContentText>{t`Add a CardDAV account in your phone's or computer's contacts app with these details and your password.`}</DialogContentText>
        {field({ key: "url", label: t`Server address`, value: davUrl })}
        {field({ key: "user", label: t`User name`, value: username })}
        {field({ key: "principal", label: t`Principal address`, value: principalUrl })}
        <Box component="ul" sx={{ m: 0, pl: 3, display: "flex", flexDirection: "column", gap: 0.75, fontSize: 14 }}>
          <li>{t`Apple Contacts shows your default address book; the directory is searched as you type.`}</li>
          <li>{t`On Android with DAVx5, choose “Groups are separate vCards”.`}</li>
          <li>{t`In Outlook, use CalDav Synchronizer with the address of one address book; the address book home lists them all.`}</li>
        </Box>
        {field({ key: "home", label: t`Address book home`, value: homeUrl })}
        <Typography role="status" variant="body2" color="text.secondary">
          {copied ? t`Copied to the clipboard.` : ""}
        </Typography>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} variant="contained">
          {t`Done`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
