import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import FlagIcon from "@mui/icons-material/Flag";
import LibraryAddCheckOutlinedIcon from "@mui/icons-material/LibraryAddCheckOutlined";
import MailOutlineIcon from "@mui/icons-material/MailOutlined";
import ReplyAllOutlinedIcon from "@mui/icons-material/ReplyAllOutlined";
import ReplyOutlinedIcon from "@mui/icons-material/ReplyOutlined";
import ShortcutOutlinedIcon from "@mui/icons-material/ShortcutOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import IconButton from "@mui/material/IconButton";
import Skeleton from "@mui/material/Skeleton";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { Email, EmailAddress, EmailBodyPart, MailboxRole } from "@rustpost/jmap-client";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useCompose } from "../compose/context.ts";
import { intlLocale, useLocale } from "../i18n/i18n.tsx";
import { Mark } from "../brand/Mark.tsx";
import { ProtectedBody } from "../crypto/reading/ProtectedBody.tsx";
import { SignerBadge } from "../crypto/reading/SignerBadge.tsx";
import { RAW_MESSAGE } from "../crypto/shortcuts.ts";
import { useDecryptedSubject } from "../crypto/reading/useDecrypted.ts";
import { stripCid } from "../sanitize/css.ts";
import { AddressChip } from "./AddressChip.tsx";
import { categoriesOf } from "./categories.ts";
import { CategoryChip } from "./CategoryChip.tsx";
import { Attachments } from "./Attachments.tsx";
import { hasInvitation, InvitationBanner } from "./InvitationBanner.tsx";
import { displayName, fullDate, listDate } from "./format.ts";
import { MessageBody } from "./MessageBody.tsx";
import { AboutNoteCard, NoteBanner, type OpenLinked } from "./NoteParts.tsx";
import { useNoteContext } from "./noteContext.ts";
import { fromAssistant, noteTitle } from "./notes.ts";
import { SenderAvatar } from "./SenderAvatar.tsx";
import { useMailState, type MailStore } from "./store.ts";

function AddressList({ label, addresses }: { label: string; addresses: EmailAddress[] | null }) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  if (!addresses || addresses.length === 0) return null;
  const shown = expanded ? addresses : addresses.slice(0, 3);
  const hidden = addresses.length - shown.length;
  return (
    <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
      <Box component="span" sx={{ fontWeight: 600, marginInlineEnd: 0.5 }}>
        {label}
      </Box>
      {shown.map((address, index) => (
        <Fragment key={`${address.email}-${index}`}>
          <AddressChip address={address} />
          {index < shown.length - 1 ? ", " : ""}
        </Fragment>
      ))}
      {hidden > 0 && (
        <Button size="small" onClick={() => setExpanded(true)} sx={{ minWidth: 0, py: 0, px: 0.75, ml: 0.5, verticalAlign: "baseline" }}>
          {t`+${hidden} more`}
        </Button>
      )}
    </Typography>
  );
}

export function EmptyReadingPane() {
  const c = useTheme().m3;
  return (
    <Box sx={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, p: 4, textAlign: "center" }}>
      <Box sx={{ opacity: 0.9, filter: "grayscale(0.2)", position: "relative" }}>
        <Box sx={{ width: 96, height: 96, borderRadius: 999, backgroundColor: c.surfaceContainerHigh, display: "grid", placeItems: "center" }}>
          <MailOutlineIcon sx={{ fontSize: 44, color: c.onSurfaceVariant }} />
        </Box>
        <Box sx={{ position: "absolute", insetInlineEnd: -6, bottom: -6 }}>
          <Mark size={36} />
        </Box>
      </Box>
      <Typography variant="subtitle1">
        <Trans>Select a message to read it</Trans>
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 300 }}>
        <Trans>
          Tip: press <kbd>j</kbd> and <kbd>k</kbd> to move between messages, and <kbd>?</kbd> for all shortcuts.
        </Trans>
      </Typography>
    </Box>
  );
}

/** Shown instead of a message when several are selected. */
export function BulkPane({ count, onClear }: { count: number; onClear: () => void }) {
  const c = useTheme().m3;
  return (
    <Box role="status" sx={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, p: 4, textAlign: "center" }}>
      <Box sx={{ width: 96, height: 96, borderRadius: 999, backgroundColor: c.secondaryContainer, display: "grid", placeItems: "center" }}>
        <LibraryAddCheckOutlinedIcon sx={{ fontSize: 44, color: c.onSecondaryContainer }} />
      </Box>
      <Typography variant="subtitle1">{plural(count, { one: "# message selected", other: "# messages selected" })}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 320 }}>
        <Trans>Use the commands above, drag the messages to a folder, or right-click for more.</Trans>
      </Typography>
      <Button onClick={onClear}>
        <Trans>Clear selection</Trans>
      </Button>
    </Box>
  );
}

/** `note`: an assistant's note, whose sender takes no replies (it is `.invalid`); it can still be forwarded. */
function ReplyButtons({ email, role, note = false }: { email: Email; role: MailboxRole | null; note?: boolean }) {
  const { t } = useLingui();
  const theme = useTheme();
  const compose = useCompose();
  const mirror = theme.direction === "rtl" ? { transform: "scaleX(-1)" } : undefined;
  if (role === "drafts" || email.keywords.$draft) {
    return (
      <Button variant="outlined" size="small" startIcon={<EditOutlinedIcon />} onClick={() => compose.editDraft(email.id)}>
        {t`Edit draft`}
      </Button>
    );
  }
  return (
    <Box sx={{ display: "flex", gap: 0.25 }}>
      {!note && (
        <>
          <Tooltip title={t`Reply`}>
            <IconButton size="small" aria-label={t`Reply`} onClick={() => compose.reply(email.id, false)}>
              <ReplyOutlinedIcon fontSize="small" sx={mirror} />
            </IconButton>
          </Tooltip>
          <Tooltip title={t`Reply all`}>
            <IconButton size="small" aria-label={t`Reply all`} onClick={() => compose.reply(email.id, true)}>
              <ReplyAllOutlinedIcon fontSize="small" sx={mirror} />
            </IconButton>
          </Tooltip>
        </>
      )}
      <Tooltip title={t`Forward`}>
        <IconButton size="small" aria-label={t`Forward`} onClick={() => compose.forward(email.id)}>
          <ShortcutOutlinedIcon fontSize="small" sx={mirror} />
        </IconButton>
      </Tooltip>
    </Box>
  );
}

/** Sender, recipients, date, attachments and body of one message. */
function MessageView({
  store,
  email,
  role,
  collapsible,
  defaultOpen = true,
  note = false,
}: {
  store: MailStore;
  email: Email;
  role: MailboxRole | null;
  collapsible?: boolean;
  defaultOpen?: boolean;
  note?: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const c = useTheme().m3;
  const [usedCids, setUsedCids] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState(defaultOpen);
  const urlFor = useCallback(
    (part: EmailBodyPart) => (part.blobId ? store.downloadUrl(part.blobId, part.name, part.type) : null),
    [store],
  );
  const from = email.from?.[0];
  // Protected messages show their attachments from the decrypted or verified content.
  const attachments = email.security ? [] : email.attachments.filter(
    (part) => !(part.cid && part.disposition !== "attachment" && usedCids.has(stripCid(part.cid).toLowerCase())),
  );
  const date = fullDate(email.receivedAt, intlLocale(locale));

  if (collapsible && !open) {
    return (
      <ButtonBase
        onClick={() => setOpen(true)}
        aria-expanded={false}
        aria-label={t`Show message from ${displayName(from)}, ${date}`}
        sx={{ display: "flex", width: "100%", justifyContent: "flex-start", gap: 1.5, px: { xs: 2, md: 3 }, py: 1.5, borderTop: `1px solid ${c.outlineVariant}`, textAlign: "start" }}
      >
        <SenderAvatar address={from} size={32} />
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography noWrap sx={{ fontWeight: 600, fontSize: 14 }}>
            {displayName(from) || t`(unknown sender)`}
          </Typography>
          <Typography noWrap variant="body2" color="text.secondary">
            {email.preview}
          </Typography>
        </Box>
        <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
          {listDate(email.receivedAt, intlLocale(locale))}
        </Typography>
      </ButtonBase>
    );
  }

  return (
    <Box sx={{ display: "flex", flexDirection: "column", flex: collapsible ? "none" : 1, minHeight: collapsible ? 420 : 0, borderTop: collapsible ? `1px solid ${c.outlineVariant}` : undefined }}>
      <Box sx={{ px: { xs: 2, md: 3 }, pt: 2, pb: 2, flexShrink: 0 }}>
        <Box sx={{ display: "flex", gap: 1.5, alignItems: "flex-start" }}>
          <SenderAvatar address={from} size={40} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", columnGap: 1 }}>
              <Typography component="div" sx={{ fontWeight: 700 }} dir="auto">
                {from ? <AddressChip address={from} strong adornment={email.security ? <SignerBadge emailId={email.id} /> : undefined} /> : t`(unknown sender)`}
              </Typography>
              {from?.name && (
                <Typography variant="body2" color="text.secondary" dir="ltr" sx={{ overflowWrap: "anywhere" }}>
                  {`<${from.email}>`}
                </Typography>
              )}
            </Box>
            <AddressList label={t`To:`} addresses={email.to} />
            <AddressList label={t`Cc:`} addresses={email.cc} />
            <Typography variant="body2" color="text.secondary" sx={{ display: { xs: "block", sm: "none" }, mt: 0.5 }}>
              {date}
            </Typography>
          </Box>
          <Box sx={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 0.5, flexShrink: 0 }}>
            <Typography variant="body2" color="text.secondary" sx={{ display: { xs: "none", sm: "block" }, textAlign: "end", maxWidth: 220 }}>
              {date}
            </Typography>
            <ReplyButtons email={email} role={role} note={note} />
          </Box>
        </Box>
        {attachments.length > 0 && (
          <Box sx={{ mt: 2 }}>
            <Attachments parts={attachments} urlFor={urlFor} />
          </Box>
        )}
      </Box>
      {email.security ? (
        <ProtectedBody email={email} rawUrl={store.downloadUrl(email.blobId, RAW_MESSAGE.name, RAW_MESSAGE.type)} fallback={<MessageBody email={email} urlFor={urlFor} onUsedCids={setUsedCids} />} />
      ) : (
        <>
          {hasInvitation(email) && <InvitationBanner email={email} role={role} />}
          <MessageBody email={email} urlFor={urlFor} onUsedCids={setUsedCids} />
        </>
      )}
    </Box>
  );
}

function LoadingMessage() {
  const { t } = useLingui();
  return (
    <Box role="status" aria-label={t`Loading message`} sx={{ flex: 1, p: 3 }}>
      <Skeleton variant="text" width="60%" height={36} />
      <Box sx={{ display: "flex", gap: 1.5, alignItems: "center", my: 2 }}>
        <Skeleton variant="circular" width={40} height={40} />
        <Box sx={{ flex: 1 }}>
          <Skeleton variant="text" width="40%" />
          <Skeleton variant="text" width="25%" />
        </Box>
      </Box>
      <Skeleton variant="rounded" height={240} />
    </Box>
  );
}

export function ReadingPane({
  store,
  id,
  conversation = false,
  onOpenLinked,
  focusId = null,
  onFocused,
}: {
  store: MailStore;
  id: string;
  conversation?: boolean;
  onOpenLinked?: OpenLinked;
  /** The message a link opened: the pane takes the focus, which the link had, once it shows it, if nothing else took it. */
  focusId?: string | null;
  onFocused?: () => void;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const entry = useMailState(store, (state) => state.messages[id]);
  const listEmail = useMailState(store, (state) => state.emails[id]);
  const role = useMailState(store, (state) => state.mailboxes.find((mailbox) => mailbox.id === state.mailboxId)?.role ?? null);
  const threadId = listEmail?.threadId ?? entry?.email?.threadId;
  const threadIds = useMailState(store, (state) => (threadId ? state.threads[threadId] : undefined));
  const messages = useMailState(store, (state) => state.messages);
  const maySetKeywords = useMailState(store, (state) => state.mailboxes.find((mailbox) => mailbox.id === state.mailboxId)?.myRights.maySetKeywords ?? true);

  useEffect(() => {
    void store.loadMessage(id);
  }, [store, id]);

  useEffect(() => {
    if (conversation && threadId) void store.loadThread(threadId);
  }, [store, conversation, threadId]);

  // The note banner or the card of a note about this message: one request, which the message does not wait for.
  const context = useNoteContext(store.noteContext, id);
  const listNote = useMailState(store, (state) => state.notes[id]);

  const email = entry?.email;
  const article = useRef<HTMLElement>(null);
  const takesFocus = focusId === id && Boolean(email);
  useEffect(() => {
    if (!takesFocus) return;
    // The link went with the pane that showed it; whatever has the focus now, the user put it there.
    if (document.activeElement === null || document.activeElement === document.body) article.current?.focus({ preventScroll: true });
    onFocused?.();
  }, [takesFocus, onFocused]);
  const decryptedSubject = useDecryptedSubject(id);
  if (!email) {
    if (entry?.status === "error") {
      return (
        <Box sx={{ flex: 1, display: "grid", placeItems: "center", p: 4 }}>
          <Typography color="text.secondary">
            <Trans>This message could not be opened.</Trans>
          </Typography>
        </Box>
      );
    }
    return <LoadingMessage />;
  }

  const keywords = listEmail?.keywords ?? email.keywords;
  const categories = categoriesOf(keywords);
  const note = context?.note ?? listNote ?? null;
  const subject = decryptedSubject?.trim() || (note ? noteTitle(email.subject, note.kind) : email.subject?.trim()) || t`(no subject)`;
  // Conversation view only changes anything for threads with several messages.
  const thread = conversation && threadIds && threadIds.length > 1 ? threadIds.map((emailId) => messages[emailId]?.email).filter((item): item is Email => Boolean(item)) : null;

  return (
    <Box
      component="article"
      ref={article}
      tabIndex={-1}
      aria-label={subject}
      sx={{ flex: 1, minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column", overflowY: "auto", "&:focus": { outline: "none" } }}
    >
      <Box sx={{ px: { xs: 2, md: 3 }, pt: 2.5, flexShrink: 0 }}>
        <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1 }}>
          <Typography variant="h3" component="h2" dir="auto" sx={{ flex: 1, overflowWrap: "anywhere", textAlign: "start" }}>
            {subject}
          </Typography>
          {thread && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75, flexShrink: 0 }}>
              {plural(thread.length, { one: "# message", other: "# messages" })}
            </Typography>
          )}
          {keywords.$flagged && (
            <Tooltip title={t`Flagged`}>
              <FlagIcon aria-label={t`Flagged`} sx={{ color: c.error, mt: 0.5 }} />
            </Tooltip>
          )}
        </Box>
        {categories.length > 0 && (
          <Box component="ul" aria-label={t`Categories`} sx={{ listStyle: "none", m: 0, p: 0, mt: 1, display: "flex", flexWrap: "wrap", gap: 0.75 }}>
            {categories.map((entry) => (
              <li key={entry.category.id}>
                <CategoryChip
                  size="medium"
                  category={entry.category}
                  onRemove={
                    maySetKeywords
                      ? () => {
                          // The button goes with the chip: the focus stays in the message.
                          article.current?.focus({ preventScroll: true });
                          void store.setKeyword([id], entry.keywords, false);
                        }
                      : undefined
                  }
                />
              </li>
            ))}
          </Box>
        )}
      </Box>
      {note && <NoteBanner note={note} sources={context?.note ? context.sources : []} onOpenLinked={onOpenLinked} />}
      {context?.about && <AboutNoteCard note={context.about.note} email={context.about.email} onOpenLinked={onOpenLinked} />}
      {thread ? (
        thread.map((item, index) => (
          <MessageView key={item.id} store={store} email={item} role={role} collapsible defaultOpen={item.id === id || index === thread.length - 1} note={(item.id === id && note !== null) || fromAssistant(item)} />
        ))
      ) : (
        <MessageView store={store} email={email} role={role} note={note !== null || fromAssistant(email)} />
      )}
    </Box>
  );
}
