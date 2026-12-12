import { useLingui } from "@lingui/react/macro";
import { createContext, use, useCallback, useEffect, useState, type ReactNode } from "react";
import { jmap } from "../api.ts";
import { requestErrorMessage } from "../auth/problems.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { ComposeProvider } from "../compose/ComposeProvider.tsx";
import { onIdentityChanged } from "../shell/identityEvents.ts";
import { onNotesRemoved } from "../shell/noteEvents.ts";
import { useToast } from "../shell/toasts.tsx";
import { MailStore } from "./store.ts";

const MailContext = createContext<MailStore | null>(null);

/** The mail store of the account signed in. */
export function useMailStore(): MailStore {
  const value = use(MailContext);
  if (!value) throw new Error("useMailStore outside MailProvider");
  return value;
}

/**
 * The mail store and the composers. They belong to the shell and not to the
 * mail module, so that a message being written stays when another module opens.
 */
export function MailProvider({ children }: { children: ReactNode }) {
  const { i18n } = useLingui();
  const { me } = useSession();
  const authLost = useAuthLost();
  const toast = useToast();
  const onError = useCallback(
    (error: unknown) => {
      if (!authLost(error)) toast(i18n._(requestErrorMessage(error)));
    },
    [authLost, toast, i18n],
  );
  const [store] = useState(() => new MailStore(jmap, me.accountId));
  useEffect(() => store.setErrorHandler(onError), [store, onError]);
  useEffect(() => onIdentityChanged((identity) => store.applyIdentity(identity)), [store]);
  useEffect(() => onNotesRemoved(() => store.notesRemoved()), [store]);
  return (
    <MailContext value={store}>
      <ComposeProvider store={store}>{children}</ComposeProvider>
    </MailContext>
  );
}
