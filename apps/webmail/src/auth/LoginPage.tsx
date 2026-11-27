import { Trans, useLingui } from "@lingui/react/macro";
import VisibilityIcon from "@mui/icons-material/Visibility";
import VisibilityOffIcon from "@mui/icons-material/VisibilityOff";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import Paper from "@mui/material/Paper";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { MessageDescriptor } from "@lingui/core";
import { ProblemError, type Me } from "@rustpost/jmap-client";
import { useRef, useState, type FormEvent } from "react";
import { auth } from "../api.ts";
import { Mark } from "../brand/Mark.tsx";
import { PRODUCT_NAME } from "../brand/brand.ts";
import { LanguageMenu } from "../shell/LanguageMenu.tsx";
import { DEMO_PASSWORD, DEMO_USERNAME } from "../mock/credentials.ts";
import { loginErrorMessage } from "./problems.ts";

/** Mock mode only; production builds drop it together with the mock. */
function DemoHint() {
  const username = DEMO_USERNAME;
  const password = DEMO_PASSWORD;
  return (
    <Typography variant="body2" color="text.secondary" sx={{ mt: 3, textAlign: "center" }}>
      <Trans>
        Demo mode: sign in as <b dir="ltr">{username}</b> with password <b dir="ltr">{password}</b>.
      </Trans>
    </Typography>
  );
}

export function LoginPage({ onSignedIn, expired }: { onSignedIn: (me: Me) => void; expired: boolean }) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !password) {
      setError(loginErrorMessage(new ProblemError(400, { code: "request.invalid" })));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await auth.login(username.trim(), password));
    } catch (failure) {
      setError(loginErrorMessage(failure));
      setPassword("");
      passwordRef.current?.focus();
      setBusy(false);
    }
  };

  const errorText = error ? i18n._(error) : expired ? t`Your session has ended. Sign in again.` : null;

  return (
    <Box
      component="main"
      sx={{
        minHeight: "100%",
        overflow: "auto",
        display: "flex",
        flexDirection: "column",
        backgroundColor: c.surfaceContainerLow,
        backgroundImage: `radial-gradient(1200px 600px at 85% -10%, ${c.primaryContainer} 0%, transparent 60%), radial-gradient(900px 500px at -10% 110%, ${c.tertiaryContainer} 0%, transparent 55%)`,
      }}
    >
      <Box sx={{ display: "flex", justifyContent: "flex-end", p: 2 }}>
        <LanguageMenu />
      </Box>
      <Box sx={{ flex: 1, display: "grid", placeItems: "center", px: 2, pb: 6 }}>
        <Paper
          elevation={0}
          sx={{
            width: "100%",
            maxWidth: 420,
            p: { xs: 3, sm: 5 },
            borderRadius: 7,
            backgroundColor: c.surfaceContainerLowest,
            border: `1px solid ${c.outlineVariant}`,
            boxShadow: `0 24px 60px -24px ${theme.palette.mode === "dark" ? "#000" : c.primary}40`,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mb: 4 }}>
            <Mark size={40} />
            <Typography component="span" sx={{ fontWeight: 700, fontSize: 24, letterSpacing: "-0.02em" }}>
              {PRODUCT_NAME}
            </Typography>
          </Box>
          <Typography variant="h1" sx={{ fontSize: 28, mb: 1 }}>
            <Trans>Sign in</Trans>
          </Typography>
          <Typography color="text.secondary" sx={{ mb: 3 }}>
            <Trans>Use your email address and password.</Trans>
          </Typography>
          <Box component="form" onSubmit={submit} noValidate aria-busy={busy}>
            {errorText && (
              <Alert severity="error" role="alert" sx={{ mb: 2, borderRadius: 2 }}>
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
        </Paper>
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ textAlign: "center", pb: 3 }}>
        <Trans>Free software under the GNU AGPL.</Trans>
      </Typography>
    </Box>
  );
}
