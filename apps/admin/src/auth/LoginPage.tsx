import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import AdminPanelSettingsOutlinedIcon from "@mui/icons-material/AdminPanelSettingsOutlined";
import VisibilityIcon from "@mui/icons-material/Visibility";
import VisibilityOffIcon from "@mui/icons-material/VisibilityOff";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import Link from "@mui/material/Link";
import Paper from "@mui/material/Paper";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { BrandLogo } from "@rustpost/ui";
import { msg } from "@lingui/core/macro";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { problemMessage } from "../api/problems.ts";
import { ADMIN_PASSWORD, ADMIN_USERNAME, DEMO_PASSWORD, DOMAIN_ADMIN_USERNAME, PLAIN_USERNAME } from "../mock/credentials.ts";
import { DisplayMenu } from "../shell/DisplayMenu.tsx";
import { LanguageMenu } from "../shell/LanguageMenu.tsx";

/** Mock mode only; production builds drop it together with the mock. */
function DemoHint() {
  const admin = ADMIN_USERNAME;
  const adminPassword = ADMIN_PASSWORD;
  const domainAdmin = DOMAIN_ADMIN_USERNAME;
  const plain = PLAIN_USERNAME;
  const password = DEMO_PASSWORD;
  return (
    <Typography variant="body2" color="text.secondary" sx={{ mt: 3, textAlign: "center" }}>
      <Trans>
        Demo mode: sign in as <b dir="ltr">{admin}</b> with password <b dir="ltr">{adminPassword}</b>. Also try{" "}
        <b dir="ltr">{domainAdmin}</b> (domain admin) or <b dir="ltr">{plain}</b> (no admin role), password{" "}
        <b dir="ltr">{password}</b>.
      </Trans>
    </Typography>
  );
}

/**
 * The centered card on a soft tonal background, shared with the "no access"
 * page and the setup wizard (wider, with its own badge).
 */
export function AuthLayout({ children, maxWidth = 440, badge }: { children: ReactNode; maxWidth?: number; badge?: ReactNode }) {
  const theme = useTheme();
  const c = theme.m3;
  const dark = theme.palette.mode === "dark";
  return (
    <Box
      component="main"
      sx={{
        height: "100%",
        overflow: "auto",
        display: "flex",
        flexDirection: "column",
        backgroundColor: c.surfaceContainerLow,
        backgroundImage: `radial-gradient(1100px 560px at 90% -10%, ${c.primaryContainer} 0%, transparent 60%), radial-gradient(900px 500px at -10% 110%, ${c.secondaryContainer} 0%, transparent 55%)`,
      }}
    >
      <Box sx={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 0.5, p: 2 }}>
        <DisplayMenu />
        <LanguageMenu />
      </Box>
      <Box sx={{ flex: 1, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", placeItems: "center", px: 2, pb: 6 }}>
        <Paper
          elevation={0}
          sx={{
            width: "100%",
            maxWidth,
            p: { xs: 3, sm: 5 },
            borderRadius: "28px",
            backgroundColor: c.surfaceContainerLowest,
            border: `1px solid ${c.outlineVariant}`,
            boxShadow: `0 24px 60px -24px ${dark ? "#000" : c.primary}40`,
          }}
        >
          {/* The logo is wide (light theme): the badge goes under it; next to the name mark otherwise. */}
          <Box
            sx={{
              display: "flex",
              flexDirection: dark ? "row" : "column",
              alignItems: dark ? "center" : "flex-start",
              gap: 1.5,
              mb: 4,
            }}
          >
            <BrandLogo />
            <Box
              component="span"
              sx={{
                display: "inline-flex",
                alignItems: "center",
                gap: 0.5,
                px: 1,
                py: 0.25,
                borderRadius: 2,
                fontSize: 12,
                fontWeight: 700,
                backgroundColor: c.tertiaryContainer,
                color: c.onTertiaryContainer,
              }}
            >
              {badge ?? (
                <>
                  <AdminPanelSettingsOutlinedIcon sx={{ fontSize: 14 }} />
                  <Trans>Admin</Trans>
                </>
              )}
            </Box>
          </Box>
          {children}
        </Paper>
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ textAlign: "center", pb: 3 }}>
        <Trans>
          <Link href="https://www.rustpost.org/" target="_blank" rel="noopener noreferrer" color="inherit">
            RustPost
          </Link>{" "}
          is free software under the GNU AGPL.
        </Trans>
      </Typography>
    </Box>
  );
}

export function LoginPage({
  signIn,
  expired,
}: {
  /** Rejects with the failure to show. */
  signIn: (username: string, password: string) => Promise<void>;
  expired: boolean;
}) {
  const { t, i18n } = useLingui();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !password) {
      setError(msg`Enter your username and password.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await signIn(username.trim(), password);
    } catch (failure) {
      setError(problemMessage(failure));
      setPassword("");
      passwordRef.current?.focus();
    } finally {
      // Signed in, this page is gone; otherwise the form works again.
      setBusy(false);
    }
  };

  const errorText = error ? i18n._(error) : expired ? t`Your session has ended. Sign in again.` : null;

  return (
    <AuthLayout>
      <Typography variant="h1" sx={{ fontSize: 28, mb: 1 }}>
        <Trans>Sign in to the admin console</Trans>
      </Typography>
      <Typography color="text.secondary" sx={{ mb: 3 }}>
        <Trans>Use the address and password of an account with an admin role.</Trans>
      </Typography>
      <Box component="form" onSubmit={submit} noValidate aria-busy={busy}>
        {errorText && (
          <Alert severity="error" role="alert" sx={{ mb: 2 }}>
            {errorText}
          </Alert>
        )}
        <TextField
          label={t`Username`}
          name="username"
          type="email"
          autoComplete="username"
          autoFocus
          fullWidth
          margin="normal"
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          disabled={busy}
          slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" } }}
        />
        <TextField
          label={t`Password`}
          name="password"
          type={showPassword ? "text" : "password"}
          autoComplete="current-password"
          fullWidth
          margin="normal"
          value={password}
          inputRef={passwordRef}
          onChange={(event) => setPassword(event.target.value)}
          disabled={busy}
          slotProps={{
            input: {
              endAdornment: (
                <InputAdornment position="end">
                  <IconButton
                    onClick={() => setShowPassword((shown) => !shown)}
                    edge="end"
                    aria-label={showPassword ? t`Hide password` : t`Show password`}
                  >
                    {showPassword ? <VisibilityOffIcon /> : <VisibilityIcon />}
                  </IconButton>
                </InputAdornment>
              ),
            },
          }}
        />
        <Button
          type="submit"
          variant="contained"
          size="large"
          fullWidth
          disabled={busy}
          sx={{ mt: 3, height: 48 }}
          startIcon={busy ? <CircularProgress size={18} color="inherit" /> : null}
        >
          {busy ? t`Signing in…` : t`Sign in`}
        </Button>
      </Box>
      {__RUSTPOST_MOCK__ && <DemoHint />}
    </AuthLayout>
  );
}
