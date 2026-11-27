import { Trans, useLingui } from "@lingui/react/macro";
import SearchIcon from "@mui/icons-material/Search";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import InputAdornment from "@mui/material/InputAdornment";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { Id, Mailbox } from "@rustmail/jmap-client";
import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useLocale } from "../i18n/i18n.tsx";
import { folderIcon, folderPath, folderTree, visibleFolders } from "./folders.tsx";

export interface MoveDialogProps {
  open: boolean;
  title: string;
  mailboxes: Mailbox[];
  folderName: (mailbox: Mailbox) => string;
  /** Folders that cannot be picked (the current folder, or a folder and its subfolders). */
  disabledIds: ReadonlySet<Id>;
  /** Offer "top level" as a destination (moving folders). */
  allowRoot?: boolean;
  confirmLabel: string;
  onClose: () => void;
  onPick: (mailboxId: Id | null) => void;
}

const ROOT = "__root__";

/** A folder picker with a search box, for "Move to…" and "Move folder…". */
export function MoveDialog({ open, title, mailboxes, folderName, disabledIds, allowRoot, confirmLabel, onClose, onPick }: MoveDialogProps) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const fullScreen = useMediaQuery(theme.breakpoints.down("sm"));
  const { locale } = useLocale();
  const titleId = useId();
  const listId = useId();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);

  const rows = useMemo(() => {
    const all = visibleFolders(folderTree(mailboxes, locale), new Set());
    const needle = query.trim().toLocaleLowerCase(locale);
    const matches = needle
      ? all.filter(({ mailbox }) => folderName(mailbox).toLocaleLowerCase(locale).includes(needle) || mailbox.name.toLocaleLowerCase(locale).includes(needle))
      : all;
    return matches.map(({ mailbox, depth }) => ({
      id: mailbox.id,
      mailbox,
      depth: needle ? 0 : depth,
      label: folderName(mailbox),
      path: needle ? folderPath(mailboxes, mailbox.id, folderName).slice(0, -1).join(" / ") : "",
      disabled: disabledIds.has(mailbox.id),
    }));
  }, [mailboxes, locale, query, folderName, disabledIds]);

  const options = [...(allowRoot && !query.trim() ? [{ id: ROOT, label: t`Top level (no parent folder)`, depth: 0, path: "", disabled: false, mailbox: null }] : []), ...rows];
  const enabled = options.filter((option) => !option.disabled);
  const current = picked && enabled.some((option) => option.id === picked) ? picked : (enabled[0]?.id ?? null);

  const choose = (id: string | null) => {
    if (!id) return;
    onPick(id === ROOT ? null : id);
    setQuery("");
    setPicked(null);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const index = enabled.findIndex((option) => option.id === current);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = enabled[Math.max(0, Math.min(enabled.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))];
      if (next) {
        setPicked(next.id);
        list.current?.querySelector(`[data-option-id="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: "nearest" });
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(current);
    }
  };

  const close = () => {
    setQuery("");
    setPicked(null);
    onClose();
  };

  return (
    <Dialog open={open} onClose={close} aria-labelledby={titleId} fullWidth maxWidth="xs" fullScreen={fullScreen}>
      <DialogTitle id={titleId}>{title}</DialogTitle>
      <DialogContent sx={{ pb: 0 }}>
        <TextField
          autoFocus
          fullWidth
          size="small"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t`Search folders`}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            },
            htmlInput: {
              "aria-label": t`Search folders`,
              role: "combobox",
              "aria-controls": listId,
              "aria-expanded": true,
              "aria-activedescendant": current ? `${listId}-${current}` : undefined,
            },
          }}
          sx={{ mb: 1.5 }}
        />
        <Box
          component="ul"
          ref={list}
          id={listId}
          role="listbox"
          aria-label={t`Folders`}
          sx={{ listStyle: "none", m: 0, p: 0, maxHeight: fullScreen ? "none" : 360, overflowY: "auto" }}
        >
          {options.length === 0 && (
            <Typography component="li" color="text.secondary" sx={{ py: 2, textAlign: "center" }}>
              <Trans>No folders match.</Trans>
            </Typography>
          )}
          {options.map((option) => {
            const Icon = option.mailbox ? folderIcon(option.mailbox) : null;
            const active = option.id === current;
            return (
              <Box
                component="li"
                key={option.id}
                id={`${listId}-${option.id}`}
                data-option-id={option.id}
                role="option"
                aria-selected={active}
                aria-disabled={option.disabled || undefined}
                onClick={() => !option.disabled && setPicked(option.id)}
                onDoubleClick={() => !option.disabled && choose(option.id)}
                sx={{
                  display: "flex",
                  alignItems: "center",
                  gap: 1.25,
                  minHeight: 40,
                  borderRadius: 2,
                  px: 1.5,
                  paddingInlineStart: 1.5 + option.depth * 2.25,
                  cursor: option.disabled ? "default" : "pointer",
                  color: option.disabled ? "text.disabled" : active ? c.onSecondaryContainer : c.onSurface,
                  backgroundColor: active ? c.secondaryContainer : "transparent",
                  "&:hover": option.disabled ? undefined : { backgroundColor: active ? c.secondaryContainer : alpha(c.onSurface, 0.06) },
                }}
              >
                {Icon && <Icon fontSize="small" sx={{ flexShrink: 0 }} />}
                <Box sx={{ minWidth: 0 }}>
                  <Typography noWrap sx={{ fontSize: 14, fontWeight: active ? 700 : 500 }}>
                    {option.label}
                  </Typography>
                  {option.path && (
                    <Typography noWrap variant="caption" color="text.secondary" component="div">
                      {option.path}
                    </Typography>
                  )}
                </Box>
              </Box>
            );
          })}
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 2 }}>
        <Button onClick={close}>{t`Cancel`}</Button>
        <Button variant="contained" disabled={!current} onClick={() => choose(current)}>
          {confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
