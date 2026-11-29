import { useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import { lazy, Suspense, useId } from "react";
import type { EncryptionSection } from "./EncryptionPage.tsx";

const EncryptionPage = lazy(() => import("./EncryptionPage.tsx"));

/**
 * The Encryption page in a full-screen dialog, until the settings shell
 * (docs/sieve.md) registers it as a page (docs/crypto.md 7.1).
 */
export function EncryptionDialog({ open, section, onClose }: { open: boolean; section?: EncryptionSection; onClose: () => void }) {
  const { t } = useLingui();
  const titleId = useId();
  return (
    <Dialog open={open} onClose={onClose} fullScreen aria-labelledby={titleId}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: { xs: 2, md: 3 }, py: 1.5, borderBottom: 1, borderColor: "divider" }}>
        <Typography id={titleId} variant="h2" component="h2" sx={{ fontSize: 22, flex: 1 }}>
          {t`Encryption`}
        </Typography>
        <IconButton onClick={onClose} aria-label={t`Close encryption settings`} edge="end">
          <CloseIcon />
        </IconButton>
      </Box>
      <Box sx={{ flex: 1, overflowY: "auto", px: { xs: 0, md: 3 }, py: { xs: 0, md: 3 } }}>
        <Suspense fallback={<CircularProgress aria-label={t`Loading encryption settings`} sx={{ m: 4 }} />}>
          {open && <EncryptionPage initialSection={section} />}
        </Suspense>
      </Box>
    </Dialog>
  );
}
