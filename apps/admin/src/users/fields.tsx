import { useLingui } from "@lingui/react/macro";
import AutorenewIcon from "@mui/icons-material/Autorenew";
import VisibilityIcon from "@mui/icons-material/Visibility";
import VisibilityOffIcon from "@mui/icons-material/VisibilityOff";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import LinearProgress from "@mui/material/LinearProgress";
import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { CopyButton } from "@rustmail/ui";
import { useId, useState } from "react";
import { generatePassword, passwordStrength } from "./password.ts";

/** A local part and a domain, side by side; the address reads left to right. */
export function AddressField({
  local,
  domain,
  domains,
  onLocalChange,
  onDomainChange,
  error,
  disabled,
  label,
  autoFocus,
}: {
  local: string;
  domain: string;
  domains: string[];
  onLocalChange: (value: string) => void;
  onDomainChange: (value: string) => void;
  error?: string | null;
  disabled?: boolean;
  label: string;
  autoFocus?: boolean;
}) {
  const { t } = useLingui();
  return (
    <Box dir="ltr" sx={{ display: "flex", alignItems: "flex-start", gap: 1, flexWrap: { xs: "wrap", sm: "nowrap" } }}>
      <TextField
        label={label}
        value={local}
        onChange={(event) => onLocalChange(event.target.value)}
        error={Boolean(error)}
        helperText={error ?? " "}
        disabled={disabled}
        autoFocus={autoFocus}
        autoComplete="off"
        sx={{ flex: "1 1 200px" }}
        slotProps={{
          htmlInput: { spellCheck: false, autoCapitalize: "none" },
          input: { endAdornment: <InputAdornment position="end">@</InputAdornment> },
        }}
      />
      <TextField
        select
        label={t`Domain`}
        value={domains.includes(domain) ? domain : ""}
        onChange={(event) => onDomainChange(event.target.value)}
        disabled={disabled || domains.length === 0}
        helperText=" "
        sx={{ flex: "1 1 180px", minWidth: 160 }}
      >
        {domains.map((name) => (
          <MenuItem key={name} value={name}>
            {name}
          </MenuItem>
        ))}
      </TextField>
    </Box>
  );
}

/** Password with show/hide, a generator and a strength hint. */
export function PasswordField({
  value,
  onChange,
  error,
  disabled,
  label,
  autoComplete = "new-password",
}: {
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
  disabled?: boolean;
  label: string;
  autoComplete?: string;
}) {
  const { t } = useLingui();
  const c = useTheme().m3;
  const [shown, setShown] = useState(false);
  const hintId = useId();
  const strength = passwordStrength(value);
  const levels = [
    { text: t`At least 10 characters. Longer is stronger; a few random words work well.`, color: c.outline },
    { text: t`Too short: use at least 10 characters.`, color: c.error },
    { text: t`Fair. A few more characters would make it much stronger.`, color: "#b26a00" },
    { text: t`Good password.`, color: c.tertiary },
    { text: t`Strong password.`, color: "#2e7d32" },
  ] as const;
  const level = levels[strength];

  return (
    <Box>
      <TextField
        label={label}
        type={shown ? "text" : "password"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        error={Boolean(error)}
        disabled={disabled}
        autoComplete={autoComplete}
        fullWidth
        slotProps={{
          htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none", "aria-describedby": hintId },
          input: {
            endAdornment: (
              <InputAdornment position="end">
                {value && <CopyButton value={value} label={t`Copy password`} />}
                <IconButton onClick={() => setShown((current) => !current)} edge="end" aria-label={shown ? t`Hide password` : t`Show password`}>
                  {shown ? <VisibilityOffIcon /> : <VisibilityIcon />}
                </IconButton>
              </InputAdornment>
            ),
          },
        }}
      />
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mt: 1 }}>
        <LinearProgress
          variant="determinate"
          value={strength === 0 ? 0 : strength * 25}
          aria-hidden
          sx={{ flex: 1, height: 6, "& .MuiLinearProgress-bar": { backgroundColor: level.color } }}
        />
        <Button
          size="small"
          startIcon={<AutorenewIcon />}
          disabled={disabled}
          onClick={() => {
            onChange(generatePassword());
            setShown(true);
          }}
        >
          {t`Generate`}
        </Button>
      </Box>
      <Typography id={hintId} variant="caption" component="p" role={error ? "alert" : undefined} sx={{ mt: 0.5, color: error ? "error.main" : "text.secondary" }}>
        {error ?? level.text}
      </Typography>
    </Box>
  );
}

/** Quota in MB or GB; empty means unlimited. */
export function QuotaField({
  amount,
  unit,
  onAmountChange,
  onUnitChange,
  error,
  disabled,
}: {
  amount: string;
  unit: "MB" | "GB";
  onAmountChange: (value: string) => void;
  onUnitChange: (value: "MB" | "GB") => void;
  error?: string | null;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  return (
    <Box sx={{ display: "flex", gap: 1, alignItems: "flex-start" }}>
      <TextField
        label={t`Quota`}
        value={amount}
        onChange={(event) => onAmountChange(event.target.value.replace(/[^\d.,]/g, ""))}
        error={Boolean(error)}
        helperText={error ?? t`Leave empty for unlimited.`}
        disabled={disabled}
        placeholder={t`Unlimited`}
        sx={{ flex: 1 }}
        slotProps={{ htmlInput: { inputMode: "decimal", dir: "ltr" } }}
      />
      <TextField
        select
        label={t`Unit`}
        value={unit}
        onChange={(event) => onUnitChange(event.target.value as "MB" | "GB")}
        disabled={disabled}
        sx={{ width: 96 }}
      >
        <MenuItem value="MB">{t`MB`}</MenuItem>
        <MenuItem value="GB">{t`GB`}</MenuItem>
      </TextField>
    </Box>
  );
}

/** Parses the quota fields: null for unlimited, NaN for garbage. */
export function parseQuota(amount: string, unit: "MB" | "GB"): number | null {
  const text = amount.trim().replace(",", ".");
  if (!text) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return Number.NaN;
  return Math.round(value * (unit === "GB" ? 1024 ** 3 : 1024 ** 2));
}
