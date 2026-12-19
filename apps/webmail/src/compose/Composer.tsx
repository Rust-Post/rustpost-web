import { useLingui } from "@lingui/react/macro";
import AttachFileIcon from "@mui/icons-material/AttachFile";
import CloseIcon from "@mui/icons-material/Close";
import CloseFullscreenIcon from "@mui/icons-material/CloseFullscreen";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import MinimizeIcon from "@mui/icons-material/Minimize";
import OpenInFullIcon from "@mui/icons-material/OpenInFull";
import SendIcon from "@mui/icons-material/Send";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import InputBase from "@mui/material/InputBase";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import type { Identity } from "@rustpost/jmap-client";
import type { Editor } from "@tiptap/core";
import { useEffect, useRef, useState, useSyncExternalStore, type DragEvent, type KeyboardEvent } from "react";
import { intlLocale, useLocale } from "../i18n/i18n.tsx";
import { fileSize } from "../mail/format.ts";
import { ConfirmDialog } from "../mail/Dialogs.tsx";
import { draftErrorMessage, sendErrorMessage, sendRequestErrorMessage } from "../mail/errors.ts";
import { useComposerSecurity } from "../crypto/compose/useComposerSecurity.tsx";
import { useToast } from "../shell/toasts.tsx";
import type { AddressBook, Recipient } from "./addresses.ts";
import { AttachmentList, type Sealed } from "./AttachmentList.tsx";
import type { DraftController, SendProblem } from "./draft.ts";
import { RichEditor } from "./Editor.tsx";
import { removeImage } from "./extensions.ts";
import { RecipientField } from "./RecipientField.tsx";
import { signatureBlock, swapSignature } from "./signature.ts";

export type ComposerMode = "docked" | "maximized" | "fullscreen";

export interface ComposerProps {
  /** Id of the title element, so a surrounding dialog can be named by it. */
  titleId: string;
  controller: DraftController;
  initialHtml: string;
  identities: Identity[];
  book: AddressBook;
  mode: ComposerMode;
  minimized: boolean;
  /** Where the cursor starts: the To field for new messages, the body for replies. */
  focus: "to" | "body";
  onToggleMinimized: () => void;
  onToggleMaximized: () => void;
  /** `settled`: when a discarded draft is gone, or could not be destroyed. */
  onClosed: (outcome: "saved" | "discarded" | "empty", settled?: Promise<unknown>) => void;
  /** `stays`: the composer stays open, with something that is not sent. */
  onSent: (stays: boolean) => void;
  /** Replying to or forwarding an encrypted message (Encrypt starts on, crypto.md 7.2). */
  repliesToEncrypted?: boolean;
}

/** What the body keeps, toolbar included, however many files are listed under it. */
const EDITOR_MIN_HEIGHT = 112;

/** One message being written: header fields, the editor, attachments and send. */
export function Composer({ titleId, controller, initialHtml, identities, book, mode, minimized, focus, onToggleMinimized, onToggleMaximized, onClosed, onSent, repliesToEncrypted = false }: ComposerProps) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const { locale } = useLocale();
  const toast = useToast();
  // Whether a problem would go unseen: the composer is folded, or shown by another instance (docked or in a dialog).
  const hidden = useRef(minimized);
  useEffect(() => {
    hidden.current = minimized;
    return () => {
      hidden.current = true;
    };
  }, [minimized]);
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const editorRef = useRef<Editor | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [showCc, setShowCc] = useState(state.cc.length > 0);
  const [showBcc, setShowBcc] = useState(state.bcc.length > 0);
  const [confirm, setConfirm] = useState<"discard" | "noSubject" | null>(null);
  const [dragging, setDragging] = useState(false);
  const busy = state.sending;
  const security = useComposerSecurity(controller, { narrow: mode === "fullscreen", repliesToEncrypted, onRetrySend: () => void send(true) });

  const title = state.subject.trim() || t`New message`;
  const recipients = (list: typeof state.to) => list as Recipient[];

  const problemText = (value: SendProblem): string => {
    switch (value) {
      case "noRecipients":
        return t`Add at least one recipient.`;
      case "invalidRecipients":
        return t`Some addresses are not valid. Correct or remove the ones in red.`;
      case "uploading":
        return t`Wait until the attachments finish uploading.`;
      case "attachmentFailed":
        // Refused as too large, adding them again brings the same answer.
        return controller.failedAsTooLarge()
          ? t`Some attachments or images are too large for the server. Remove them.`
          : t`Some attachments or images could not be uploaded. Remove them, or add them again.`;
      case "tooLarge": {
        // Signed or encrypted, the message is one upload: that limit is the one it passes.
        const sealed = controller.getState().protectedBytes;
        if (sealed !== null && (sealed > controller.maxUploadBytes || controller.getState().attachedBytes <= controller.maxAttachmentsBytes)) {
          const limit = fileSize(controller.maxUploadBytes, intlLocale(locale));
          return t`Signed or encrypted, the message would be larger than ${limit}. Remove some attachments or images.`;
        }
        const limit = fileSize(controller.maxAttachmentsBytes, intlLocale(locale));
        return t`Some attachments or images do not fit in the ${limit} limit per message. Remove some of them.`;
      }
      case "alreadySent":
        return t`This message was already sent, without your last changes. To send it again with them, press Send.`;
      case "noIdentity":
        return t`There is no address to send from.`;
      case "noDrafts":
        return t`The Drafts folder is missing, so the message can't be prepared.`;
    }
  };

  const problem = state.notice && "text" in state.notice ? state.notice : null;
  /** Says what went wrong in the composer, and in a toast when that would go unseen. */
  const say = (text: string, kind?: SendProblem) => {
    controller.setNotice({ text, kind });
    if (hidden.current) toast(text);
  };
  useEffect(() => {
    if (!state.notice || !("crypto" in state.notice)) return;
    controller.setNotice(null);
    security.handleProblem(state.notice.crypto);
  });
  // What an upload caused is over when the upload is.
  /** Signed or encrypted, the list counts the message built from the parts (rule 10). */
  const sealedAs = ({ protectedBytes, encrypt }: typeof state): Sealed => (protectedBytes === null ? null : { encrypt });
  const overtaken = problem?.kind === "uploading" || problem?.kind === "attachmentFailed" || problem?.kind === "tooLarge" ? controller.unfinished() !== problem.kind : false;
  useEffect(() => {
    // For good: the next upload does not bring it back.
    if (overtaken) controller.setNotice(null);
  }, [overtaken, controller]);

  const sayFailed = (failed: string[] | undefined) => {
    if (failed?.length) toast(t`The message was sent, but not to ${failed.join(", ")}.`);
  };

  const send = async (skipSubjectCheck = false) => {
    const check = controller.problem();
    // What is missing from the server is asked for again by `send`.
    if (check && check !== "noIdentity" && check !== "noDrafts") {
      say(problemText(check), check);
      return;
    }
    if (!skipSubjectCheck && !state.subject.trim()) {
      setConfirm("noSubject");
      return;
    }
    controller.setNotice(null);
    const outcome = await controller.send();
    if (outcome.ok) {
      sayFailed(outcome.failed);
      onSent(false);
    } else if ("crypto" in outcome) {
      controller.setNotice({ crypto: outcome.crypto });
    } else if ("problem" in outcome) {
      if (outcome.problem === "alreadySent") onSent(true);
      sayFailed(outcome.failed);
      say(problemText(outcome.problem), outcome.problem);
    } else if ("setError" in outcome) {
      say(i18n._(sendErrorMessage(outcome.setError)));
    } else {
      say(i18n._(sendRequestErrorMessage(outcome.error)));
    }
  };

  const close = async () => {
    const outcome = await controller.close();
    if ("failed" in outcome) sayFailed(outcome.failed);
    if (outcome.ok) {
      if (outcome.untold) onSent(false);
      // Sent meanwhile: `send` says so.
      else if (!outcome.sent) onClosed(controller.getState().draftId ? "saved" : "empty");
      return;
    }
    if ("setError" in outcome) say(i18n._(draftErrorMessage(outcome.setError)));
    else if (outcome.problem) {
      if (outcome.problem === "alreadySent") onSent(true);
      say(problemText(outcome.problem), outcome.problem);
    }
  };

  const removeAttachment = (key: string) => {
    const attachment = state.attachments.find((candidate) => candidate.key === key);
    // Its image leaves the body too: it would not go out.
    if (attachment?.inline && attachment.cid && editorRef.current) removeImage(editorRef.current, attachment.cid);
    controller.removeAttachment(key);
  };

  const discard = () => {
    setConfirm(null);
    const settled = controller.discard();
    settled.then(
      ({ sent, failed }) => {
        sayFailed(failed);
        toast(sent ? t`Message sent` : t`Draft discarded`);
        if (sent) onSent(true);
      },
      () => toast(t`The draft could not be deleted.`),
    );
    // At once: what is written from now on would go nowhere.
    onClosed("discarded", settled);
  };

  const addFiles = (files: File[]) => {
    if (files.length > 0) controller.addFiles(files.map((file) => ({ blob: file, name: file.name, type: file.type })));
  };

  const changeIdentity = (identityId: string) => {
    const previous = identities.find((identity) => identity.id === state.identityId);
    const next = identities.find((identity) => identity.id === identityId);
    controller.update({ identityId });
    const editor = editorRef.current;
    if (editor && next && previous !== next) swapSignature(editor, signatureBlock(next));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // A key pressed in one of its dialogs comes here too.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (security.onKeyDown(event)) return;
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (!event.repeat) void send();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void controller.save();
    }
  };

  const onDragOver = (event: DragEvent) => {
    if (Array.from(event.dataTransfer.types).includes("Files")) {
      event.preventDefault();
      setDragging(true);
    }
  };

  const onDrop = (event: DragEvent) => {
    setDragging(false);
    if (event.defaultPrevented) return; // The body took them.
    const files = Array.from(event.dataTransfer.files);
    if (files.length === 0) return;
    event.preventDefault();
    addFiles(files);
  };

  const savedText =
    state.saveStatus === "saving"
      ? t`Saving…`
      : state.saveStatus === "error" && state.saveError
        ? i18n._(draftErrorMessage(state.saveError))
        : state.saveStatus === "saved" && state.savedAt
          ? t`Draft saved at ${new Intl.DateTimeFormat(intlLocale(locale), { hour: "numeric", minute: "2-digit" }).format(state.savedAt)}`
          : state.saveStatus === "saved"
            ? t`Draft saved`
            : "";

  const ccToggles = (
    <>
      {!showCc && (
        <Button size="small" onClick={() => setShowCc(true)} sx={{ minWidth: 0, px: 1 }}>
          {t`Cc`}
        </Button>
      )}
      {!showBcc && (
        <Button size="small" onClick={() => setShowBcc(true)} sx={{ minWidth: 0, px: 1 }}>
          {t`Bcc`}
        </Button>
      )}
    </>
  );

  const header = (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 0.5,
        height: 48,
        paddingInlineStart: 2,
        paddingInlineEnd: 0.5,
        flexShrink: 0,
        backgroundColor: c.surfaceContainerHighest,
        cursor: mode === "docked" ? "pointer" : "default",
      }}
      onClick={(event) => {
        if (mode === "docked" && event.target === event.currentTarget) onToggleMinimized();
      }}
    >
      <Typography id={titleId} component="h2" noWrap sx={{ flex: 1, fontWeight: 700, fontSize: 14 }} dir="auto">
        {title}
      </Typography>
      {security.headerIndicator}
      {mode === "fullscreen" && security.toolbar}
      {mode !== "fullscreen" && (
        <Tooltip title={minimized ? t`Restore` : t`Minimize`}>
          <IconButton size="small" aria-label={minimized ? t`Restore` : t`Minimize`} aria-expanded={!minimized} onClick={onToggleMinimized}>
            <MinimizeIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      )}
      {mode !== "fullscreen" && (
        <Tooltip title={mode === "maximized" ? t`Dock` : t`Maximize`}>
          <IconButton size="small" aria-label={mode === "maximized" ? t`Dock` : t`Maximize`} onClick={onToggleMaximized}>
            {mode === "maximized" ? <CloseFullscreenIcon fontSize="small" /> : <OpenInFullIcon fontSize="small" />}
          </IconButton>
        </Tooltip>
      )}
      <Tooltip title={t`Save and close`}>
        <IconButton size="small" aria-label={t`Save and close`} onClick={() => void close()}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </Box>
  );

  return (
    <Box
      role={mode === "docked" ? "region" : undefined}
      aria-labelledby={titleId}
      data-composer=""
      onKeyDown={onKeyDown}
      onDragOver={onDragOver}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
      sx={{
        position: "relative",
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        backgroundColor: c.surfaceContainerLowest,
        color: c.onSurface,
      }}
    >
      {header}
      {!minimized && (
        <>
          {/* Between the title and Send, which stay in view: too short for the fields, the body and the files (a phone on its side), this part scrolls, and nothing is drawn over anything. */}
          <Box sx={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflowY: "auto" }}>
          {identities.length > 1 && (
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 2, minHeight: 44, borderBottom: 1, borderColor: "divider" }}>
              <Typography variant="body2" color="text.secondary" sx={{ minWidth: 40 }} id={`${titleId}-from`}>
                {t`From`}
              </Typography>
              <Select
                variant="standard"
                disableUnderline
                value={state.identityId ?? ""}
                onChange={(event) => changeIdentity(String(event.target.value))}
                labelId={`${titleId}-from`}
                sx={{ flex: 1, fontSize: 14 }}
              >
                {identities.map((identity) => (
                  <MenuItem key={identity.id} value={identity.id}>
                    {identity.name ? `${identity.name} <${identity.email}>` : identity.email}
                  </MenuItem>
                ))}
              </Select>
            </Box>
          )}
          <RecipientField
            label={t`To`}
            value={recipients(state.to)}
            onChange={(to) => controller.update({ to })}
            book={book}
            otherCount={state.cc.length + state.bcc.length}
            autoFocus={focus === "to"}
            end={ccToggles}
            chipStatus={security.chipStatus}
            chipStatusLabel={security.chipLabel}
          />
          {showCc && <RecipientField label={t`Cc`} value={recipients(state.cc)} onChange={(cc) => controller.update({ cc })} book={book} otherCount={state.to.length + state.bcc.length} chipStatus={security.chipStatus} chipStatusLabel={security.chipLabel} />}
          {showBcc && <RecipientField label={t`Bcc`} value={recipients(state.bcc)} onChange={(bcc) => controller.update({ bcc })} book={book} otherCount={state.to.length + state.cc.length} chipStatus={security.chipStatus} chipStatusLabel={security.chipLabel} />}
          <Box sx={{ display: "flex", alignItems: "center", px: 2, minHeight: 44, borderBottom: 1, borderColor: "divider" }}>
            <InputBase
              fullWidth
              value={state.subject}
              onChange={(event) => controller.update({ subject: event.target.value })}
              placeholder={t`Subject`}
              inputProps={{ "aria-label": t`Subject`, dir: "auto" }}
              sx={{ fontSize: 14, fontWeight: 600 }}
            />
          </Box>
          {/* The body keeps its toolbar and a few lines; the list of files gives way first. */}
          <Box sx={{ flex: 1, minHeight: EDITOR_MIN_HEIGHT, display: "flex", flexDirection: "column" }}>
            <RichEditor
              initialHtml={initialHtml}
              label={t`Message body`}
              placeholder={t`Write your message`}
              autoFocus={focus === "body"}
              editorRef={editorRef}
              minHeight={mode === "docked" ? 140 : 280}
              onChange={(html) => controller.update({ html })}
              onImages={(files) =>
                controller
                  .addFiles(
                    files.map((file) => ({ blob: file, name: file.name || t`image.png`, type: file.type })),
                    true,
                  )
                  .filter((attachment) => attachment.previewUrl && attachment.cid && attachment.status !== "error")
                  .map((attachment) => ({ src: attachment.previewUrl!, cid: attachment.cid! }))
              }
              onFiles={addFiles}
            />
          </Box>
          <AttachmentList
            attachments={state.attachments}
            maxBytes={controller.maxUploadBytes}
            totalBytes={state.protectedBytes ?? state.attachedBytes}
            waiting={state.waiting}
            maxTotalBytes={state.protectedBytes === null ? controller.maxAttachmentsBytes : controller.maxUploadBytes}
            sealed={sealedAs(state)}
            onRemove={removeAttachment}
            onRetry={controller.retryAttachment.bind(controller)}
          />
          {security.notes}
          {problem && !overtaken && (
            <Alert severity="error" onClose={() => controller.setNotice(null)} sx={{ mx: 2, mb: 1 }}>
              {problem.text}
            </Alert>
          )}
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 2, py: 1.25, borderTop: 1, borderColor: "divider", flexShrink: 0 }}>
            <Button variant="contained" startIcon={<SendIcon sx={theme.direction === "rtl" ? { transform: "scaleX(-1)" } : undefined} />} disabled={busy} onClick={() => void send()}>
              {busy ? t`Sending…` : t`Send`}
            </Button>
            <Tooltip title={t`Attach files`}>
              <IconButton aria-label={t`Attach files`} onClick={() => fileInput.current?.click()}>
                <AttachFileIcon sx={{ transform: "rotate(45deg)" }} />
              </IconButton>
            </Tooltip>
            {mode !== "fullscreen" && security.toolbar}
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              aria-hidden
              tabIndex={-1}
              data-testid="compose-file-input"
              onChange={(event) => {
                addFiles(Array.from(event.target.files ?? []));
                event.target.value = "";
              }}
            />
            {/* An error is read whole: it wraps instead of being cut short. */}
            <Typography role="status" variant="caption" noWrap={state.saveStatus !== "error"} sx={{ flex: 1, minWidth: 0, color: state.saveStatus === "error" ? c.error : "text.secondary" }}>
              {savedText}
            </Typography>
            <Tooltip title={busy ? "" : t`Discard draft`}>
              <IconButton aria-label={t`Discard draft`} disabled={busy} onClick={() => ((!state.dirty || controller.isEmpty()) && !state.draftId ? discard() : setConfirm("discard"))}>
                <DeleteOutlineIcon />
              </IconButton>
            </Tooltip>
          </Box>
          {dragging && (
            <Box
              aria-hidden
              sx={{
                position: "absolute",
                top: 56,
                bottom: 8,
                insetInline: 8,
                borderRadius: 3,
                border: `2px dashed ${c.primary}`,
                backgroundColor: alpha(c.primaryContainer, 0.85),
                color: c.onPrimaryContainer,
                display: "grid",
                placeItems: "center",
                pointerEvents: "none",
                fontWeight: 700,
              }}
            >
              {t`Drop files to attach them`}
            </Box>
          )}
        </>
      )}
      {security.dialogs}
      <ConfirmDialog
        open={confirm === "discard"}
        title={t`Discard this draft?`}
        confirmLabel={t`Discard`}
        danger
        onClose={() => setConfirm(null)}
        onConfirm={discard}
      >
        {t`The draft will be deleted. You can't undo this.`}
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "noSubject"}
        title={t`Send without a subject?`}
        confirmLabel={t`Send anyway`}
        cancelLabel={t`Add a subject`}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          void send(true);
        }}
      />
    </Box>
  );
}
