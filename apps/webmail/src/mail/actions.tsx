import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import Typography from "@mui/material/Typography";
import type { Id, Mailbox } from "@rustpost/jmap-client";
import { createContext, lazy, Suspense, use, useCallback, useMemo, useState, type ReactNode } from "react";
import { useToast } from "../shell/toasts.tsx";
import { ConfirmDialog, DialogError, FolderNameDialog } from "./Dialogs.tsx";
import { folderErrorMessage } from "./errors.ts";
import { canCreateChild, subtreeIds } from "./folders.tsx";
import { MoveDialog } from "./MoveDialog.tsx";
import { acceptsMessages } from "./notes.ts";
import { useMailState, type KeywordPatch, type MailStore, type MoveReceipt } from "./store.ts";

const CreateRuleDialog = lazy(() => import("../settings/rules/CreateRuleDialog.tsx").then((module) => ({ default: module.CreateRuleDialog })));

/** Everything that organizes mail or folders, with its dialogs and undo toasts. */
export interface MailActions {
  remove: (ids: Id[]) => void;
  archive: (ids: Id[]) => void;
  moveTo: (ids: Id[], mailboxId: Id) => void;
  /** Whether these messages may go into a folder (the notes folder takes only notes). */
  canMoveTo: (ids: Id[], mailbox: Mailbox) => boolean;
  pickMoveTarget: (ids: Id[]) => void;
  junk: (ids: Id[]) => void;
  notJunk: (ids: Id[]) => void;
  setRead: (ids: Id[], value: boolean) => void;
  setFlag: (ids: Id[], value: boolean) => void;
  toggleRead: (ids: Id[]) => void;
  toggleFlag: (ids: Id[]) => void;
  newFolder: (parentId: Id | null) => void;
  renameFolder: (mailbox: Mailbox) => void;
  pickFolderParent: (mailbox: Mailbox) => void;
  moveFolderTo: (id: Id, parentId: Id | null) => void;
  deleteFolder: (mailbox: Mailbox) => void;
  emptyFolder: (mailbox: Mailbox) => void;
  markAllRead: (mailbox: Mailbox) => void;
  /** "Create rule…" from one message (sieve.md 7.4). */
  createRule: (id: Id) => void;
}

const MailActionsContext = createContext<MailActions | null>(null);

export function useMailActions(): MailActions {
  const value = use(MailActionsContext);
  if (!value) throw new Error("useMailActions outside MailActionsProvider");
  return value;
}

type Dialog =
  | { kind: "none" }
  | { kind: "move"; ids: Id[]; from: Id | null }
  | { kind: "destroy"; ids: Id[] }
  | { kind: "newFolder"; parentId: Id | null }
  | { kind: "rename"; mailbox: Mailbox }
  | { kind: "moveFolder"; mailbox: Mailbox }
  | { kind: "deleteFolder"; mailbox: Mailbox; step: "confirm" | "hasEmail"; error: string | null }
  | { kind: "empty"; mailbox: Mailbox };

export function MailActionsProvider({
  store,
  mailboxes,
  folderName,
  children,
}: {
  store: MailStore;
  mailboxes: Mailbox[];
  folderName: (mailbox: Pick<Mailbox, "role" | "name" | "isNotes">) => string;
  children: ReactNode;
}) {
  const { t, i18n } = useLingui();
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog>({ kind: "none" });
  const [busy, setBusy] = useState(false);
  const [ruleFrom, setRuleFrom] = useState<Id | null>(null);
  const close = useCallback(() => setDialog({ kind: "none" }), []);

  /** Moves, then offers to undo. `undoKeywords` reverses keyword changes made with it. */
  const moveWithUndo = useCallback(
    async (ids: Id[], to: Id, message: (count: number) => string, keywords: KeywordPatch = {}, undoKeywords: KeywordPatch = {}) => {
      const receipt: MoveReceipt | null = await store.move(ids, to, keywords);
      if (!receipt) return;
      toast(message(receipt.ids.length), {
        action: { label: t`Undo`, onClick: () => void store.undoMove(receipt, undoKeywords) },
      });
    },
    [store, toast, t],
  );

  const actions = useMemo<MailActions>(() => {
    const current = () => store.getState().mailboxes.find((mailbox) => mailbox.id === store.getState().mailboxId);
    const canMoveTo = (ids: Id[], mailbox: Mailbox) => acceptsMessages(mailbox, store.areNotes(ids));
    const moveTo = (ids: Id[], mailboxId: Id) => {
      const target = store.getState().mailboxes.find((mailbox) => mailbox.id === mailboxId);
      if (!target || ids.length === 0 || !canMoveTo(ids, target)) return;
      const name = folderName(target);
      void moveWithUndo(ids, mailboxId, (count) =>
        plural(count, { one: `Message moved to ${name}`, other: `# messages moved to ${name}` }),
      );
    };
    const setKeyword = (ids: Id[], keyword: "$seen" | "$flagged", value: boolean) => {
      if (ids.length > 0) void store.setKeyword(ids, keyword, value);
    };
    const emails = () => store.getState().emails;
    return {
      remove: (ids) => {
        if (ids.length === 0) return;
        const trash = store.mailboxByRole("trash");
        if (!trash || current()?.id === trash.id) {
          setDialog({ kind: "destroy", ids });
          return;
        }
        void moveWithUndo(ids, trash.id, (count) => plural(count, { one: "Message deleted", other: "# messages deleted" }));
      },
      archive: (ids) => {
        const archive = store.mailboxByRole("archive");
        if (!archive || ids.length === 0) return;
        void moveWithUndo(ids, archive.id, (count) => plural(count, { one: "Message archived", other: "# messages archived" }));
      },
      moveTo,
      canMoveTo,
      pickMoveTarget: (ids) => {
        if (ids.length > 0) setDialog({ kind: "move", ids, from: store.getState().mailboxId });
      },
      junk: (ids) => {
        const junk = store.mailboxByRole("junk");
        if (!junk || ids.length === 0) return;
        void moveWithUndo(
          ids,
          junk.id,
          (count) => plural(count, { one: "Message marked as junk", other: "# messages marked as junk" }),
          { $junk: true, $notjunk: null },
          { $junk: null },
        );
      },
      notJunk: (ids) => {
        const inbox = store.mailboxByRole("inbox");
        if (!inbox || ids.length === 0) return;
        void moveWithUndo(
          ids,
          inbox.id,
          (count) => plural(count, { one: "Message moved to Inbox", other: "# messages moved to Inbox" }),
          { $notjunk: true, $junk: null },
          { $notjunk: null, $junk: true },
        );
      },
      setRead: (ids, value) => setKeyword(ids, "$seen", value),
      setFlag: (ids, value) => setKeyword(ids, "$flagged", value),
      toggleRead: (ids) => setKeyword(ids, "$seen", ids.some((id) => !emails()[id]?.keywords.$seen)),
      toggleFlag: (ids) => setKeyword(ids, "$flagged", ids.some((id) => !emails()[id]?.keywords.$flagged)),
      newFolder: (parentId) => setDialog({ kind: "newFolder", parentId }),
      renameFolder: (mailbox) => setDialog({ kind: "rename", mailbox }),
      pickFolderParent: (mailbox) => setDialog({ kind: "moveFolder", mailbox }),
      moveFolderTo: (id, parentId) => {
        const mailbox = store.getState().mailboxes.find((candidate) => candidate.id === id);
        if (!mailbox || mailbox.parentId === parentId) return;
        if (parentId && subtreeIds(store.getState().mailboxes, id).has(parentId)) return;
        const parent = parentId ? store.getState().mailboxes.find((candidate) => candidate.id === parentId) : null;
        if (parent && !canCreateChild(parent)) return;
        void store
          .moveMailbox(id, parentId)
          .then((result) => {
            if (result.ok) {
              const parent = store.getState().mailboxes.find((candidate) => candidate.id === parentId);
              const name = folderName(mailbox);
              toast(parent ? t`Folder “${name}” moved into ${folderName(parent)}` : t`Folder “${name}” moved to the top level`);
            } else {
              toast(i18n._(folderErrorMessage(result.error)));
            }
          })
          .catch(store.report);
      },
      deleteFolder: (mailbox) => setDialog({ kind: "deleteFolder", mailbox, step: "confirm", error: null }),
      emptyFolder: (mailbox) => setDialog({ kind: "empty", mailbox }),
      markAllRead: (mailbox) => {
        void store
          .allIdsIn(mailbox.id)
          .then((ids) =>
            store.client.call("Email/set", {
              accountId: store.accountId,
              update: Object.fromEntries(ids.map((id) => [id, { "keywords/$seen": true }])),
            }),
          )
          .then(() => store.touched())
          .catch(store.report);
      },
      createRule: (id) => setRuleFrom(id),
    };
  }, [store, folderName, moveWithUndo, toast, t, i18n]);

  const folderResult = async (run: () => Promise<{ ok: boolean; error?: Parameters<typeof folderErrorMessage>[0] }>) => {
    try {
      const result = await run();
      if (result.ok) {
        close();
        return null;
      }
      return i18n._(folderErrorMessage(result.error!));
    } catch (error) {
      store.report(error);
      return t`The folder could not be changed. Try again.`;
    }
  };

  const deleteFolder = async (mailbox: Mailbox, removeEmails: boolean) => {
    setBusy(true);
    try {
      const result = await store.destroyMailbox(mailbox.id, removeEmails);
      if (result.ok) {
        close();
        toast(t`Folder “${folderName(mailbox)}” deleted`);
      } else if (result.error.type === "mailboxHasEmail" && !removeEmails) {
        setDialog({ kind: "deleteFolder", mailbox, step: "hasEmail", error: null });
      } else {
        setDialog({ kind: "deleteFolder", mailbox, step: "confirm", error: i18n._(folderErrorMessage(result.error)) });
      }
    } catch (error) {
      store.report(error);
    } finally {
      setBusy(false);
    }
  };

  const currentId = store.getState().mailboxId;
  // Only notes can be moved into the notes folder, and no folder under it: it is not offered otherwise.
  const notes = useMailState(store, (state) => state.notes);
  const movingNotes = dialog.kind === "move" && dialog.ids.length > 0 && dialog.ids.every((id) => notes[id] !== undefined);
  const messageTargets = mailboxes.filter((mailbox) => acceptsMessages(mailbox, movingNotes));
  const folderTargets = mailboxes.filter((mailbox) => !mailbox.isNotes);
  const parentName = (id: Id | null) => {
    const parent = id ? mailboxes.find((mailbox) => mailbox.id === id) : undefined;
    return parent ? folderName(parent) : null;
  };

  return (
    <MailActionsContext value={actions}>
      {children}
      {ruleFrom && (
        <Suspense fallback={null}>
          <CreateRuleDialog emailId={ruleFrom} mailboxId={currentId} onClose={() => setRuleFrom(null)} />
        </Suspense>
      )}
      <MoveDialog
        open={dialog.kind === "move"}
        title={dialog.kind === "move" ? plural(dialog.ids.length, { one: "Move message to", other: "Move # messages to" }) : ""}
        mailboxes={messageTargets}
        folderName={folderName}
        disabledIds={new Set(currentId ? [currentId] : [])}
        confirmLabel={t`Move`}
        onClose={close}
        onPick={(mailboxId) => {
          // Out of the folder the dialog was opened in, or not at all.
          if (dialog.kind === "move" && mailboxId && dialog.from === store.getState().mailboxId) actions.moveTo(dialog.ids, mailboxId);
          close();
        }}
      />
      <MoveDialog
        open={dialog.kind === "moveFolder"}
        title={dialog.kind === "moveFolder" ? t`Move “${folderName(dialog.mailbox)}” to` : ""}
        mailboxes={folderTargets}
        folderName={folderName}
        disabledIds={dialog.kind === "moveFolder" ? new Set([...subtreeIds(mailboxes, dialog.mailbox.id), ...(dialog.mailbox.parentId ? [dialog.mailbox.parentId] : [])]) : new Set()}
        allowRoot={dialog.kind === "moveFolder" && dialog.mailbox.parentId !== null}
        confirmLabel={t`Move`}
        onClose={close}
        onPick={(parentId) => {
          if (dialog.kind === "moveFolder") actions.moveFolderTo(dialog.mailbox.id, parentId);
          close();
        }}
      />
      <ConfirmDialog
        open={dialog.kind === "destroy"}
        title={dialog.kind === "destroy" ? plural(dialog.ids.length, { one: "Delete this message permanently?", other: "Delete # messages permanently?" }) : ""}
        confirmLabel={t`Delete permanently`}
        danger
        busy={busy}
        onClose={close}
        onConfirm={() => {
          if (dialog.kind !== "destroy") return;
          const ids = dialog.ids;
          close();
          void store.destroy(ids).then((count) => {
            if (count > 0) toast(plural(count, { one: "Message permanently deleted", other: "# messages permanently deleted" }));
          });
        }}
      >
        <Trans>You can't undo this.</Trans>
      </ConfirmDialog>
      <FolderNameDialog
        key={dialog.kind === "newFolder" ? `new-${dialog.parentId}` : dialog.kind === "rename" ? `rename-${dialog.mailbox.id}` : "closed"}
        open={dialog.kind === "newFolder" || dialog.kind === "rename"}
        title={
          dialog.kind === "rename"
            ? t`Rename folder`
            : dialog.kind === "newFolder" && parentName(dialog.parentId)
              ? t`New folder in ${parentName(dialog.parentId)}`
              : t`New folder`
        }
        initialName={dialog.kind === "rename" ? dialog.mailbox.name : ""}
        confirmLabel={dialog.kind === "rename" ? t`Rename` : t`Create`}
        onClose={close}
        onSubmit={(name) =>
          folderResult(() =>
            dialog.kind === "rename" ? store.renameMailbox(dialog.mailbox.id, name) : store.createMailbox(name, dialog.kind === "newFolder" ? dialog.parentId : null),
          )
        }
      />
      <ConfirmDialog
        open={dialog.kind === "deleteFolder"}
        title={dialog.kind === "deleteFolder" ? t`Delete the folder “${folderName(dialog.mailbox)}”?` : ""}
        confirmLabel={dialog.kind === "deleteFolder" && dialog.step === "hasEmail" ? t`Delete folder and messages` : t`Delete`}
        danger
        busy={busy}
        onClose={close}
        onConfirm={() => {
          if (dialog.kind === "deleteFolder") void deleteFolder(dialog.mailbox, dialog.step === "hasEmail");
        }}
      >
        {dialog.kind === "deleteFolder" && (
          <>
            {dialog.step === "hasEmail" ? (
              <Typography component="span" sx={{ display: "block" }}>
                {plural(dialog.mailbox.totalEmails, {
                  one: "This folder still contains # message. Delete the folder and its message permanently?",
                  other: "This folder still contains # messages. Delete the folder and its messages permanently?",
                })}
              </Typography>
            ) : (
              <Typography component="span" sx={{ display: "block" }}>
                <Trans>The folder will be deleted. You can't undo this.</Trans>
              </Typography>
            )}
            {dialog.error && <DialogError>{dialog.error}</DialogError>}
          </>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog.kind === "empty"}
        title={dialog.kind === "empty" ? t`Empty “${folderName(dialog.mailbox)}”?` : ""}
        confirmLabel={t`Empty folder`}
        danger
        onClose={close}
        onConfirm={() => {
          if (dialog.kind !== "empty") return;
          const mailbox = dialog.mailbox;
          close();
          void store
            .emptyMailbox(mailbox.id)
            .then((count) => toast(plural(count, { one: "Message permanently deleted", other: "# messages permanently deleted" })))
            .catch(store.report);
        }}
      >
        <Trans>Every message in this folder will be deleted permanently. You can't undo this.</Trans>
      </ConfirmDialog>
    </MailActionsContext>
  );
}
