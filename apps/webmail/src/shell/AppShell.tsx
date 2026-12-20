import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { settingsLinkFromHash } from "../settings/link.ts";
import { linkedParams } from "../settings/pages.ts";
import { SettingsSheet, type SettingsRequest } from "../settings/SettingsSheet.tsx";
import { RunWatcher } from "../settings/rules/RunWatcher.tsx";
import { isTyping } from "../mail/shortcuts.ts";
import { MailProvider } from "../mail/MailProvider.tsx";
import type { Id } from "@rustpost/jmap-client";
import { NewMailNotifier } from "./NewMailNotifier.tsx";
import { MODULES } from "./modules.ts";
import { Rail } from "./Rail.tsx";
import { CryptoHost } from "../crypto/CryptoHost.tsx";
import { ShellContext, type ComposeDraft, type ShellContextValue } from "./ShellContext.tsx";
import { ShellSkeleton } from "./ShellSkeleton.tsx";
import { ShortcutsDialog } from "./ShortcutsDialog.tsx";
import { TopBar } from "./TopBar.tsx";

const MAIL = "mail";

export default function AppShell() {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const [active, setActive] = useState("mail");
  const [searchText, setSearchText] = useState("");
  const [searchPlaceholder, setSearchPlaceholder] = useState(t`Search`);
  const [helpOpen, setHelpOpen] = useState(false);
  const [settings, setSettings] = useState<SettingsRequest | null>(null);
  const lastPage = useRef<string | null>(null);
  const settingsKey = useRef(0);
  const openSettings = useCallback((page?: string, params?: Record<string, unknown>) => {
    settingsKey.current += 1;
    setSettings({ page: page ?? lastPage.current, params, key: settingsKey.current });
  }, []);
  const rememberPage = useCallback((id: string) => {
    lastPage.current = id;
  }, []);
  // A link from outside the shell (settingsHref) opens its page once, with only the params the page accepts from one.
  useEffect(() => {
    const link = settingsLinkFromHash(window.location.hash);
    if (link === null) return;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    openSettings(link.page, linkedParams(link.page, link.params));
  }, [openSettings]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const pendingCompose = useRef<ComposeDraft | null>(null);
  const [composeIntent, setComposeIntent] = useState(0);
  const pendingMessage = useRef<{ id: Id | null } | null>(null);
  const [messageIntent, setMessageIntent] = useState(0);
  const [closeSettings, setCloseSettings] = useState(0);
  /** A message that waits for the settings to close (they may ask about unsaved changes first); Mail does not see it until then. */
  const afterSettings = useRef<{ id: Id | null } | null>(null);
  const settingsOpen = useRef(false);
  useEffect(() => {
    settingsOpen.current = settings !== null;
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
      if (event.key === "?") {
        event.preventDefault();
        setHelpOpen(true);
      } else if (event.key === "/") {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const context = useMemo<ShellContextValue>(
    () => ({
      searchText,
      setSearchText,
      searchInputRef,
      searchPlaceholder,
      setSearchPlaceholder,
      openHelp: () => setHelpOpen(true),
      openModule: setActive,
      activeModule: active,
      compose: (draft) => {
        pendingCompose.current = draft;
        setComposeIntent((count) => count + 1);
        setSearchText("");
        setActive(MAIL);
      },
      composeIntent,
      takeComposeIntent: () => {
        const draft = pendingCompose.current;
        pendingCompose.current = null;
        return draft;
      },
      openMessage: (id) => {
        setActive(MAIL);
        if (!settingsOpen.current) {
          pendingMessage.current = { id };
          setMessageIntent((count) => count + 1);
          return;
        }
        // The message shows in Mail, not under the settings: it opens once they have closed, the user's
        // answer about unsaved changes included (a click on that answer must not cancel it).
        afterSettings.current = { id };
        setCloseSettings((count) => count + 1);
      },
      messageIntent,
      takeMessageIntent: () => {
        const intent = pendingMessage.current;
        pendingMessage.current = null;
        return intent;
      },
      openSettings,
    }),
    [searchText, searchPlaceholder, active, composeIntent, messageIntent, openSettings],
  );

  const activeModule = MODULES.find((module) => module.id === active);
  const Module = activeModule?.component;

  return (
    <ShellContext value={context}>
      <MailProvider>
        <Box sx={{ height: "100dvh", display: "flex", flexDirection: "column", backgroundColor: theme.m3.surfaceContainer }}>
          <TopBar onOpenSettings={() => openSettings()} />
          <Box sx={{ flex: 1, minHeight: 0, display: "flex" }}>
            {!narrow && <Rail active={active} onSelect={setActive} />}
            <Box component="main" aria-label={activeModule ? i18n._(activeModule.label) : undefined} sx={{ flex: 1, minWidth: 0, display: "flex" }}>
              <Suspense fallback={<ShellSkeleton />}>{Module && <Module />}</Suspense>
            </Box>
          </Box>
        </Box>
        <ShortcutsDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
        <SettingsSheet
          request={settings}
          closeRequest={closeSettings}
          onClose={() => {
            setSettings(null);
            if (afterSettings.current) {
              pendingMessage.current = afterSettings.current;
              afterSettings.current = null;
              setMessageIntent((count) => count + 1);
            }
          }}
          onPageShown={rememberPage}
        />
        <RunWatcher />
        <CryptoHost />
        <NewMailNotifier />
      </MailProvider>
    </ShellContext>
  );
}
