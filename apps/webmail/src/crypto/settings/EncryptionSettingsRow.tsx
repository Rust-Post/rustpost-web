import { useLingui } from "@lingui/react/macro";
import LockIcon from "@mui/icons-material/Lock";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import { requestEncryptionPage } from "../hooks.ts";

/** The settings sheet's "Encryption…" row (docs/crypto.md 7.1), until the settings shell has a page registry. */
export function EncryptionSettingsRow() {
  const { t } = useLingui();
  return (
    <Box component="section" aria-label={t`Encryption`} sx={{ mb: 3.5 }}>
      <Typography variant="subtitle2" component="h3" sx={{ mb: 0.5, color: "text.secondary" }}>
        {t`Encryption`}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.25 }}>
        {t`Keys and certificates to sign and encrypt mail with OpenPGP or S/MIME.`}
      </Typography>
      <Button variant="outlined" startIcon={<LockIcon />} onClick={() => requestEncryptionPage()}>
        {t`Encryption…`}
      </Button>
    </Box>
  );
}
