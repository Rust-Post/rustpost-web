import { useLingui } from "@lingui/react/macro";
import type { Id, Mailbox } from "@rustpost/jmap-client";
import { useCallback, useEffect, useMemo } from "react";
import { jmap } from "../../api.ts";
import { useSession } from "../../auth/session.tsx";
import { intlLocale, useLocale } from "../../i18n/i18n.tsx";
import { folderPath, ROLE_LABELS } from "../../mail/folders.tsx";
import { useJmapSession } from "../session.ts";
import { scriptsStore, type ScriptsStore } from "./store.ts";

/** The signed-in user's scripts store, with the session's limits applied. */
export function useScriptsStore(): ScriptsStore {
  const { me } = useSession();
  const session = useJmapSession();
  const store = scriptsStore(jmap, me.accountId);
  useEffect(() => store.setSession(session), [store, session]);
  return store;
}

/** The locale for `Intl` (the pseudo-locale formats like English). */
export function useIntlLocale(): string {
  const { locale } = useLocale();
  return intlLocale(locale);
}

/** Folder names for display (special folders translated) and the server path for scripts. */
export function useFolders(mailboxes: readonly Mailbox[]) {
  const { i18n } = useLingui();
  const name = useCallback((mailbox: Pick<Mailbox, "role" | "name">) => (mailbox.role ? i18n._(ROLE_LABELS[mailbox.role]) : mailbox.name), [i18n]);
  return useMemo(() => {
    const list = mailboxes as Mailbox[];
    /** "Projects / Clients"; the stored path when the folder is gone. */
    const display = (mailboxId: Id, path: string) => (list.some((mailbox) => mailbox.id === mailboxId) ? folderPath(list, mailboxId, name).join(" / ") : path);
    /** "Projects/Clients": real names, as the server's folder paths. */
    const serverPath = (mailboxId: Id) => folderPath(list, mailboxId, (mailbox) => mailbox.name).join("/");
    const exists = (mailboxId: Id) => list.some((mailbox) => mailbox.id === mailboxId);
    return { name, display, serverPath, exists };
  }, [mailboxes, name]);
}
