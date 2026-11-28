import { useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import PersonRemoveOutlinedIcon from "@mui/icons-material/PersonRemoveOutlined";
import Alert from "@mui/material/Alert";
import Autocomplete from "@mui/material/Autocomplete";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import IconButton from "@mui/material/IconButton";
import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { CalendarRights, Principal } from "@rustpost/jmap-client";
import { useEffect, useId, useState } from "react";
import { isValidEmail } from "../compose/addresses.ts";
import { SenderAvatar } from "../mail/SenderAvatar.tsx";
import type { CalendarRef } from "./model.ts";
import { sharePath } from "./requests.ts";
import { CalendarSetError, type CalendarStore } from "./store.ts";

const READ: Partial<CalendarRights> = { mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: false };
const WRITE: Partial<CalendarRights> = { mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true };

/** Who has access to a calendar, and adding local people as viewers or editors (section 8.3). */
export function ShareDialog({ calendar, store, onClose }: { calendar: CalendarRef; store: CalendarStore; onClose: () => void }) {
  const { t } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("sm"));
  const titleId = useId();
  const shareWith = calendar.calendar.shareWith ?? {};
  const ids = Object.keys(shareWith);
  const [people, setPeople] = useState<Record<string, Principal>>({});
  const [input, setInput] = useState("");
  const [options, setOptions] = useState<Principal[]>([]);
  const [searching, setSearching] = useState(false);
  const [notLocal, setNotLocal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [access, setAccess] = useState<"read" | "write">("read");
  const self = store.addresses;

  useEffect(() => {
    const missing = ids.filter((id) => !people[id]);
    if (missing.length === 0) return;
    let cancelled = false;
    store
      .principals(missing)
      .then((list) => !cancelled && setPeople((current) => ({ ...current, ...Object.fromEntries(list.map((principal) => [principal.id, principal])) })))
      .catch(store.report);
    return () => {
      cancelled = true;
    };
  }, [ids.join(), store]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const query = input.trim();
    if (query.length < 2) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const found = (await store.findPeople(query)).filter((principal) => !self.includes(principal.email.toLowerCase()) && !shareWith[principal.id]);
          if (cancelled) return;
          setOptions(found);
          if (found.length === 0 && isValidEmail(query)) setNotLocal((await store.principalByEmail(query)) === null);
        } catch (failure) {
          store.report(failure);
        } finally {
          if (!cancelled) setSearching(false);
        }
      })();
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [input, store]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = async (principalId: string, rights: Partial<CalendarRights> | null) => {
    setError(null);
    try {
      await store.updateCalendar(calendar.accountId, calendar.calendar.id, { [sharePath(principalId)]: rights });
    } catch (failure) {
      setError(failure instanceof CalendarSetError ? t`The change was refused: ${failure.setError.description ?? failure.setError.type}` : t`The change could not be saved. Try again.`);
    }
  };

  const add = async (principal: Principal) => {
    setPeople((current) => ({ ...current, [principal.id]: principal }));
    setInput("");
    setOptions([]);
    await change(principal.id, access === "write" ? WRITE : READ);
  };

  const name = calendar.calendar.name;
  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} fullScreen={narrow} maxWidth="sm" fullWidth>
      <Box sx={{ display: "flex", alignItems: "center", px: 3, pt: 2, pb: 1 }}>
        <Typography id={titleId} variant="h2" component="h2" sx={{ fontSize: 22, flex: 1 }}>
          {t`Share “${name}”`}
        </Typography>
        <IconButton aria-label={t`Close`} onClick={onClose} edge="end">
          <CloseIcon />
        </IconButton>
      </Box>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
        {error && <Alert severity="error">{error}</Alert>}
        <Box sx={{ display: "flex", gap: 1, alignItems: "flex-start", flexWrap: "wrap" }}>
          <Autocomplete<Principal, false, false, true>
            freeSolo
            options={options}
            filterOptions={(all) => all}
            inputValue={input}
            onInputChange={(_event, value, reason) => {
              if (reason === "reset") return;
              setInput(value);
              setNotLocal(false);
              setSearching(value.trim().length >= 2);
              if (value.trim().length < 2) setOptions([]);
            }}
            onChange={(_event, value) => value && typeof value !== "string" && void add(value)}
            getOptionLabel={(option) => (typeof option === "string" ? option : `${option.name} <${option.email}>`)}
            loading={searching}
            sx={{ flex: 1, minWidth: 240 }}
            renderOption={(props, option) => {
              const { key, ...rest } = props as typeof props & { key: string };
              return (
                <Box component="li" key={key} {...rest} sx={{ display: "flex", gap: 1.5, alignItems: "center" }}>
                  <SenderAvatar address={{ name: option.name, email: option.email }} size={28} />
                  <Box sx={{ minWidth: 0 }}>
                    <Typography noWrap sx={{ fontSize: 14, fontWeight: 600 }}>
                      {option.name}
                    </Typography>
                    <Typography noWrap variant="caption" color="text.secondary" component="div" dir="ltr">
                      {option.email}
                    </Typography>
                  </Box>
                </Box>
              );
            }}
            renderInput={(params) => (
              <TextField
                {...params}
                label={t`Add people`}
                placeholder={t`Name or address`}
                helperText={notLocal ? t`Only people with an account on this server can be added.` : t`People on this server only.`}
                error={notLocal}
                slotProps={{ ...params.slotProps, input: { ...params.slotProps.input, endAdornment: searching ? <CircularProgress size={18} aria-label={t`Searching`} /> : params.slotProps.input.endAdornment } }}
              />
            )}
          />
          <TextField select label={t`Access`} value={access} onChange={(event) => setAccess(event.target.value as "read" | "write")} sx={{ width: 150 }}>
            <MenuItem value="read">{t`Can view`}</MenuItem>
            <MenuItem value="write">{t`Can edit`}</MenuItem>
          </TextField>
        </Box>
        <Box component="section" aria-labelledby={`${titleId}-people`}>
          <Typography id={`${titleId}-people`} variant="subtitle2" component="h3" color="text.secondary" sx={{ mb: 1 }}>
            {t`People with access`}
          </Typography>
          {ids.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              {t`Only you can see this calendar.`}
            </Typography>
          ) : (
            <Box component="ul" sx={{ listStyle: "none", m: 0, p: 0, display: "flex", flexDirection: "column", gap: 1 }}>
              {ids.map((id) => {
                const person = people[id];
                const personName = person?.name ?? id;
                const write = shareWith[id]?.mayWriteAll === true;
                return (
                  <Box component="li" key={id} sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
                    <SenderAvatar address={{ name: personName, email: person?.email ?? "" }} size={32} />
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography noWrap sx={{ fontSize: 14, fontWeight: 600 }} dir="auto">
                        {personName}
                      </Typography>
                      <Typography noWrap variant="caption" color="text.secondary" component="div" dir="ltr">
                        {person?.email ?? ""}
                      </Typography>
                    </Box>
                    <TextField
                      select
                      size="small"
                      value={write ? "write" : "read"}
                      onChange={(event) => void change(id, event.target.value === "write" ? WRITE : READ)}
                      slotProps={{ htmlInput: { "aria-label": t`Access for ${personName}` } }}
                      sx={{ width: 140 }}
                    >
                      <MenuItem value="read">{t`Can view`}</MenuItem>
                      <MenuItem value="write">{t`Can edit`}</MenuItem>
                    </TextField>
                    <Tooltip title={t`Remove access`}>
                      <IconButton aria-label={t`Remove access for ${personName}`} onClick={() => void change(id, null)}>
                        <PersonRemoveOutlinedIcon />
                      </IconButton>
                    </Tooltip>
                  </Box>
                );
              })}
            </Box>
          )}
        </Box>
        <Alert severity="info" variant="outlined">
          {t`People who can edit can create, change and delete events, except events with attendees and private events, which only you can change.`}
        </Alert>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button variant="contained" onClick={onClose}>
          {t`Done`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
