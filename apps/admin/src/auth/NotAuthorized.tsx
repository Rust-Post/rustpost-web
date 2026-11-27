import { Trans } from "@lingui/react/macro";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { Me } from "@rustpost/jmap-client";
import { WEBMAIL_URL } from "../links.ts";
import { AuthLayout } from "./LoginPage.tsx";

/** Signed in, but the account holds no admin role (403 admin.forbidden). */
export function NotAuthorized({ me, onSignOut }: { me: Me; onSignOut: () => Promise<void> }) {
  const c = useTheme().m3;
  const username = me.username;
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
          backgroundColor: c.errorContainer,
          color: c.onErrorContainer,
          mb: 2,
        }}
      >
        <LockOutlinedIcon />
      </Box>
      <Typography variant="h1" sx={{ fontSize: 26, mb: 1 }}>
        <Trans>You don't have access to the admin console</Trans>
      </Typography>
      <Typography color="text.secondary" sx={{ mb: 3 }}>
        <Trans>
          You're signed in as <b dir="ltr">{username}</b>, which has no admin role. Ask a server administrator if you
          need one. Your mail is in the webmail.
        </Trans>
      </Typography>
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
        <Button variant="contained" href={WEBMAIL_URL} endIcon={<OpenInNewIcon />}>
          <Trans>Open the webmail</Trans>
        </Button>
        <Button onClick={() => void onSignOut()}>
          <Trans>Sign in with another account</Trans>
        </Button>
      </Box>
    </AuthLayout>
  );
}
