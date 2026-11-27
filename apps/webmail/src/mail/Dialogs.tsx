import { useLingui } from "@lingui/react/macro";
import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import TextField from "@mui/material/TextField";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { folderNameProblem } from "./folders.tsx";

/** A yes/no question. The confirm button is the only one styled as dangerous. */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  cancelLabel,
  danger,
  busy,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const titleId = useId();
  const textId = useId();
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId} aria-describedby={children ? textId : undefined} maxWidth="xs" fullWidth>
      <DialogTitle id={titleId}>{title}</DialogTitle>
      {children && (
        <DialogContent>
          <DialogContentText id={textId} component="div">
            {children}
          </DialogContentText>
        </DialogContent>
      )}
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>{cancelLabel ?? t`Cancel`}</Button>
        <Button variant="contained" color={danger ? "error" : "primary"} disabled={busy} onClick={onConfirm} autoFocus>
          {confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Name a new folder or rename one. `onSubmit` answers an error text, or null when done. */
export function FolderNameDialog({
  open,
  title,
  initialName,
  confirmLabel,
  onSubmit,
  onClose,
}: {
  open: boolean;
  title: string;
  initialName: string;
  confirmLabel: string;
  onSubmit: (name: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const titleId = useId();
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shownFor, setShownFor] = useState(initialName);
  if (shownFor !== initialName) {
    setShownFor(initialName);
    setName(initialName);
    setError(null);
  }

  const problem = folderNameProblem(name);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (problem === "empty") {
      setError(t`Enter a folder name.`);
      return;
    }
    if (problem === "slash") {
      setError(t`Folder names can't contain “/”.`);
      return;
    }
    setBusy(true);
    try {
      const failure = await onSubmit(name.trim());
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId} maxWidth="xs" fullWidth>
      <form onSubmit={(event) => void submit(event)} noValidate>
        <DialogTitle id={titleId}>{title}</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            margin="dense"
            label={t`Folder name`}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            error={Boolean(error) || problem === "slash"}
            helperText={error ?? (problem === "slash" ? t`Folder names can't contain “/”.` : " ")}
            slotProps={{ htmlInput: { maxLength: 200, onFocus: (event: { target: HTMLInputElement }) => event.target.select() } }}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={onClose}>{t`Cancel`}</Button>
          <Button type="submit" variant="contained" disabled={busy}>
            {confirmLabel}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** An error inside a dialog (polite, so it is announced without stealing focus). */
export function DialogError({ children }: { children: ReactNode }) {
  return (
    <Alert severity="error" role="alert" sx={{ mt: 2 }}>
      {children}
    </Alert>
  );
}
