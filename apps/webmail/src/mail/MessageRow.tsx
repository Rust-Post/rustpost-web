import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import AttachFileIcon from "@mui/icons-material/AttachFile";
import DrawOutlinedIcon from "@mui/icons-material/DrawOutlined";
import LockIcon from "@mui/icons-material/Lock";
import FlagIcon from "@mui/icons-material/Flag";
import OutlinedFlagIcon from "@mui/icons-material/OutlinedFlag";
import ReplyIcon from "@mui/icons-material/Reply";
import Box from "@mui/material/Box";
import Checkbox from "@mui/material/Checkbox";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import type { AssistantNote, MailboxRole } from "@rustpost/jmap-client";
import { memo, type DragEvent, type MouseEvent } from "react";
import { isObscuredSubject } from "../crypto/reading/cache.ts";
import { useDecryptedSubject } from "../crypto/reading/useDecrypted.ts";
import { categoriesOf } from "./categories.ts";
import { CategoryChip } from "./CategoryChip.tsx";
import { displayName, listDate } from "./format.ts";
import { NoteKindChip } from "./NoteParts.tsx";
import { NOTE_KIND_LABELS } from "./noteLabels.ts";
import { notePreview, noteTitle } from "./notes.ts";
import { SenderAvatar } from "./SenderAvatar.tsx";
import type { ListEmail } from "./store.ts";

export const ROW_HEIGHT = { comfortable: 84, compact: 52 } as const;

interface Props {
  email: ListEmail;
  /** In the notes folder, what the server records of the note: its kind shows as a chip and its author as the sender. */
  note?: AssistantNote;
  optionId: string;
  index: number;
  count: number;
  /** Part of the selection. */
  selected: boolean;
  /** Shown in the reading pane. */
  focused: boolean;
  /** Checkboxes always visible (checkbox mode or several rows selected). */
  checkboxes: boolean;
  /** Conversation view: how many messages the row stands for. */
  threadSize?: number;
  role: MailboxRole | null;
  locale: string;
  onRowClick: (id: string, event: MouseEvent) => void;
  onCheck: (id: string, event: MouseEvent) => void;
  onToggleFlag: (id: string) => void;
  onContextMenu: (id: string, event: MouseEvent) => void;
  onDragStart: (id: string, event: DragEvent) => void;
  onDragEnd: () => void;
}

export const MessageRow = memo(function MessageRow({
  email,
  note,
  optionId,
  index,
  count,
  selected,
  focused,
  checkboxes,
  threadSize = 1,
  role,
  locale,
  onRowClick,
  onCheck,
  onToggleFlag,
  onContextMenu,
  onDragStart,
  onDragEnd,
}: Props) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const compact = theme.density === "compact";
  const unread = !email.keywords.$seen;
  const flagged = Boolean(email.keywords.$flagged);
  const answered = Boolean(email.keywords.$answered);
  const draft = role === "drafts";
  const showRecipients = role === "sent" || draft;
  const people = showRecipients ? (email.to ?? []) : (email.from ?? []);
  const who = note?.clientName || people.map(displayName).join(", ") || (showRecipients ? t`(no recipients)` : t`(unknown sender)`);
  const encrypted = email.security === "pgp-encrypted" || email.security === "pgp-inline-encrypted" || email.security === "smime-encrypted";
  const signed = Boolean(email.security) && !encrypted;
  // After decryption in this tab, the real subject from the in-memory cache (crypto.md 7.3).
  const decrypted = useDecryptedSubject(email.id);
  const placeholder = encrypted && !decrypted && (isObscuredSubject(email.subject) || !email.subject?.trim());
  const subject = decrypted?.trim() || (placeholder ? t`Encrypted message` : (note ? noteTitle(email.subject, note.kind) : email.subject?.trim()) || t`(no subject)`);
  const preview = note ? notePreview(email.preview) : email.preview;
  const date = listDate(email.receivedAt, locale);
  const categories = categoriesOf(email.keywords);
  const categoryCount = categories.length;
  const names = categories.map((entry) => i18n._(entry.category.label)).join(", ");
  const label = [
    unread ? t`Unread` : null,
    flagged ? t`Flagged` : null,
    answered ? t`Replied` : null,
    who,
    threadSize > 1 ? t`${threadSize} messages` : null,
    note ? i18n._(NOTE_KIND_LABELS[note.kind]) : null,
    subject,
    categoryCount > 0 ? plural(categoryCount, { one: `Category: ${names}`, other: `Categories: ${names}` }) : null,
    date,
    email.hasAttachment ? t`Has attachments` : null,
    encrypted ? t`Encrypted` : signed ? t`Signed` : null,
  ]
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

  const checkbox = (
    <Checkbox
      className="row-check"
      size="small"
      tabIndex={-1}
      checked={selected}
      onClick={(event) => {
        event.stopPropagation();
        onCheck(email.id, event);
      }}
      slotProps={{ input: { "aria-label": t`Select message from ${who}` } }}
      sx={{ p: 0.5, m: compact ? 0 : "4px", color: c.onSurfaceVariant }}
    />
  );

  return (
    <Box
      id={optionId}
      role="option"
      aria-selected={selected}
      aria-current={focused && !selected ? true : undefined}
      aria-setsize={count}
      aria-posinset={index + 1}
      aria-label={label}
      draggable
      onDragStart={(event) => onDragStart(email.id, event)}
      onDragEnd={onDragEnd}
      onClick={(event) => onRowClick(email.id, event)}
      onContextMenu={(event) => onContextMenu(email.id, event)}
      data-email-id={email.id}
      sx={{
        position: "relative",
        display: "flex",
        alignItems: compact ? "center" : "flex-start",
        gap: compact ? 0.75 : 1.5,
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
        // The avatar turns into a checkbox on hover, or always in checkbox mode.
        "& .row-check": { display: checkboxes ? "inline-flex" : "none" },
        "& .row-avatar": { display: checkboxes ? "none" : "flex" },
        "&:hover .row-check": { display: "inline-flex" },
        "&:hover .row-avatar": { display: "none" },
        "[role=listbox]:focus-visible &[aria-selected=true]": { outline: `2px solid ${c.primary}`, outlineOffset: -2 },
        "&::before": unread
          ? { content: '""', position: "absolute", insetInlineStart: 2, top: compact ? 14 : 16, bottom: compact ? 14 : 16, width: 3, borderRadius: 2, backgroundColor: c.primary }
          : undefined,
      }}
    >
      {compact ? (
        checkbox
      ) : (
        <Box sx={{ width: 36, height: 36, flexShrink: 0, display: "grid", placeItems: "center" }}>
          <Box className="row-avatar">
            <SenderAvatar address={people[0]} size={36} />
          </Box>
          {checkbox}
        </Box>
      )}
      <Box sx={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: compact ? 0 : 0.25 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
          <Typography noWrap component="span" dir="auto" sx={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: unread ? 700 : 500, textAlign: "start" }}>
            {draft && (
              <Box component="span" sx={{ color: c.error, fontWeight: 700, marginInlineEnd: 0.75 }}>
                {t`[Draft]`}
              </Box>
            )}
            {who}
            {threadSize > 1 && (
              <Box component="span" aria-hidden sx={{ marginInlineStart: 0.75, color: c.onSurfaceVariant, fontWeight: 600, fontSize: 12 }}>
                {threadSize}
              </Box>
            )}
          </Typography>
          {answered && <ReplyIcon aria-hidden sx={{ fontSize: 16, color: c.onSurfaceVariant, transform: theme.direction === "rtl" ? "scaleX(-1)" : undefined }} />}
          {encrypted && <LockIcon aria-hidden sx={{ fontSize: 15, color: c.onSurfaceVariant }} />}
          {signed && <DrawOutlinedIcon aria-hidden sx={{ fontSize: 15, color: c.onSurfaceVariant }} />}
          {email.hasAttachment && <AttachFileIcon aria-hidden sx={{ fontSize: 16, color: c.onSurfaceVariant, transform: "rotate(45deg)" }} />}
          {flagButton}
          <Typography component="span" sx={{ fontSize: 12, whiteSpace: "nowrap", fontWeight: unread ? 700 : 400, color: unread ? c.primary : c.onSurfaceVariant }}>
            {date}
          </Typography>
        </Box>
        <Typography noWrap component="span" dir="auto" sx={{ fontSize: 13.5, fontWeight: unread ? 600 : 400, textAlign: "start", fontStyle: placeholder ? "italic" : undefined }}>
          {note && (
            <Box component="span" aria-hidden sx={{ marginInlineEnd: 0.75, verticalAlign: "1px" }}>
              <NoteKindChip kind={note.kind} />
            </Box>
          )}
          {categories.map((entry) => (
            <Box key={entry.category.id} component="span" aria-hidden sx={{ marginInlineEnd: 0.5, verticalAlign: "1px" }}>
              <CategoryChip category={entry.category} />
            </Box>
          ))}
          {subject}
          {compact && preview && (
            <Box component="span" sx={{ color: selected ? "inherit" : c.onSurfaceVariant, fontWeight: 400, opacity: selected ? 0.8 : 1 }}>
              {"  ·  "}
              {preview}
            </Box>
          )}
        </Typography>
        {!compact && (
          <Typography noWrap component="span" dir="auto" sx={{ fontSize: 13, color: selected ? "inherit" : c.onSurfaceVariant, opacity: selected ? 0.8 : 1, textAlign: "start" }}>
            {preview}
          </Typography>
        )}
      </Box>
    </Box>
  );
});
