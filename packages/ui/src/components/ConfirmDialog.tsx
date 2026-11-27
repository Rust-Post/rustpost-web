import { Trans, useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useId, useState, type FormEvent, type ReactNode } from "react";

/**
 * Asks before an action. Destructive actions can require typing a value (the
 * address or domain name) so they are never confirmed by reflex.
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  cancelLabel,
  destructive = false,
  busy = false,
  error,
  requireText,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: ReactNode;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  /** Shown above the actions, for a failure the user should read. */
  error?: ReactNode;
  /** The exact text the user has to type to enable the confirm button. */
  requireText?: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const titleId = useId();
  const [typed, setTyped] = useState("");
  const ready = !requireText || typed.trim() === requireText;

  const close = () => {
    if (busy) return;
    setTyped("");
    onClose();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready && !busy) onConfirm();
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
      <DialogTitle id={titleId}>{title}</DialogTitle>
      <DialogContent>
        {children && (
          <Box sx={{ color: "text.secondary", "& p": { m: 0, mb: 1.5 } }}>
            {typeof children === "string" ? <Typography>{children}</Typography> : children}
          </Box>
        )}
        {requireText && (
          <TextField
            label={t`Type ${requireText} to confirm`}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            fullWidth
            autoFocus
            margin="dense"
            autoComplete="off"
            disabled={busy}
            slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" } }}
          />
        )}
        {error && <Box sx={{ mt: 2 }}>{error}</Box>}
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={busy}>
          {cancelLabel ?? <Trans>Cancel</Trans>}
        </Button>
        <Button
          type="submit"
          variant="contained"
          color={destructive ? "error" : "primary"}
          disabled={!ready || busy}
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}
        >
          {confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
