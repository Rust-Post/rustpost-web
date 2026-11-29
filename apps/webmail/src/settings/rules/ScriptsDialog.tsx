import { useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import DownloadOutlinedIcon from "@mui/icons-material/DownloadOutlined";
import DriveFileRenameOutlineIcon from "@mui/icons-material/DriveFileRenameOutline";
import UploadFileOutlinedIcon from "@mui/icons-material/UploadFileOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import IconButton from "@mui/material/IconButton";
import Radio from "@mui/material/Radio";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { SieveScript } from "@rustpost/jmap-client";
import { useId, useRef, useState, type FormEvent } from "react";
import { dateTimeFormat } from "../../calendar/format.ts";
import { ConfirmDialog } from "../../mail/Dialogs.tsx";
import { useIntlLocale } from "./hooks.ts";
import { formatSize, saveFailureText } from "./labels.ts";
import { SaveError, useScripts, type ScriptsStore } from "./store.ts";

const SIEVE_EXTENSION = ".sieve";

/**
 * Every script of the account (sieve.md 7.5): which one is active (or
 * none), download, rename, delete (not the active one) and upload.
 */
export function ScriptsDialog({ store, readOnly, onClose }: { store: ScriptsStore; readOnly: boolean; onClose: () => void }) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const locale = useIntlLocale();
  const titleId = useId();
  const groupId = useId();
  const scripts = useScripts(store, (state) => state.scripts);
  const limits = useScripts(store, (state) => state.limits);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<SieveScript | null>(null);
  const [deleting, setDeleting] = useState<SieveScript | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const active = scripts.find((script) => script.isActive);
  const sorted = [...scripts].sort((a, b) => a.name.localeCompare(b.name, locale));

  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (failure) {
      setError(failure instanceof SaveError ? saveFailureText(i18n, failure.failure, locale, limits.maxSizeScript) : t`The change could not be saved. Try again.`);
    } finally {
      setBusy(false);
    }
  };

  const download = async (script: SieveScript) => {
    try {
      const text = await store.content(script);
      const url = URL.createObjectURL(new Blob([text], { type: "application/sieve" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = script.name + SIEVE_EXTENSION;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError(t`The script could not be downloaded.`);
    }
  };

  const upload = async (picked: File | undefined) => {
    if (!picked) return;
    const bytes = await picked.arrayBuffer();
    if (bytes.byteLength > limits.maxSizeScript) {
      const size = formatSize(limits.maxSizeScript, locale);
      setError(t`The file is larger than the ${size} a script may have.`);
      return;
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      setError(t`The file is not UTF-8 text.`);
      return;
    }
    const name = picked.name.replace(/\.(sieve|siv|txt)$/i, "").slice(0, 200) || "script";
    await run(() => store.create(name, text));
  };

  const when = (iso: string | undefined) => (iso ? dateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso)) : "");

  return (
    <>
      <Dialog open onClose={onClose} aria-labelledby={titleId} fullScreen={narrow} fullWidth maxWidth="md">
        <DialogTitle id={titleId} sx={{ display: "flex", alignItems: "center" }}>
          <Box component="span" sx={{ flex: 1 }}>
            {t`Scripts`}
          </Box>
          <IconButton aria-label={t`Close`} onClick={onClose} edge="end">
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {t`Only the active script runs when mail arrives. Out of office works whichever script is active.`}
          </Typography>
          {error && (
            <Alert severity="error" role="alert" sx={{ mb: 2 }}>
              {error}
            </Alert>
          )}
          <Box role="radiogroup" aria-labelledby={groupId} component="div">
            <Typography id={groupId} variant="subtitle2" sx={{ mb: 1 }}>
              {t`Active script`}
            </Typography>
            <Box component="label" sx={{ display: "flex", alignItems: "center", gap: 1, minHeight: 48, px: 1 }}>
              <Radio checked={!active} disabled={readOnly || busy} onChange={() => void run(() => store.activate(null))} />
              <Typography>{t`None (filters off)`}</Typography>
            </Box>
            {sorted.map((script) => {
              const size = formatSize(script.size ?? 0, locale);
              const changed = when(script.updatedAt);
              return (
                <Box key={script.id} sx={{ display: "flex", alignItems: "center", gap: 1, minHeight: 56, px: 1, borderTop: `1px solid ${theme.m3.outlineVariant}`, flexWrap: narrow ? "wrap" : "nowrap" }}>
                  <Radio
                    checked={script.isActive}
                    disabled={readOnly || busy}
                    onChange={() => void run(() => store.activate(script.id))}
                    slotProps={{ input: { "aria-label": t`Make ${script.name} active` } }}
                  />
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography sx={{ fontWeight: 600 }} noWrap dir="ltr" component="div">
                      {script.name}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {script.isActive ? t`Active · ${size} · changed ${changed}` : t`${size} · changed ${changed}`}
                    </Typography>
                  </Box>
                  <Tooltip title={t`Download`}>
                    <IconButton aria-label={t`Download ${script.name}`} onClick={() => void download(script)}>
                      <DownloadOutlinedIcon />
                    </IconButton>
                  </Tooltip>
                  <Tooltip title={t`Rename`}>
                    <span>
                      <IconButton aria-label={t`Rename ${script.name}`} onClick={() => setRenaming(script)} disabled={readOnly || busy}>
                        <DriveFileRenameOutlineIcon />
                      </IconButton>
                    </span>
                  </Tooltip>
                  <Tooltip title={script.isActive ? t`The active script cannot be deleted` : t`Delete`}>
                    <span>
                      <IconButton aria-label={t`Delete ${script.name}`} onClick={() => setDeleting(script)} disabled={readOnly || busy || script.isActive}>
                        <DeleteOutlineIcon />
                      </IconButton>
                    </span>
                  </Tooltip>
                </Box>
              );
            })}
          </Box>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2, justifyContent: "space-between" }}>
          <Button startIcon={<UploadFileOutlinedIcon />} onClick={() => file.current?.click()} disabled={readOnly || busy}>
            {t`Upload a script`}
          </Button>
          <input ref={file} type="file" accept=".sieve,.siv,.txt,application/sieve,text/plain" hidden onChange={(event) => {
            void upload(event.target.files?.[0]);
            event.target.value = "";
          }} aria-label={t`Script file`} />
          <Button onClick={onClose}>{t`Close`}</Button>
        </DialogActions>
      </Dialog>
      {renaming && <RenameDialog script={renaming} onClose={() => setRenaming(null)} onRename={(name) => run(() => store.rename(renaming.id, name)).then(() => setRenaming(null))} />}
      <ConfirmDialog
        open={deleting !== null}
        title={deleting ? t`Delete the script “${deleting.name}”?` : ""}
        confirmLabel={t`Delete`}
        danger
        busy={busy}
        onConfirm={() => {
          const target = deleting;
          setDeleting(null);
          if (target) void run(() => store.destroy(target.id));
        }}
        onClose={() => setDeleting(null)}
      >
        {t`It is removed from the server. Download it first to keep a copy.`}
      </ConfirmDialog>
    </>
  );
}

function RenameDialog({ script, onClose, onRename }: { script: SieveScript; onClose: () => void; onRename: (name: string) => Promise<void> }) {
  const { t } = useLingui();
  const titleId = useId();
  const [name, setName] = useState(script.name);
  const invalid = !name.trim() || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(name) || new TextEncoder().encode(name).length > 512;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!invalid) void onRename(name.trim());
  };
  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} maxWidth="xs" fullWidth slotProps={{ paper: { component: "form", onSubmit: submit } as object }}>
      <DialogTitle id={titleId}>{t`Rename script`}</DialogTitle>
      <DialogContent>
        <TextField autoFocus fullWidth margin="dense" label={t`Name`} value={name} onChange={(event) => setName(event.target.value)} error={invalid} slotProps={{ htmlInput: { dir: "ltr", spellCheck: false } }} />
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>{t`Cancel`}</Button>
        <Button type="submit" variant="contained" disabled={invalid}>
          {t`Rename`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
