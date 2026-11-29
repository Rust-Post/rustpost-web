import { useLingui } from "@lingui/react/macro";
import Autocomplete from "@mui/material/Autocomplete";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import InputBase from "@mui/material/InputBase";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { EmailAddress } from "@rustpost/jmap-client";
import { useEffect, useId, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { SenderAvatar } from "../mail/SenderAvatar.tsx";
import { dedupeAddresses, formatAddress, parseAddresses, recipient, type AddressBook, type Recipient } from "./addresses.ts";

/**
 * To, Cc or Bcc: recipients as chips. Typing a comma, semicolon, Enter or Tab
 * (or leaving the field) turns the text into chips; pasted lists split too.
 * Suggestions come from the address book. Invalid addresses stay as red chips.
 */
export function RecipientField({
  label,
  value,
  onChange,
  book,
  autoFocus,
  end,
  chipStatus,
  chipStatusLabel,
}: {
  label: string;
  value: Recipient[];
  onChange: (value: Recipient[]) => void;
  book: AddressBook;
  autoFocus?: boolean;
  /** Buttons at the end of the row (Cc and Bcc toggles). */
  end?: ReactNode;
  /** An adornment per chip: the encryption key status (docs/crypto.md 7.2). */
  chipStatus?: (address: string) => ReactNode;
  /** Its text, added to the chip's accessible name. */
  chipStatusLabel?: (address: string) => string | null;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const labelId = useId();
  const [input, setInput] = useState("");
  const [options, setOptions] = useState<EmailAddress[]>([]);

  useEffect(() => {
    let cancelled = false;
    const query = input.trim();
    if (!query) return;
    void book.search(query, 8).then((found) => {
      if (!cancelled) setOptions(dedupeAddresses(found, value.map((address) => address.email)));
    });
    return () => {
      cancelled = true;
    };
  }, [input, book, value]);

  const commit = (text: string) => {
    const parsed = parseAddresses(text);
    if (parsed.length === 0) return false;
    onChange(dedupeAddresses([...value, ...parsed]));
    setInput("");
    return true;
  };

  const invalidCount = value.filter((address) => !address.valid).length;

  return (
    <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1, px: 2, minHeight: 44, borderBottom: 1, borderColor: "divider" }}>
      <Typography id={labelId} component="label" variant="body2" color="text.secondary" sx={{ pt: 1.4, minWidth: 40, flexShrink: 0 }}>
        {label}
      </Typography>
      <Autocomplete<Recipient | EmailAddress, true, false, true>
        multiple
        freeSolo
        filterSelectedOptions
        autoHighlight
        sx={{ flex: 1, minWidth: 0 }}
        options={input.trim() ? options : []}
        filterOptions={(all) => all}
        value={value}
        inputValue={input}
        getOptionLabel={(option) => (typeof option === "string" ? option : formatAddress(option))}
        isOptionEqualToValue={(option, selected) => typeof option !== "string" && typeof selected !== "string" && option.email.toLowerCase() === selected.email.toLowerCase()}
        onInputChange={(_event, next, reason) => {
          if (reason === "reset") return;
          // Separators (also in pasted text) finish the addresses before them.
          if (/[,;\n]/.test(next)) {
            const lastSeparator = Math.max(next.lastIndexOf(","), next.lastIndexOf(";"), next.lastIndexOf("\n"));
            const done = next.slice(0, lastSeparator);
            const rest = next.slice(lastSeparator + 1);
            const parsed = parseAddresses(done);
            if (parsed.length > 0) onChange(dedupeAddresses([...value, ...parsed]));
            setInput(rest.trimStart());
            return;
          }
          setInput(next);
        }}
        onChange={(_event, next) => {
          const list = next.flatMap((item) => (typeof item === "string" ? parseAddresses(item) : ["valid" in item ? (item as Recipient) : recipient(item)]));
          onChange(dedupeAddresses(list));
          setInput("");
        }}
        renderValue={(selected, getItemProps) =>
          selected.map((option, index) => {
            const address = typeof option === "string" ? recipient({ name: null, email: option }) : "valid" in option ? (option as Recipient) : recipient(option);
            const { key, ...itemProps } = getItemProps({ index });
            const status = address.valid ? chipStatusLabel?.(address.email) : null;
            return (
              <Tooltip key={key} title={address.valid ? formatAddress(address) : t`“${address.email}” is not a valid address`}>
                <Chip
                  {...itemProps}
                  size="small"
                  label={address.name || address.email}
                  icon={address.valid && chipStatus ? <Box component="span" sx={{ display: "inline-flex" }}>{chipStatus(address.email)}</Box> : undefined}
                  color={address.valid ? "default" : "error"}
                  variant={address.valid ? "filled" : "outlined"}
                  aria-invalid={!address.valid || undefined}
                  aria-label={address.valid ? (status ? `${formatAddress(address)}, ${status}` : formatAddress(address)) : t`${address.email}, not a valid address`}
                  sx={{ maxWidth: 260, backgroundColor: address.valid ? c.surfaceContainerHighest : undefined }}
                />
              </Tooltip>
            );
          })
        }
        renderOption={(props, option) => {
          const { key, ...rest } = props as typeof props & { key: string };
          const address = typeof option === "string" ? { name: null, email: option } : option;
          return (
            <Box component="li" key={key} {...rest} sx={{ display: "flex", gap: 1.5, alignItems: "center" }}>
              <SenderAvatar address={address} size={28} />
              <Box sx={{ minWidth: 0 }}>
                <Typography noWrap sx={{ fontSize: 14, fontWeight: 600 }}>
                  {address.name || address.email}
                </Typography>
                {address.name && (
                  <Typography noWrap variant="caption" color="text.secondary" component="div" dir="ltr">
                    {address.email}
                  </Typography>
                )}
              </Box>
            </Box>
          );
        }}
        renderInput={(params) => {
          const { input: inputSlot, htmlInput } = params.slotProps;
          const html = htmlInput as typeof htmlInput & {
            onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
            onBlur?: (event: FocusEvent<HTMLInputElement>) => void;
          };
          return (
            <InputBase
              id={params.id}
              disabled={params.disabled}
              fullWidth
              ref={inputSlot.ref}
              className={inputSlot.className}
              onMouseDown={inputSlot.onMouseDown}
              startAdornment={inputSlot.startAdornment}
              autoFocus={autoFocus}
              inputProps={{
                ...html,
                "aria-labelledby": labelId,
                "aria-invalid": invalidCount > 0 || undefined,
                autoComplete: "off",
                spellCheck: false,
                onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
                  // A highlighted suggestion wins over the typed text (MUI's freeSolo
                  // would commit the text), as people expect in a recipient field.
                  const active = /-option-(\d+)$/.exec(event.currentTarget.getAttribute("aria-activedescendant") ?? "");
                  const suggestion = active ? (input.trim() ? options : [])[Number(active[1])] : undefined;
                  if ((event.key === "Enter" || event.key === "Tab") && suggestion) {
                    if (event.key === "Enter") event.preventDefault();
                    (event as KeyboardEvent<HTMLInputElement> & { defaultMuiPrevented?: boolean }).defaultMuiPrevented = true;
                    onChange(dedupeAddresses([...value, recipient(suggestion)]));
                    setInput("");
                    return;
                  }
                  if ((event.key === "Tab" || event.key === "Enter") && input.trim()) {
                    if (commit(input) && event.key === "Enter") event.preventDefault();
                  }
                  html.onKeyDown?.(event);
                },
                onBlur: (event: FocusEvent<HTMLInputElement>) => {
                  if (input.trim()) commit(input);
                  html.onBlur?.(event);
                },
              }}
              sx={{ flexWrap: "wrap", gap: 0.5, py: 0.75, fontSize: 14, "& input": { minWidth: 120, flex: 1, py: 0.5 } }}
            />
          );
        }}
      />
      {end && <Box sx={{ display: "flex", alignItems: "center", pt: 0.5, flexShrink: 0 }}>{end}</Box>}
    </Box>
  );
}
