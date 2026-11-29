import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import BusinessOutlinedIcon from "@mui/icons-material/BusinessOutlined";
import CloseIcon from "@mui/icons-material/Close";
import GroupsOutlinedIcon from "@mui/icons-material/GroupsOutlined";
import HistoryIcon from "@mui/icons-material/History";
import PeopleOutlineIcon from "@mui/icons-material/PeopleOutlined";
import PersonOutlineIcon from "@mui/icons-material/PersonOutlined";
import Autocomplete from "@mui/material/Autocomplete";
import Avatar from "@mui/material/Avatar";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import IconButton from "@mui/material/IconButton";
import InputBase from "@mui/material/InputBase";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useEffect, useId, useState, type FocusEvent, type HTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { SenderAvatar } from "../mail/SenderAvatar.tsx";
import { useToast } from "../shell/toasts.tsx";
import { MAX_RECIPIENTS, addGroupMembers, dedupeAddresses, formatAddress, optionKey, parseAddresses, recipient, type AddressBook, type AddressOption, type Recipient } from "./addresses.ts";

/** The small source mark of a suggestion, with an accessible label (section 7.5). */
export function SourceMark({ option }: { option: AddressOption }) {
  const { t } = useLingui();
  const c = useTheme().m3;
  if (!option.source) return null;
  const owner = option.ownerName ?? "";
  const [icon, label]: [ReactNode, string] =
    option.source === "personal"
      ? [<PersonOutlineIcon key="icon" sx={{ fontSize: 16 }} />, t`Your contacts`]
      : option.source === "shared"
        ? [<PeopleOutlineIcon key="icon" sx={{ fontSize: 16 }} />, owner ? t`Shared by ${owner}` : t`Shared contacts`]
        : option.source === "directory"
          ? [<BusinessOutlinedIcon key="icon" sx={{ fontSize: 16 }} />, t`Directory`]
          : [<HistoryIcon key="icon" sx={{ fontSize: 16 }} />, t`Recently used`];
  return (
    <Box component="span" role="img" aria-label={label} title={label} sx={{ display: "inline-flex", alignItems: "center", gap: 0.5, color: c.onSurfaceVariant, flexShrink: 0 }}>
      {icon}
      {option.source === "shared" && owner && (
        <Typography component="span" variant="caption" aria-hidden noWrap sx={{ maxWidth: 120 }}>
          {owner}
        </Typography>
      )}
    </Box>
  );
}

/** One suggestion: avatar, name, address (or "Group · 6 members"), source mark, and Remove for recent ones. */
export function SuggestionOption({ option, props, onForget }: { option: AddressOption; props: HTMLAttributes<HTMLLIElement> & { key?: string }; onForget?: () => void }) {
  const { t } = useLingui();
  const c = useTheme().m3;
  const { key, ...rest } = props;
  const members = option.memberCount ?? 0;
  const secondary = option.isGroup ? t`Group · ${plural(members, { one: "# member", other: "# members" })}` : option.name ? option.email : "";
  return (
    <Box component="li" key={key} {...rest} sx={{ display: "flex", gap: 1.5, alignItems: "center", "&:hover .forget, &.Mui-focused .forget": { opacity: 1 } }}>
      {option.isGroup ? (
        <Avatar aria-hidden sx={{ width: 28, height: 28, bgcolor: c.secondaryContainer, color: c.onSecondaryContainer }}>
          <GroupsOutlinedIcon sx={{ fontSize: 18 }} />
        </Avatar>
      ) : (
        <SenderAvatar address={option} size={28} />
      )}
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography noWrap sx={{ fontSize: 14, fontWeight: 600 }} dir="auto">
          {option.name || option.email}
        </Typography>
        {secondary && (
          <Typography noWrap variant="caption" color="text.secondary" component="div" dir={option.isGroup ? "auto" : "ltr"}>
            {secondary}
          </Typography>
        )}
      </Box>
      <SourceMark option={option} />
      {onForget && (
        <Tooltip title={t`Remove from suggestions (Shift+Delete)`}>
          <IconButton
            className="forget"
            size="small"
            aria-label={t`Remove from suggestions`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              onForget();
            }}
            sx={{ opacity: { xs: 1, md: 0 }, "&:focus-visible": { opacity: 1 } }}
          >
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      )}
    </Box>
  );
}

/**
 * To, Cc or Bcc: recipients as chips. Typing a comma, semicolon, Enter or Tab
 * (or leaving the field) turns the text into chips; pasted lists split too.
 * Suggestions come from the address book; choosing a group adds its
 * members. Invalid addresses stay as red chips.
 */
export function RecipientField({
  label,
  value,
  onChange,
  book,
  otherCount = 0,
  autoFocus,
  end,
  chipStatus,
  chipStatusLabel,
}: {
  label: string;
  value: Recipient[];
  onChange: (value: Recipient[]) => void;
  book: AddressBook;
  /** Recipients in the other fields, for the 100-recipient rule. */
  otherCount?: number;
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
  const toast = useToast();
  const labelId = useId();
  const [input, setInput] = useState("");
  const [options, setOptions] = useState<AddressOption[]>([]);

  useEffect(() => {
    let cancelled = false;
    const query = input.trim();
    if (!query) return;
    void book.search(query, 8).then((found) => {
      if (cancelled) return;
      const chosen = new Set(value.map((address) => address.email.toLowerCase()));
      setOptions(found.filter((option) => option.isGroup || !chosen.has(option.email.toLowerCase())));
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

  /** A chosen group becomes its members, within the submission limit. */
  const addGroup = async (option: AddressOption, base: Recipient[]) => {
    const name = option.name ?? "";
    try {
      const { members, unresolved } = await book.expand(option);
      const result = addGroupMembers(base, members, otherCount);
      if (!result.ok) {
        const count = result.count;
        toast(t`This group has ${count} members; a message can go to at most ${MAX_RECIPIENTS}`);
        return;
      }
      onChange(result.value);
      if (unresolved > 0) toast(plural(unresolved, { one: "# member has no address", other: "# members have no address" }));
    } catch {
      toast(t`The members of ${name} could not be added. Try again.`);
    }
  };

  const choose = (option: AddressOption) => {
    setInput("");
    if (option.isGroup) void addGroup(option, value);
    else onChange(dedupeAddresses([...value, recipient(option)]));
  };

  const forget = async (option: AddressOption) => {
    setOptions((current) => current.filter((candidate) => optionKey(candidate) !== optionKey(option)));
    try {
      await book.forget(option);
      const address = option.email;
      toast(t`${address} removed from suggestions`);
    } catch {
      toast(t`The suggestion could not be removed. Try again.`);
    }
  };

  const invalidCount = value.filter((address) => !address.valid).length;
  const shown = input.trim() ? options : [];

  return (
    <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1, px: 2, minHeight: 44, borderBottom: 1, borderColor: "divider" }}>
      <Typography id={labelId} component="label" variant="body2" color="text.secondary" sx={{ pt: 1.4, minWidth: 40, flexShrink: 0 }}>
        {label}
      </Typography>
      <Autocomplete<Recipient | AddressOption, true, false, true>
        multiple
        freeSolo
        filterSelectedOptions
        autoHighlight
        sx={{ flex: 1, minWidth: 0 }}
        options={shown}
        filterOptions={(all) => all}
        value={value}
        inputValue={input}
        getOptionLabel={(option) => (typeof option === "string" ? option : option.email ? formatAddress(option) : (option.name ?? ""))}
        getOptionKey={(option) => (typeof option === "string" ? option : optionKey(option))}
        isOptionEqualToValue={(option, selected) => typeof option !== "string" && typeof selected !== "string" && !("isGroup" in option && option.isGroup) && option.email.toLowerCase() === selected.email.toLowerCase()}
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
          const groups = next.filter((item): item is AddressOption => typeof item !== "string" && Boolean((item as AddressOption).isGroup));
          const list = next.flatMap((item) => (typeof item === "string" ? parseAddresses(item) : (item as AddressOption).isGroup ? [] : ["valid" in item ? (item as Recipient) : recipient(item)]));
          const base = dedupeAddresses(list);
          setInput("");
          if (groups.length > 0) void addGroup(groups[0]!, base);
          else onChange(base);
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
          const item: AddressOption = typeof option === "string" ? { name: null, email: option } : option;
          return <SuggestionOption key={optionKey(item)} option={item} props={props as HTMLAttributes<HTMLLIElement> & { key?: string }} onForget={book.canForget(item) ? () => void forget(item) : undefined} />;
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
                  const suggestion = active ? shown[Number(active[1])] : undefined;
                  const mui = event as KeyboardEvent<HTMLInputElement> & { defaultMuiPrevented?: boolean };
                  if (event.key === "Delete" && event.shiftKey && suggestion && book.canForget(suggestion)) {
                    event.preventDefault();
                    mui.defaultMuiPrevented = true;
                    void forget(suggestion);
                    return;
                  }
                  if ((event.key === "Enter" || event.key === "Tab") && suggestion) {
                    if (event.key === "Enter" || suggestion.isGroup) event.preventDefault();
                    mui.defaultMuiPrevented = true;
                    choose(suggestion);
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
