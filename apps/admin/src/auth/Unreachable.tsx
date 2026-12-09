import { Trans } from "@lingui/react/macro";
import CloudOffOutlinedIcon from "@mui/icons-material/CloudOffOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { Me } from "@rustpost/jmap-client";
import { useState } from "react";
import { AuthLayout } from "./LoginPage.tsx";

/**
 * `me` is signed in, and the server didn't say what it may do here: the admin
 * API gave no answer, or something in front of it refused. Nothing of another
 * account stays on screen, and nothing here says that `me` has no admin role.
 */
export function Unreachable({ me, onRetry, onSignOut }: { me: Me; onRetry: () => Promise<void>; onSignOut: () => Promise<void> }) {
  const c = useTheme().m3;
  const username = me.username;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  /** The user chose to sign in with another account: the page is on its way out. */
  const [leaving, setLeaving] = useState(false);

  const leave = () => {
    setLeaving(true);
    void onSignOut();
  };

  const retry = async () => {
    setBusy(true);
    setFailed(false);
    await onRetry();
    // Still here: the server didn't say this time either.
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
        <Trans>The console can't tell what this account may do</Trans>
      </Typography>
      <Typography color="text.secondary" sx={{ mb: 3 }}>
        <Trans>
          You're signed in as <b dir="ltr">{username}</b>, but the server didn't say what this account may do here.
          Either it didn't answer, or a proxy or firewall in between refused the request.
        </Trans>
      </Typography>
      {failed && (
        <Alert severity="error" role="alert" sx={{ mb: 2 }}>
          <Trans>
            Still no answer about this account. Try again later. If this keeps happening, check your connection, or ask
            whoever runs the proxy or firewall in front of the server.
          </Trans>
        </Alert>
      )}
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
        <Button variant="contained" loading={busy} disabled={leaving} onClick={() => void retry()}>
          <Trans>Try again</Trans>
        </Button>
        <Button disabled={busy || leaving} onClick={leave}>
          <Trans>Sign in with another account</Trans>
        </Button>
      </Box>
    </AuthLayout>
  );
}
