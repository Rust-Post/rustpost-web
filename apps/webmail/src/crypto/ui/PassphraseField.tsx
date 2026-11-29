import { useLingui } from "@lingui/react/macro";
import VisibilityIcon from "@mui/icons-material/Visibility";
import VisibilityOffIcon from "@mui/icons-material/VisibilityOff";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import TextField, { type TextFieldProps } from "@mui/material/TextField";
import { useState } from "react";

/** A passphrase field: never autofilled, with a show/hide button that has `aria-pressed` (section 7.7). */
export function PassphraseField(props: TextFieldProps & { onEnter?: () => void }) {
  const { t } = useLingui();
  const [shown, setShown] = useState(false);
  const { onEnter, slotProps, ...rest } = props;
  return (
    <TextField
      fullWidth
      {...rest}
      type={shown ? "text" : "password"}
      onKeyDown={(event) => {
        if (event.key === "Enter" && onEnter) {
          event.preventDefault();
          onEnter();
        }
      }}
      slotProps={{
        ...slotProps,
        htmlInput: { autoComplete: "off", spellCheck: false, autoCapitalize: "off", ...(slotProps?.htmlInput as object) },
        input: {
          endAdornment: (
            <InputAdornment position="end">
              <IconButton aria-label={t`Show passphrase`} aria-pressed={shown} onClick={() => setShown(!shown)} edge="end" size="small">
                {shown ? <VisibilityOffIcon fontSize="small" /> : <VisibilityIcon fontSize="small" />}
              </IconButton>
            </InputAdornment>
          ),
        },
      }}
    />
  );
}

/** A rough strength hint for a passphrase (length and character variety). */
export function passphraseStrength(value: string): 0 | 1 | 2 | 3 {
  if (value.length < 12) return 0;
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((pattern) => pattern.test(value)).length;
  const words = value.trim().split(/\s+/).length;
  if (value.length >= 20 || (value.length >= 16 && (kinds >= 3 || words >= 4))) return 3;
  if (kinds >= 2 || words >= 3) return 2;
  return 1;
}
