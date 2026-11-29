import { useLingui } from "@lingui/react/macro";
import KeyIcon from "@mui/icons-material/Key";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Drawer from "@mui/material/Drawer";
import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { CryptoKey } from "@rustpost/jmap-client";
import { useId, useState } from "react";
import { cryptoErrorMessage } from "../errors.ts";
import { useCryptoState, type CryptoStore } from "../store.ts";
import { Fingerprint } from "./Fingerprint.tsx";
import { PassphraseField } from "./PassphraseField.tsx";

export function useUnlockChoices() {
  const { t } = useLingui();
  return [
    { value: 5, label: t`5 minutes` },
    { value: 15, label: t`15 minutes` },
    { value: 60, label: t`1 hour` },
    { value: 0, label: t`Until I sign out` },
  ] as const;
}

export function keyTitle(key: CryptoKey): string {
  return key.label || key.userIds[0] || key.addresses[0] || key.fingerprint;
}

/**
 * One passphrase field for the keys that are needed; the passphrase is tried
 * on every locked own key, so keys that share it open together (section 7.4).
 */
export function UnlockForm({ store, fingerprints, onUnlocked, autoFocus, compact }: { store: CryptoStore; fingerprints?: string[]; onUnlocked?: (unlocked: string[]) => void; autoFocus?: boolean; compact?: boolean }) {
  const { t, i18n } = useLingui();
  const keys = useCryptoState(store, (state) => state.keys);
  const settings = useCryptoState(store, (state) => state.settings);
  const choices = useUnlockChoices();
  const [passphrase, setPassphrase] = useState("");
  const [minutes, setMinutes] = useState<number>(settings.unlockMinutes);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keepId = useId();
  const shown = keys.filter((key) => (fingerprints ? fingerprints.includes(key.fingerprint.toUpperCase()) : key.status !== "revoked"));

  const unlock = async () => {
    if (!passphrase || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await store.unlock(passphrase, undefined, minutes);
      const needed = fingerprints ?? shown.map((key) => key.fingerprint.toUpperCase());
      const opened = result.unlocked.filter((fingerprint) => needed.includes(fingerprint));
      if (opened.length === 0) {
        setError(t`Wrong passphrase.`);
        return;
      }
      setPassphrase("");
      onUnlocked?.(result.unlocked);
    } catch (failure) {
      setError(i18n._(cryptoErrorMessage(failure)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
      {shown.length > 0 && (
        <Box component="ul" aria-label={t`Keys to unlock`} sx={{ listStyle: "none", m: 0, p: 0, display: "flex", flexDirection: "column", gap: 0.75 }}>
          {shown.map((key) => (
            <Box component="li" key={key.id} sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
              <KeyIcon fontSize="small" aria-hidden sx={{ color: "text.secondary" }} />
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="body2" noWrap dir="auto" sx={{ fontWeight: 600 }}>
                  {keyTitle(key)}
                </Typography>
                <Typography variant="caption" color="text.secondary" component="div">
                  {key.type === "smime" ? t`S/MIME certificate` : t`OpenPGP key`} · <Fingerprint value={key.fingerprint} tail size={12} />
                </Typography>
              </Box>
            </Box>
          ))}
        </Box>
      )}
      <Box sx={{ display: "flex", gap: 1, flexWrap: compact ? "wrap" : "nowrap", alignItems: "flex-start" }}>
        <PassphraseField
          label={t`Passphrase`}
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
          onEnter={() => void unlock()}
          autoFocus={autoFocus}
          error={Boolean(error)}
          size="small"
          sx={{ flex: 2, minWidth: 200 }}
        />
        <TextField
          select
          size="small"
          label={t`Keep unlocked for`}
          id={keepId}
          value={minutes}
          onChange={(event) => setMinutes(Number(event.target.value))}
          sx={{ flex: 1, minWidth: 150 }}
        >
          {choices.map((choice) => (
            <MenuItem key={choice.value} value={choice.value}>
              {choice.label}
            </MenuItem>
          ))}
        </TextField>
        <Button variant="contained" onClick={() => void unlock()} disabled={!passphrase || busy} sx={{ height: 40, flexShrink: 0 }}>
          {busy ? t`Unlocking…` : t`Unlock`}
        </Button>
      </Box>
      {error && (
        <Alert severity="error" role="alert">
          {error}
        </Alert>
      )}
    </Box>
  );
}

/** The unlock prompt as a dialog; a bottom sheet on phones (section 7.9). */
export function UnlockDialog({ open, store, fingerprints, reason, onClose, onUnlocked }: { open: boolean; store: CryptoStore; fingerprints?: string[]; reason?: string; onClose: () => void; onUnlocked: (unlocked: string[]) => void }) {
  const { t } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const titleId = useId();
  const body = (
    <>
      {reason && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          {reason}
        </Typography>
      )}
      <UnlockForm store={store} fingerprints={fingerprints} onUnlocked={onUnlocked} autoFocus compact={narrow} />
    </>
  );
  if (narrow) {
    return (
      <Drawer anchor="bottom" open={open} onClose={onClose} slotProps={{ paper: { role: "dialog", "aria-labelledby": titleId, sx: { borderStartStartRadius: 16, borderStartEndRadius: 16, p: 2, pb: 3 } } as object }}>
        <Typography id={titleId} variant="h6" component="h2" sx={{ mb: 1 }}>
          {t`Unlock your keys`}
        </Typography>
        {body}
        <Button onClick={onClose} sx={{ mt: 1, alignSelf: "flex-end" }}>
          {t`Cancel`}
        </Button>
      </Drawer>
    );
  }
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId} maxWidth="sm" fullWidth>
      <DialogTitle id={titleId}>{t`Unlock your keys`}</DialogTitle>
      <DialogContent>{body}</DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>{t`Cancel`}</Button>
      </DialogActions>
    </Dialog>
  );
}
