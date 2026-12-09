import { Trans } from "@lingui/react/macro";
import CloudOffOutlinedIcon from "@mui/icons-material/CloudOffOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useState } from "react";
import { AuthLayout } from "./LoginPage.tsx";

/**
 * Another account is signed in than the one that was on screen, and the
 * server didn't answer what it may do. Nothing of the previous account stays.
 */
export function Unreachable({ onRetry, onSignOut }: { onRetry: () => Promise<void>; onSignOut: () => Promise<void> }) {
  const c = useTheme().m3;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const retry = async () => {
    setBusy(true);
    setFailed(false);
    await onRetry();
    // Still here: the server didn't answer this time either.
    setBusy(false);
    setFailed(true);
  };

  return (
    <AuthLayout>
      <Box
        aria-hidden
        sx={{
          width: 56,
          height: 56,
          borderRadius: 4,
          display: "grid",
          placeItems: "center",
          backgroundColor: c.surfaceContainerHigh,
          color: c.onSurfaceVariant,
          mb: 2,
        }}
      >
        <CloudOffOutlinedIcon />
      </Box>
      <Typography variant="h1" sx={{ fontSize: 26, mb: 1 }}>
        <Trans>The account changed, and the server didn't answer</Trans>
      </Typography>
      <Typography color="text.secondary" sx={{ mb: 3 }}>
        <Trans>
          Another tab signed in with a different account. The console can't tell yet what that account may do, so it
          closed what was open.
        </Trans>
      </Typography>
      {failed && (
        <Alert severity="error" role="alert" sx={{ mb: 2 }}>
          <Trans>Can't reach the server. Check your connection and try again.</Trans>
        </Alert>
      )}
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
        <Button variant="contained" loading={busy} onClick={() => void retry()}>
          <Trans>Try again</Trans>
        </Button>
        <Button disabled={busy} onClick={() => void onSignOut()}>
          <Trans>Sign in with another account</Trans>
        </Button>
      </Box>
    </AuthLayout>
  );
}
