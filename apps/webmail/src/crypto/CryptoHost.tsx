import { useLingui } from "@lingui/react/macro";
import { useEffect } from "react";
import { useShell } from "../shell/ShellContext.tsx";
import { useToast } from "../shell/toasts.tsx";
import { onEncryptionPageRequest, useCryptoStore } from "./hooks.ts";

/**
 * Mounted once in the shell: opens the Encryption settings page when the
 * composer or the reading pane asks, and locks the keys on Alt+Shift+L
 * anywhere (docs/crypto.md 7.6).
 */
export function CryptoHost() {
  const { t } = useLingui();
  const toast = useToast();
  const store = useCryptoStore();
  const { openSettings } = useShell();

  useEffect(() => onEncryptionPageRequest((section) => openSettings(ENCRYPTION_PAGE, section ? { section } : undefined)), [openSettings]);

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

  return null;
}

const ENCRYPTION_PAGE = "encryption";
