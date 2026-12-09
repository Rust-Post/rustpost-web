import { Trans, useLingui } from "@lingui/react/macro";
import VisibilityIcon from "@mui/icons-material/Visibility";
import VisibilityOffIcon from "@mui/icons-material/VisibilityOff";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import type { MessageDescriptor } from "@lingui/core";
import { ProblemError, type Me } from "@rustpost/jmap-client";
import { useRef, useState, type FormEvent } from "react";
import { auth } from "../api.ts";
import { DEMO_PASSWORD, DEMO_USERNAME } from "../mock/credentials.ts";
import { CardPage } from "./CardPage.tsx";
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
    <CardPage>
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
    </CardPage>
  );
}
