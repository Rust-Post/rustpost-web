import { useLingui } from "@lingui/react/macro";
import { use, useState, type ReactNode } from "react";
import { useSession } from "../auth/session.tsx";
import { ComposeContext } from "../compose/context.ts";
import { ConfirmDialog } from "../mail/Dialogs.tsx";

/**
 * Signing out, asking first when a message being written would be lost.
 * `before` runs once it is certain. The component shows `question` somewhere.
 */
export function useSignOut(): { signOut: (before?: () => void) => void; question: ReactNode } {
  const { t } = useLingui();
  const { signOut } = useSession();
  const compose = use(ComposeContext);
  const [asking, setAsking] = useState<{ before?: () => void } | null>(null);
  const leave = (before?: () => void) => {
    before?.();
    void signOut();
  };
  return {
    signOut: (before) => {
      if (compose?.unsaved()) setAsking({ before });
      else leave(before);
    },
    question: (
      <ConfirmDialog
        open={asking !== null}
        title={t`Sign out without saving?`}
        confirmLabel={t`Sign out`}
        danger
        onClose={() => setAsking(null)}
        onConfirm={() => {
          setAsking(null);
          leave(asking?.before);
        }}
      >
        {t`A message you are writing is not saved yet. If you sign out now, you will lose what is not saved.`}
      </ConfirmDialog>
    ),
  };
}
