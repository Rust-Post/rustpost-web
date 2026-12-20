import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Dialog from "@mui/material/Dialog";
import Paper from "@mui/material/Paper";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { Email, EmailAddress, EmailBodyPart, Id, Identity, KeyType } from "@rustpost/jmap-client";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { intlLocale, useLocale } from "../i18n/i18n.tsx";
import { protectedHooks } from "../crypto/compose/protectedHooks.ts";
import { protectedOriginal } from "../crypto/compose/original.ts";
import { inlineParts, partKey } from "../mail/body.ts";
import { displayName, fullDate } from "../mail/format.ts";
import { useMailState, type MailStore } from "../mail/store.ts";
import { stripCid } from "../sanitize/css.ts";
import { updateSettings, useSettings } from "../settings/store.ts";
import { useToast } from "../shell/toasts.tsx";
import { AddressBook, ContactsSource, SeenAddressSource, recipient, type AddressSource } from "./addresses.ts";
import { Composer } from "./Composer.tsx";
import { ComposeContext, type ComposeApi } from "./context.ts";
import { DEFAULT_MAX_ATTACHMENTS, DEFAULT_MAX_UPLOAD, DraftController, MAX_PARALLEL_UPLOADS, newContentId, serverLimit, type DraftAttachment, type DraftFields } from "./draft.ts";
import { downloadPart, inMessageOrder } from "./carry.ts";
import { type CarriedImage, forwardQuoteHtml, forwardSubject, quotedBody, replyQuoteHtml, replyRecipients, replySubject, threadingHeaders } from "./quote.ts";
import { shownCids } from "./html.ts";
import { ComposeSessions, type Session } from "./sessions.ts";
import { initialBody, signatureBlock } from "./signature.ts";

const DOCKED_WIDTH = 560;
/** How long opening a composer waits for the images to show in it. */
const IMAGE_TIMEOUT_MS = 30_000;

/** Downloads a part through the page (same origin, cookie included), given up when no bytes arrive for a while. */
async function fetchPart(store: MailStore, part: EmailBodyPart, signal?: AbortSignal): Promise<Blob> {
  const url = part.blobId ? store.downloadUrl(part.blobId, part.name, part.type) : null;
  if (!url) throw new Error("no download url");
  const blob = await downloadPart(url, { credentials: "same-origin" }, signal);
  return blob.type === part.type ? blob : new Blob([blob], { type: part.type });
}

/** Composers for the whole shell: docked windows, maximized, or full screen on phones. */
export function ComposeProvider({ store, children, extraSources = [] }: { store: MailStore; children: ReactNode; extraSources?: AddressSource[] }) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const toast = useToast();
  const settings = useSettings();
  const identities = useMailState(store, (state) => state.identities);
  const [composers] = useState(() => new ComposeSessions());
  const sessions = useSyncExternalStore(composers.subscribe, composers.getState);
  useEffect(() => () => composers.dispose(), [composers]);
  useEffect(() => {
    // The browser asks before it leaves a page where something would be lost.
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!composers.unsaved()) return;
      event.preventDefault();
      event.returnValue = true; // Chrome before 119 asks only for this.
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [composers]);

  const contacts = useMemo(() => new ContactsSource(store.client), [store]);
  const book = useMemo(
    () =>
      new AddressBook([
        // Contacts first; seen addresses fill in for mail loaded in this session.
        contacts,
        ...extraSources,
        new SeenAddressSource(() => {
          const state = store.getState();
          const out: EmailAddress[] = [];
          for (const email of Object.values(state.emails)) out.push(...(email.from ?? []), ...(email.to ?? []));
          for (const entry of Object.values(state.messages)) out.push(...(entry.email?.cc ?? []), ...(entry.email?.replyTo ?? []));
          const own = new Set(state.identities.map((identity) => identity.email.toLowerCase()));
          return out.filter((address) => !own.has(address.email.toLowerCase()));
        }),
      ]),
    [store, extraSources, contacts],
  );

  const environment = useCallback(
    () => ({
      client: store.client,
      accountId: store.accountId,
      mailbox: (role: "drafts" | "sent") => store.mailboxByRole(role)?.id,
      identities: () => store.getState().identities,
      prepare: async () => {
        if (store.getState().identities.length === 0) await store.loadIdentities();
        if (!store.mailboxByRole("drafts")) await store.reloadMailboxes();
      },
      maxUploadBytes: serverLimit((store.session?.capabilities["urn:ietf:params:jmap:core"] as { maxSizeUpload?: unknown } | undefined)?.maxSizeUpload, DEFAULT_MAX_UPLOAD),
      maxConcurrentUploads: serverLimit((store.session?.capabilities["urn:ietf:params:jmap:core"] as { maxConcurrentUpload?: unknown } | undefined)?.maxConcurrentUpload, MAX_PARALLEL_UPLOADS),
      maxAttachmentsBytes: serverLimit(
        (store.session?.accounts[store.accountId]?.accountCapabilities["urn:ietf:params:jmap:mail"] as { maxSizeAttachmentsPerEmail?: unknown } | undefined)
          ?.maxSizeAttachmentsPerEmail,
        DEFAULT_MAX_ATTACHMENTS,
      ),
      onSaved: () => store.touched(),
      onNotMoved: () => toast(t`The message was sent, but it is still in Drafts.`, { lasting: true }),
      refreshFolders: (signal: AbortSignal) => store.reloadMailboxes(signal),
      protected: protectedHooks(store.client, store.accountId, (role) => store.mailboxByRole(role)?.id),
      download: async (blobId: Id, name: string, type: string, signal?: AbortSignal) => fetchPart(store, { partId: null, blobId, size: 0, name, type, charset: null, disposition: null, cid: null }, signal),
    }),
    [store, toast, t],
  );

  const open = useCallback(
    (
      fields: Partial<DraftFields> & { draftId?: Id | null },
      html: string,
      focus: "to" | "body",
      original?: Session["original"],
      pending: Parameters<DraftController["addPending"]>[0] = [],
      /** The parts are those of the reopened draft, which held them encrypted with this type. */
      heldEncrypted?: KeyType,
    ) => {
      const controller = new DraftController(environment(), { ...fields, html });
      // An inline image that the body does not show is listed, or nobody would know of it.
      const shown = shownCids(html);
      if (pending.length > 0) controller.addPending(pending.map((part) => (part.inline && !shown.has(part.cid ?? "") ? { ...part, inline: false, cid: undefined } : part)), heldEncrypted);
      void composers.add({ controller, initialHtml: html, focus, original, encryptedOriginal: Boolean(fields.encrypt && original) }, () => toast(t`Draft saved in Drafts`));
    },
    [environment, composers, toast, t],
  );

  const loadIdentities = useCallback(async (): Promise<Identity[]> => {
    try {
      return await store.loadIdentities();
    } catch (error) {
      store.report(error);
      return [];
    }
  }, [store]);

  /** Fetches inline images for the editor and lists every part to carry over. */
  const carryParts = useCallback(
    async (email: Email, includeAttachments: boolean) => {
      const inline = new Map<string, CarriedImage>();
      const referenced = inlineParts(email);
      // In the order of the message, whichever arrives first: which part fits under the limit must not depend on the network.
      const images: Parameters<DraftController["addPending"]>[0] = [];
      await Promise.all(
        referenced.map(async (part, index) => {
          try {
            // The composer opens only with these in it.
            const blob = await fetchPart(store, part, AbortSignal.timeout(IMAGE_TIMEOUT_MS));
            const received = stripCid(part.cid ?? "");
            const previewUrl = URL.createObjectURL(blob);
            const cid = newContentId();
            inline.set(received.toLowerCase(), { url: previewUrl, cid });
            images[index] = { name: part.name ?? received, type: part.type, size: blob.size, inline: true, cid, previewUrl, bytes: Promise.resolve(blob) };
          } catch (error) {
            // It cannot be shown in the body, so it is listed as a file that failed: the message waits until the person has seen it.
            const bytes = Promise.reject(error);
            bytes.catch(() => {}); // Read only when all parts are in.
            images[index] = { name: part.name ?? stripCid(part.cid ?? ""), type: part.type, size: part.size, bytes, failed: true };
          }
        }),
      );
      // Files and images together, in the order of the message: which of them fits depends on it.
      const pending = inMessageOrder(
        email.attachments,
        referenced,
        images,
        (part) => {
          if (!includeAttachments) return null;
          // Given up when the part is removed or the composer is gone: its bytes are not wanted then.
          const download = new AbortController();
          return { name: part.name ?? t`attachment`, type: part.type, size: part.size, bytes: fetchPart(store, part, download.signal), cancel: () => download.abort() };
        },
        partKey,
      );
      return { inline, pending };
    },
    [store, t],
  );

  const api = useMemo<ComposeApi>(() => {
    const signatureFor = (all: Identity[], identityId: Id | null) => signatureBlock(all.find((identity) => identity.id === identityId) ?? all[0]);
    /** The identity a reply is sent from: the address the original was sent to, else the primary one. */
    const identityFor = (all: Identity[], email: Email) => {
      const addressed = [...(email.to ?? []), ...(email.cc ?? []), ...(email.bcc ?? [])].map((address) => address.email.toLowerCase());
      return (all.find((identity) => addressed.includes(identity.email.toLowerCase())) ?? all[0])?.id ?? null;
    };
    const dateOf = (email: Email) => fullDate(email.sentAt ?? email.receivedAt, intlLocale(locale));
    const list = (addresses: EmailAddress[] | null) => (addresses ?? []).map((address) => (address.name ? `${address.name} <${address.email}>` : address.email)).join(", ");

    return {
      newMessage: (to = [], cc = []) => {
        void loadIdentities().then((all) => {
          const identityId = all[0]?.id ?? null;
          open({ identityId, to: to.map(recipient), cc: cc.map(recipient) }, initialBody(signatureFor(all, identityId)), to.length > 0 ? "body" : "to");
        });
      },
      reply: (id, all) => {
        void Promise.all([loadIdentities(), store.loadMessage(id)]).then(([identitiesList, loaded]) => {
          if (!loaded) return;
          // A decrypted message is quoted from its decrypted content, with Encrypt on (crypto.md 7.3).
          const { email, protection } = protectedOriginal(loaded);
          const identityId = identityFor(identitiesList, email);
          const { to, cc } = replyRecipients(email, identitiesList, all);
          const who = displayName(email.from?.[0]) || t`(unknown sender)`;
          const date = dateOf(email);
          const quote = replyQuoteHtml(t`On ${date}, ${who} wrote:`, quotedBody(email));
          open(
            { identityId, to: to.map(recipient), cc: cc.map(recipient), subject: replySubject(email.subject), ...threadingHeaders(email), ...protection },
            initialBody(signatureFor(identitiesList, identityId), quote),
            "body",
            { id, keyword: "$answered" },
          );
        });
      },
      forward: (id) => {
        void Promise.all([loadIdentities(), store.loadMessage(id)]).then(async ([identitiesList, loaded]) => {
          if (!loaded) return;
          const { email, protection, localParts } = protectedOriginal(loaded);
          const identityId = identityFor(identitiesList, email);
          const { inline, pending } = localParts ?? (await carryParts(email, true));
          const quote = forwardQuoteHtml(
            t`---------- Forwarded message ----------`,
            [
              [t`From:`, list(email.from)],
              [t`Date:`, dateOf(email)],
              [t`Subject:`, email.subject ?? ""],
              [t`To:`, list(email.to)],
              [t`Cc:`, list(email.cc)],
            ],
            quotedBody(email, inline),
          );
          open(
            { identityId, subject: forwardSubject(email.subject), ...threadingHeaders(email), ...protection },
            initialBody(signatureFor(identitiesList, identityId), quote),
            "to",
            { id, keyword: "$forwarded" },
            pending,
          );
        });
      },
      editDraft: (id) => {
        void composers.openDraft(id, async () => {
          store.forgetMessage(id);
          const [identitiesList, loaded] = await Promise.all([loadIdentities(), store.loadMessage(id)]);
          if (!loaded) return;
          // An encrypted draft is restored from its decrypted content (crypto.md 5.6).
          const { email, protection, localParts, heldEncrypted, locked } = protectedOriginal(loaded, true);
          if (locked) {
            toast(t`Open the draft and unlock your key to edit it.`);
            return;
          }
          const from = email.from?.[0]?.email.toLowerCase();
          const identityId = identitiesList.find((identity) => identity.email.toLowerCase() === from)?.id ?? identitiesList[0]?.id ?? null;
          const { inline, pending } = localParts ?? (await carryParts(email, true));
          open(
            {
              ...protection,
              identityId,
              draftId: id,
              to: (email.to ?? []).map(recipient),
              cc: (email.cc ?? []).map(recipient),
              bcc: (email.bcc ?? []).map(recipient),
              subject: email.subject ?? "",
              inReplyTo: email.inReplyTo,
              references: email.references,
            },
            quotedBody(email, inline) || initialBody(""),
            (email.to ?? []).length > 0 ? "body" : "to",
            undefined,
            pending,
            heldEncrypted,
          );
        });
      },
      unsaved: () => composers.unsaved(),
    };
  }, [loadIdentities, open, store, t, locale, carryParts, composers, toast]);

  // One window open at a time; the others stay folded along the bottom.
  const toggleMinimized = (key: string) => composers.toggle(key);

  const maximized = settings.composeMode === "maximized";
  const visible = sessions.filter((session) => !session.minimized);
  const focused = visible[visible.length - 1];

  const composer = (session: Session, mode: "docked" | "maximized" | "fullscreen") => (
    <Composer
      key={session.key}
      titleId={`${session.key}-${mode}-title`}
      controller={session.controller}
      initialHtml={session.controller.getState().html || session.initialHtml}
      identities={identities}
      book={book}
      mode={mode}
      minimized={mode === "docked" ? session.minimized : false}
      focus={session.focus}
      repliesToEncrypted={session.encryptedOriginal}
      onToggleMinimized={() => toggleMinimized(session.key)}
      onToggleMaximized={() => updateSettings({ composeMode: maximized ? "docked" : "maximized" })}
      onClosed={(outcome, settled) => {
        composers.remove(session.key, settled);
        if (outcome === "saved") toast(t`Draft saved in Drafts`);
      }}
      onSent={(stays) => {
        if (!stays) {
          composers.remove(session.key, session.controller.settled);
          toast(t`Message sent`);
        }
        if (session.original) void store.markOriginal(session.original.id, session.original.keyword);
        store.touched();
        // The server sends through a queue: mail to oneself (or a colleague's
        // shared folder) shows up a moment later, before the next poll.
        for (const delay of [2000, 6000]) setTimeout(() => store.touched(), delay);
      }}
    />
  );

  // Docked windows sit along the bottom edge; on phones and when maximized,
  // the newest open one fills a dialog and the others wait folded.
  const dialogMode = narrow ? "fullscreen" : maximized ? "maximized" : null;
  const docked = dialogMode ? sessions.filter((session) => session !== focused) : sessions;

  return (
    <ComposeContext value={api}>
      {children}
      {docked.length > 0 && (
        <Box
          sx={{
            position: "fixed",
            insetInlineEnd: { xs: 8, md: 24 },
            bottom: 0,
            zIndex: theme.zIndex.drawer,
            display: "flex",
            flexDirection: "row-reverse",
            alignItems: "flex-end",
            gap: 2,
            pointerEvents: "none",
            maxWidth: "calc(100vw - 16px)",
          }}
        >
          {[...docked].reverse().map((session) => (
            <Paper
              key={session.key}
              elevation={8}
              sx={{
                pointerEvents: "auto",
                width: session.minimized || dialogMode ? 300 : DOCKED_WIDTH,
                maxWidth: "100%",
                height: session.minimized || dialogMode ? 48 : "min(640px, calc(100dvh - 96px))",
                borderStartStartRadius: 16,
                borderStartEndRadius: 16,
                borderEndStartRadius: 0,
                borderEndEndRadius: 0,
                overflow: "hidden",
              }}
            >
              {composer({ ...session, minimized: session.minimized || Boolean(dialogMode) }, "docked")}
            </Paper>
          ))}
        </Box>
      )}
      {dialogMode && focused && (
        <Dialog
          open
          fullScreen={dialogMode === "fullscreen"}
          fullWidth
          maxWidth="lg"
          onClose={(_event, reason) => {
            // Clicking outside must not lose a message being written.
            if (reason !== "backdropClick") toggleMinimized(focused.key);
          }}
          aria-labelledby={`${focused.key}-${dialogMode}-title`}
          slotProps={{
            paper: {
              sx: dialogMode === "fullscreen" ? { borderRadius: 0 } : { height: "88dvh", borderRadius: 4, overflow: "hidden" },
            },
          }}
        >
          {composer(focused, dialogMode)}
        </Dialog>
      )}
    </ComposeContext>
  );
}

export type { DraftAttachment };
