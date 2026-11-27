import { useLingui } from "@lingui/react/macro";
import AttachFileIcon from "@mui/icons-material/AttachFile";
import FlagIcon from "@mui/icons-material/Flag";
import OutlinedFlagIcon from "@mui/icons-material/OutlinedFlag";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import type { MailboxRole } from "@rustmail/jmap-client";
import { memo } from "react";
import { displayName, listDate } from "./format.ts";
import { SenderAvatar } from "./SenderAvatar.tsx";
import type { ListEmail } from "./store.ts";

export const ROW_HEIGHT = { comfortable: 84, compact: 52 } as const;

interface Props {
  email: ListEmail;
  optionId: string;
  index: number;
  count: number;
  selected: boolean;
  role: MailboxRole | null;
  locale: string;
  onSelect: (id: string) => void;
  onToggleFlag: (id: string) => void;
}

export const MessageRow = memo(function MessageRow({ email, optionId, index, count, selected, role, locale, onSelect, onToggleFlag }: Props) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const compact = theme.density === "compact";
  const unread = !email.keywords.$seen;
  const flagged = Boolean(email.keywords.$flagged);
  const draft = role === "drafts";
  const showRecipients = role === "sent" || draft;
  const people = showRecipients ? (email.to ?? []) : (email.from ?? []);
  const who = people.map(displayName).join(", ") || (showRecipients ? t`(no recipients)` : t`(unknown sender)`);
  const subject = email.subject?.trim() || t`(no subject)`;
  const date = listDate(email.receivedAt, locale);
  const label = [unread ? t`Unread` : null, flagged ? t`Flagged` : null, who, subject, date, email.hasAttachment ? t`Has attachments` : null]
    .filter(Boolean)
    .join(", ");

  const flagButton = (
    <IconButton
      className="row-flag"
      size="small"
      tabIndex={-1}
      aria-label={flagged ? t`Unflag` : t`Flag`}
      onClick={(event) => {
        event.stopPropagation();
        onToggleFlag(email.id);
      }}
      sx={{ p: 0.25, color: flagged ? c.error : c.onSurfaceVariant, opacity: flagged ? 1 : 0, "&:focus-visible": { opacity: 1 } }}
    >
      {flagged ? <FlagIcon sx={{ fontSize: 18 }} /> : <OutlinedFlagIcon sx={{ fontSize: 18 }} />}
    </IconButton>
  );

  return (
    <Box
      id={optionId}
      role="option"
      aria-selected={selected}
      aria-setsize={count}
      aria-posinset={index + 1}
      aria-label={label}
      onClick={() => onSelect(email.id)}
      sx={{
        position: "relative",
        display: "flex",
        alignItems: compact ? "center" : "flex-start",
        gap: 1.5,
        height: compact ? ROW_HEIGHT.compact : ROW_HEIGHT.comfortable,
        px: 1.5,
        py: compact ? 0.75 : 1.25,
        mx: 1,
        borderRadius: 3,
        cursor: "pointer",
        userSelect: "none",
        backgroundColor: selected ? c.secondaryContainer : "transparent",
        color: selected ? c.onSecondaryContainer : c.onSurface,
        "&:hover": { backgroundColor: selected ? c.secondaryContainer : alpha(c.onSurface, 0.06) },
        "&:hover .row-flag": { opacity: 1 },
        "[role=listbox]:focus-visible &[aria-selected=true]": { outline: `2px solid ${c.primary}`, outlineOffset: -2 },
        "&::before": unread
          ? { content: '""', position: "absolute", insetInlineStart: 2, top: compact ? 14 : 16, bottom: compact ? 14 : 16, width: 3, borderRadius: 2, backgroundColor: c.primary }
          : undefined,
      }}
    >
      {!compact && <SenderAvatar address={people[0]} size={36} />}
      <Box sx={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: compact ? 0 : 0.25 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
          <Typography noWrap component="span" dir="auto" sx={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: unread ? 700 : 500, textAlign: "start" }}>
            {draft && (
              <Box component="span" sx={{ color: c.error, fontWeight: 700, marginInlineEnd: 0.75 }}>
                {t`[Draft]`}
              </Box>
            )}
            {who}
          </Typography>
          {email.hasAttachment && <AttachFileIcon aria-hidden sx={{ fontSize: 16, color: c.onSurfaceVariant, transform: "rotate(45deg)" }} />}
          {flagButton}
          <Typography component="span" sx={{ fontSize: 12, whiteSpace: "nowrap", fontWeight: unread ? 700 : 400, color: unread ? c.primary : c.onSurfaceVariant }}>
            {date}
          </Typography>
        </Box>
        <Typography noWrap component="span" dir="auto" sx={{ fontSize: 13.5, fontWeight: unread ? 600 : 400, textAlign: "start" }}>
          {subject}
          {compact && email.preview && (
            <Box component="span" sx={{ color: selected ? "inherit" : c.onSurfaceVariant, fontWeight: 400, opacity: selected ? 0.8 : 1 }}>
              {"  ·  "}
              {email.preview}
            </Box>
          )}
        </Typography>
        {!compact && (
          <Typography noWrap component="span" dir="auto" sx={{ fontSize: 13, color: selected ? "inherit" : c.onSurfaceVariant, opacity: selected ? 0.8 : 1, textAlign: "start" }}>
            {email.preview}
          </Typography>
        )}
      </Box>
    </Box>
  );
});
