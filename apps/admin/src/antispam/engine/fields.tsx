import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import FormControlLabel from "@mui/material/FormControlLabel";
import MenuItem from "@mui/material/MenuItem";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import Box from "@mui/material/Box";
import { useId, useState, type ReactNode } from "react";
import { getPath, parseDecimal, parseList, parsePatterns, parseWholeNumber, sameJson } from "./document.ts";
import { useEngine } from "./EngineContext.tsx";
import { engineFieldMessage } from "./text.ts";

const NOT_A_NUMBER = msg`Enter a number, such as 5 or 2.5.`;
export const NOT_WHOLE = msg`Enter a whole number, such as 20.`;
export const numeric = { dir: "ltr", inputMode: "decimal", autoComplete: "off" } as const;

/** The server's error for a field, or for an entry of it (`path[2]`). */
export function useFieldError(path: string): MessageDescriptor | null {
  const { state } = useEngine();
  const exact = state.fieldErrors[path];
  if (exact) return engineFieldMessage(exact);
  const nested = Object.entries(state.fieldErrors).find(([field]) => field.startsWith(`${path}[`) || field.startsWith(`${path}.`));
  return nested ? engineFieldMessage(nested[1]) : null;
}

/** Whether a field differs from what is saved, for a marker. */
export function useEdited(path: string): boolean {
  const { state } = useEngine();
  return Object.keys(state.edits).some((edited) => edited === path || edited.startsWith(`${path}.`)) || path in state.invalid;
}

/**
 * A field's text, derived from the controller on every render so it can
 * never disagree with it: the invalid text the controller holds, else what
 * the user typed while it still means the value, else the value formatted.
 */
function useDerivedText<T>(value: T, format: (value: T) => string, same: (text: string, value: T) => boolean, typed: string | undefined) {
  const [local, setLocal] = useState<string | null>(null);
  const text = typed ?? (local !== null && same(local, value) ? local : format(value));
  return [text, setLocal] as const;
}

/**
 * A number field's text and change handler. `key` is where the controller
 * keeps invalid text; `apply` stores a valid number (or null for empty).
 */
export function useNumberText(key: string, value: number | null | undefined, { whole = false, empty }: { whole?: boolean; empty?: null } = {}) {
  const { controller, state } = useEngine();
  const parse = (text: string) => (whole ? parseWholeNumber(text) : parseDecimal(text));
  const [text, setLocal] = useDerivedText(
    value,
    (current) => (current === null || current === undefined ? "" : String(current)),
    (typed, current) => (typed.trim() === "" ? current === null || current === undefined : parse(typed) === current),
    state.invalid[key],
  );
  const change = (next: string, apply: (parsed: number | null) => void) => {
    if (next.trim() === "" && empty !== undefined) {
      setLocal(next);
      apply(empty);
      return;
    }
    const parsed = parse(next);
    if (parsed === null) {
      setLocal(null);
      controller.setInvalid(key, next);
    } else {
      setLocal(next);
      apply(parsed);
    }
  };
  return { text, invalid: key in state.invalid, change };
}

export function EngineNumberField({
  path,
  label,
  helperText,
  whole = false,
  empty,
  disabled = false,
  width,
}: {
  path: string;
  label: string;
  helperText?: ReactNode;
  whole?: boolean;
  /** Allows an empty field, which means this value (null: off). */
  empty?: null;
  disabled?: boolean;
  width?: number;
}) {
  const { i18n } = useLingui();
  const { controller, state, draft } = useEngine();
  const value = getPath(draft, path) as number | null | undefined;
  const { text, invalid, change } = useNumberText(path, value, { whole, empty });
  const serverError = useFieldError(path);
  const error = invalid ? (whole ? NOT_WHOLE : NOT_A_NUMBER) : serverError;
  return (
    <TextField
      label={label}
      value={text}
      onChange={(event) => change(event.target.value, (parsed) => controller.set(path, parsed))}
      error={Boolean(error)}
      helperText={error ? i18n._(error) : helperText}
      disabled={disabled || state.busy === "save"}
      fullWidth={!width}
      sx={width ? { width } : undefined}
      slotProps={{ htmlInput: numeric }}
    />
  );
}

export function EngineTextField({
  path,
  label,
  helperText,
  type,
  disabled = false,
  placeholder,
}: {
  path: string;
  label: string;
  helperText?: ReactNode;
  type?: "password" | "url";
  disabled?: boolean;
  placeholder?: string;
}) {
  const { i18n } = useLingui();
  const { controller, state, draft } = useEngine();
  const value = (getPath(draft, path) as string | undefined) ?? "";
  const error = useFieldError(path);
  return (
    <TextField
      label={label}
      value={value}
      type={type === "password" ? "password" : "text"}
      onChange={(event) => controller.set(path, event.target.value)}
      error={Boolean(error)}
      helperText={error ? i18n._(error) : helperText}
      disabled={disabled || state.busy === "save"}
      placeholder={placeholder}
      fullWidth
      slotProps={{ htmlInput: { dir: "ltr", autoComplete: type === "password" ? "new-password" : "off", spellCheck: false } }}
    />
  );
}

export function EngineSwitch({
  path,
  label,
  description,
  disabled = false,
  fallback = false,
}: {
  path: string;
  label: string;
  description?: ReactNode;
  disabled?: boolean;
  fallback?: boolean;
}) {
  const { controller, state, draft } = useEngine();
  const descriptionId = useId();
  const value = getPath(draft, path);
  const checked = typeof value === "boolean" ? value : fallback;
  return (
    <Box sx={{ mb: 1.5 }}>
      <FormControlLabel
        control={
          <Switch
            checked={checked}
            onChange={(_event, next) => controller.set(path, next)}
            disabled={disabled || state.busy === "save"}
            slotProps={{ input: description ? { "aria-describedby": descriptionId } : {} }}
          />
        }
        label={label}
      />
      {description && (
        <Typography id={descriptionId} variant="body2" color="text.secondary" sx={{ maxWidth: 760, marginInlineStart: "54px" }}>
          {description}
        </Typography>
      )}
    </Box>
  );
}

export function EngineSelect({
  path,
  label,
  options,
  helperText,
  disabled = false,
}: {
  path: string;
  label: string;
  options: readonly (readonly [string, string])[];
  helperText?: ReactNode;
  disabled?: boolean;
}) {
  const { i18n } = useLingui();
  const { controller, state, draft } = useEngine();
  const value = String(getPath(draft, path) ?? options[0]?.[0] ?? "");
  const error = useFieldError(path);
  return (
    <TextField
      select
      label={label}
      value={value}
      onChange={(event) => controller.set(path, event.target.value)}
      error={Boolean(error)}
      helperText={error ? i18n._(error) : helperText}
      disabled={disabled || state.busy === "save"}
      fullWidth
    >
      {options.map(([option, text]) => (
        <MenuItem key={option} value={option}>
          {text}
        </MenuItem>
      ))}
    </TextField>
  );
}

/** A list of domains (or Rspamd symbol patterns), one per line. */
export function EngineListField({
  path,
  label,
  helperText,
  patterns = false,
  rows = 4,
}: {
  path: string;
  label: string;
  helperText?: ReactNode;
  /** Keep the case: Rspamd symbols and `*` patterns. */
  patterns?: boolean;
  rows?: number;
}) {
  const { i18n } = useLingui();
  const { controller, state, draft } = useEngine();
  const value = (getPath(draft, path) as string[] | undefined) ?? [];
  const parse = patterns ? parsePatterns : parseList;
  const [text, setText] = useDerivedText(
    value,
    (list) => list.join("\n"),
    (typed, list) => sameJson(parse(typed), list),
    undefined,
  );
  const error = useFieldError(path);
  const { t } = useLingui();
  return (
    <TextField
      label={label}
      value={text}
      multiline
      minRows={rows}
      maxRows={14}
      onChange={(event) => {
        setText(event.target.value);
        controller.set(path, parse(event.target.value));
      }}
      error={Boolean(error)}
      helperText={error ? i18n._(error) : (helperText ?? t`One per line.`)}
      disabled={state.busy === "save"}
      fullWidth
      slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" } }}
    />
  );
}

/** A responsive grid of fields. */
export function FieldGrid({ children, columns = 2 }: { children: ReactNode; columns?: 2 | 3 }) {
  return (
    <Box
      sx={{
        display: "grid",
        gap: 2.5,
        gridTemplateColumns: { xs: "minmax(0, 1fr)", md: `repeat(${columns}, minmax(0, 1fr))` },
        mb: 1,
      }}
    >
      {children}
    </Box>
  );
}
