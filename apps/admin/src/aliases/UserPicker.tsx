import { useLingui } from "@lingui/react/macro";
import Autocomplete from "@mui/material/Autocomplete";
import Box from "@mui/material/Box";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useState } from "react";
import { adminApi } from "../api/admin.ts";
import type { User } from "../api/types.ts";
import { useDebounced } from "../components/ListToolbar.tsx";
import { useLoad } from "../components/useLoad.ts";
import { UserAvatar } from "../users/UserBits.tsx";

/** Searches the users the admin manages and picks one. */
export function UserPicker({
  value,
  onChange,
  error,
  disabled,
}: {
  value: User | null;
  onChange: (user: User | null) => void;
  error?: string | null;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  const [input, setInput] = useState("");
  // Once chosen, the input shows the address; don't search for it again.
  const q = useDebounced(value && input === value.address ? "" : input.trim(), 200);
  const found = useLoad((signal) => adminApi.users({ q, limit: 20 }, signal), q);
  const options = found.data?.items ?? [];
  const loading = found.loading;

  return (
    <Autocomplete
      value={value}
      onChange={(_event, user) => onChange(user)}
      inputValue={input}
      onInputChange={(_event, text) => setInput(text)}
      options={value && !options.some((option) => option.id === value.id) ? [value, ...options] : options}
      filterOptions={(all) => all}
      getOptionLabel={(user) => user.address}
      isOptionEqualToValue={(option, selected) => option.id === selected.id}
      loading={loading}
      disabled={disabled}
      loadingText={t`Searching…`}
      noOptionsText={t`No users found`}
      renderOption={({ key, ...props }, user) => (
        <Box component="li" key={key} {...props} sx={{ display: "flex", gap: 1.5, alignItems: "center" }}>
          <UserAvatar user={user} size={28} />
          <Box sx={{ minWidth: 0 }}>
            <Typography noWrap>{user.displayName || user.address}</Typography>
            <Typography variant="body2" color="text.secondary" dir="ltr" noWrap>
              {user.address}
            </Typography>
          </Box>
        </Box>
      )}
      renderInput={(params) => (
        <TextField
          {...params}
          label={t`Delivers to`}
          error={Boolean(error)}
          helperText={error ?? t`Search for the user whose mailbox receives the mail.`}
          slotProps={{ ...params.slotProps, htmlInput: { ...params.slotProps.htmlInput, dir: "ltr", spellCheck: false } }}
        />
      )}
    />
  );
}
