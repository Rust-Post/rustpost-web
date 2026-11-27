import { useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import SearchIcon from "@mui/icons-material/Search";
import Box from "@mui/material/Box";
import FormControl from "@mui/material/FormControl";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import InputLabel from "@mui/material/InputLabel";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import TextField from "@mui/material/TextField";
import { useEffect, useId, useState, type ReactNode } from "react";

/** A value that follows `value` after it stops changing for `delay` ms. */
export function useDebounced<T>(value: T, delay = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export function SearchField({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  const { t } = useLingui();
  return (
    <TextField
      size="small"
      type="search"
      label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Escape") onChange("");
      }}
      sx={{ flex: "1 1 260px", maxWidth: { sm: 420 }, "& input::-webkit-search-cancel-button": { display: "none" } }}
      slotProps={{
        htmlInput: { enterKeyHint: "search", spellCheck: false },
        input: {
          startAdornment: (
            <InputAdornment position="start">
              <SearchIcon fontSize="small" />
            </InputAdornment>
          ),
          endAdornment: value ? (
            <InputAdornment position="end">
              <IconButton size="small" edge="end" aria-label={t`Clear search`} onClick={() => onChange("")}>
                <CloseIcon fontSize="small" />
              </IconButton>
            </InputAdornment>
          ) : undefined,
        },
      }}
    />
  );
}

/** "All domains" or one of the admin's domains. */
export function DomainFilter({ value, onChange, domains }: { value: string; onChange: (value: string) => void; domains: string[] }) {
  const { t } = useLingui();
  const labelId = useId();
  if (domains.length < 2 && !value) return null;
  return (
    <FormControl size="small" sx={{ flex: { xs: "1 1 100%", sm: "0 1 220px" }, minWidth: 160 }}>
      <InputLabel id={labelId} shrink>
        {t`Domain`}
      </InputLabel>
      <Select
        labelId={labelId}
        label={t`Domain`}
        notched
        displayEmpty
        value={value}
        onChange={(event) => onChange(event.target.value)}
        renderValue={(selected) => (selected ? <span dir="ltr">{selected}</span> : t`All domains`)}
      >
        <MenuItem value="">{t`All domains`}</MenuItem>
        {domains.map((domain) => (
          <MenuItem key={domain} value={domain} dir="ltr">
            {domain}
          </MenuItem>
        ))}
      </Select>
    </FormControl>
  );
}

export function ListToolbar({ children }: { children: ReactNode }) {
  return (
    <Box role="search" sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, alignItems: "center", px: { xs: 2, sm: 3 }, pb: 2 }}>
      {children}
    </Box>
  );
}
