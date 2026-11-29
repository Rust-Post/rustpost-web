import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { useToast } from "../shell/toasts.tsx";
import { onEncryptionPageRequest, useCryptoStore } from "./hooks.ts";
import { EncryptionDialog } from "./settings/EncryptionDialog.tsx";
import type { EncryptionSection } from "./settings/EncryptionPage.tsx";

/**
 * Mounted once in the shell: opens the Encryption page when asked (from the
 * settings sheet, the composer or the reading pane) and locks the keys on
 * Alt+Shift+L anywhere (docs/crypto.md 7.6).
 */
export function CryptoHost() {
  const { t } = useLingui();
  const toast = useToast();
  const store = useCryptoStore();
  const [page, setPage] = useState<{ open: boolean; section?: EncryptionSection }>({ open: false });

  useEffect(() => onEncryptionPageRequest((section) => setPage({ open: true, section: section as EncryptionSection | undefined })), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && (event.code === "KeyL" || event.key.toLowerCase() === "l")) {
        event.preventDefault();
        void store.lock().then(() => toast(t`Keys locked`));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store, toast, t]);

  return <EncryptionDialog open={page.open} section={page.section} onClose={() => setPage({ open: false })} />;
}
