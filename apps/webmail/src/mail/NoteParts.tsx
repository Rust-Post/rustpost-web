import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import Link from "@mui/material/Link";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { AssistantNote, Id, NoteKind } from "@rustpost/jmap-client";
import { useId, useState } from "react";
import { intlLocale, useLocale } from "../i18n/i18n.tsx";
import { listDate } from "./format.ts";
import { NOTE_KIND_LABELS } from "./noteLabels.ts";
import { noteTitle, type LinkedEmail } from "./notes.ts";

/** Opens a message a note links to, in its folder. */
export type OpenLinked = (id: Id, mailboxIds: Record<Id, true>) => void;

/** The kind of a note, as a small chip (rows, banner, card). */
export function NoteKindChip({ kind }: { kind: NoteKind }) {
  const { i18n } = useLingui();
  const c = useTheme().m3;
  return (
    <Chip
      size="small"
      label={i18n._(NOTE_KIND_LABELS[kind])}
      sx={{ height: 18, fontSize: 11, fontWeight: 700, flexShrink: 0, backgroundColor: c.tertiaryContainer, color: c.onTertiaryContainer, "& .MuiChip-label": { px: 0.75 } }}
    />
  );
}

/**
 * Above a note: who wrote it (an assistant, not a person) and the messages it
 * is based on, each a link to the message.
 */
export function NoteBanner({ note, sources, onOpenLinked }: { note: AssistantNote; sources: LinkedEmail[]; onOpenLinked?: OpenLinked }) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const c = useTheme().m3;
  const listId = useId();
  const [open, setOpen] = useState(false);
  const name = note.clientName;
  const count = sources.length;
  return (
    <Box
      role="note"
      aria-label={t`Written by ${name}`}
      sx={{ mx: { xs: 2, md: 3 }, mt: 1.5, p: 1.5, borderRadius: 3, backgroundColor: c.surfaceContainerLow, border: `1px solid ${c.outlineVariant}`, display: "flex", flexDirection: "column", gap: 0.75 }}
    >
      <Box sx={{ display: "flex", gap: 1.25, alignItems: "flex-start" }}>
        <AutoAwesomeOutlinedIcon aria-hidden fontSize="small" sx={{ color: c.tertiary, mt: "2px" }} />
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography sx={{ fontWeight: 700, fontSize: 14 }}>
            <Trans>
              Written by <bdi>{name}</bdi>
            </Trans>
          </Typography>
          <Typography variant="body2" color="text.secondary">
            <Trans>An AI assistant wrote this note for you. Check what matters before you rely on it.</Trans>
          </Typography>
        </Box>
        <NoteKindChip kind={note.kind} />
      </Box>
      {count > 0 && (
        <Box sx={{ paddingInlineStart: 4.25 }}>
          <Button
            size="small"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen((value) => !value)}
            endIcon={open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
            sx={{ px: 0.75, minWidth: 0, textTransform: "none" }}
          >
            {plural(count, { one: "Based on # message", other: "Based on # messages" })}
          </Button>
          <Box component="ul" id={listId} hidden={!open} aria-label={t`Messages this note is based on`} sx={{ listStyle: "none", m: 0, p: 0, display: open ? "flex" : "none", flexDirection: "column", gap: 0.25 }}>
            {sources.map((source) => {
              const subject = source.subject?.trim() || t`(no subject)`;
              return (
                <Box component="li" key={source.id} sx={{ display: "flex", gap: 1, alignItems: "baseline", minWidth: 0 }}>
                  <Link component="button" type="button" variant="body2" dir="auto" onClick={() => onOpenLinked?.(source.id, source.mailboxIds)} sx={{ textAlign: "start", overflowWrap: "anywhere" }}>
                    {subject}
                  </Link>
                  <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
                    {listDate(source.receivedAt, intlLocale(locale))}
                  </Typography>
                </Box>
              );
            })}
          </Box>
        </Box>
      )}
    </Box>
  );
}

/** Above a message that notes are about: the newest of them, collapsed to its first lines, with a link to it. */
export function AboutNoteCard({ note, email, onOpenLinked }: { note: AssistantNote; email: LinkedEmail; onOpenLinked?: OpenLinked }) {
  const { t } = useLingui();
  const c = useTheme().m3;
  const name = note.clientName;
  const title = noteTitle(email.subject, note.kind) || t`(no subject)`;
  return (
    <Box
      component="aside"
      aria-label={t`Note from ${name}`}
      sx={{ mx: { xs: 2, md: 3 }, mt: 1.5, p: 1.5, borderRadius: 3, backgroundColor: c.surfaceContainerLow, border: `1px solid ${c.outlineVariant}`, display: "flex", gap: 1.25, alignItems: "flex-start" }}
    >
      <AutoAwesomeOutlinedIcon aria-hidden fontSize="small" sx={{ color: c.tertiary, mt: "2px" }} />
      <Box sx={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: 0.25 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
          <NoteKindChip kind={note.kind} />
          <Typography variant="body2" color="text.secondary" noWrap>
            <bdi>{name}</bdi>
          </Typography>
        </Box>
        <Typography dir="auto" sx={{ fontWeight: 700, fontSize: 14, overflowWrap: "anywhere" }}>
          {title}
        </Typography>
        {email.preview && (
          <Typography
            variant="body2"
            color="text.secondary"
            dir="auto"
            sx={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", overflowWrap: "anywhere" }}
          >
            {email.preview}
          </Typography>
        )}
        <Box>
          <Link component="button" type="button" variant="body2" onClick={() => onOpenLinked?.(email.id, email.mailboxIds)} sx={{ fontWeight: 600 }}>
            <Trans>Open note</Trans>
          </Link>
        </Box>
      </Box>
    </Box>
  );
}
