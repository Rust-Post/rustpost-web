import { Trans, useLingui } from "@lingui/react/macro";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import CloseIcon from "@mui/icons-material/Close";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import IconButton from "@mui/material/IconButton";
import List from "@mui/material/List";
import ListItemButton from "@mui/material/ListItemButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import ListSubheader from "@mui/material/ListSubheader";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useSession } from "../auth/session.tsx";
import { ConfirmDialog } from "../mail/Dialogs.tsx";
import { SETTINGS_GROUPS, visiblePages, type SettingsPage } from "./pages.ts";
import { useJmapSession } from "./session.ts";

const GROUP_ID_PREFIX = "settings-group-";

/** What `openSettings` asked for; `key` changes with every call so params apply again. */
export interface SettingsRequest {
  page: string | null;
  params?: Readonly<Record<string, unknown>>;
  key: number;
}

/**
 * The settings area: navigation by group at the inline start, the page at
 * the end. Below `md` it is full screen and drill-in: the list of pages,
 * then one page with a back button (sieve.md 7.1, 7.11).
 */
export function SettingsSheet({
  request,
  closeRequest = 0,
  onClose,
  onPageShown,
}: {
  /** Null while closed. */
  request: SettingsRequest | null;
  /** Bumped when the shell wants the sheet closed (a notification opened a message): it closes as on the user's word, asking first about unsaved changes. */
  closeRequest?: number;
  onClose: () => void;
  /** The shell remembers the last page for the next `openSettings()`. */
  onPageShown: (id: string) => void;
}) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const session = useJmapSession();
  const { me } = useSession();
  const pages = useMemo(() => visiblePages(session, me), [session, me]);
  const titleId = useId();
  const headingId = useId();
  const [shown, setShown] = useState<{ id: string | null; key: string; params?: Readonly<Record<string, unknown>> }>({ id: null, key: "" });
  const navigations = useRef(0);
  const dirtyRef = useRef(false);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const open = request !== null;

  const setDirty = useCallback((value: boolean) => {
    dirtyRef.current = value;
  }, []);

  // A new request picks its page (or the list on phones, the first page on wide screens).
  const [handled, setHandled] = useState<number | null>(null);
  if (request && handled !== request.key) {
    setHandled(request.key);
    setShown({ id: request.page, key: `r${request.key}`, params: request.params });
  }

  const requested = pages.find((page) => page.id === shown.id);
  // A page that needs a capability the session has not confirmed yet waits for it.
  const waiting = shown.id !== null && !requested && session === null;
  const current: SettingsPage | undefined = requested ?? (narrow || waiting ? undefined : pages[0]);

  useEffect(() => {
    if (open && current) onPageShown(current.id);
  }, [open, current, onPageShown]);

  /** Runs `action` now, or after the user agrees to drop unsaved changes. */
  const guard = (action: () => void) => {
    if (dirtyRef.current) setPending(() => action);
    else action();
  };

  const go = (id: string | null) =>
    guard(() => {
      setDirty(false);
      navigations.current += 1;
      setShown({ id, key: `n${navigations.current}` });
      if (narrow && id) requestAnimationFrame(() => headingRef.current?.focus());
    });

  const close = () => guard(() => {
    setDirty(false);
    onClose();
  });
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  useEffect(() => {
    if (closeRequest > 0) closeRef.current();
  }, [closeRequest]);

  const BackIcon = theme.direction === "rtl" ? ArrowForwardIcon : ArrowBackIcon;
  const NextIcon = theme.direction === "rtl" ? ChevronLeftIcon : ChevronRightIcon;
  const showList = !narrow || !current;

  const navigation = (
    <Box
      component="nav"
      aria-label={t`Settings sections`}
      sx={{ flexShrink: 0, width: narrow ? "auto" : 248, overflowY: "auto", px: narrow ? 1 : 1.5, pb: 2 }}
    >
      {SETTINGS_GROUPS.map(([group, label]) => {
        const inGroup = pages.filter((page) => page.group === group);
        if (inGroup.length === 0) return null;
        const groupId = `${GROUP_ID_PREFIX}${group}`;
        return (
          <List
            key={group}
            dense={!narrow}
            aria-labelledby={groupId}
            subheader={
              <ListSubheader id={groupId} component="h3" disableSticky sx={{ background: "transparent", lineHeight: "32px", mt: 1, fontWeight: 700 }}>
                {i18n._(label)}
              </ListSubheader>
            }
          >
            {inGroup.map((page) => {
              const Icon = page.icon;
              const selected = !narrow && page.id === current?.id;
              return (
                <ListItemButton
                  key={page.id}
                  selected={selected}
                  aria-current={selected ? "page" : undefined}
                  onClick={() => go(page.id)}
                  sx={{ borderRadius: 999, minHeight: 44, mb: 0.25 }}
                >
                  <ListItemIcon sx={{ minWidth: 36 }}>
                    <Icon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText primary={i18n._(page.label)} />
                  {narrow && <NextIcon fontSize="small" sx={{ color: "text.secondary" }} />}
                </ListItemButton>
              );
            })}
          </List>
        );
      })}
    </Box>
  );

  const Page = current?.component;

  return (
    <>
      <Dialog
        open={open}
        onClose={close}
        aria-labelledby={titleId}
        fullScreen={narrow}
        fullWidth
        maxWidth="lg"
        slotProps={{ paper: { sx: { height: narrow ? undefined : "min(860px, 90vh)" } } }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: narrow ? 1 : 3, pt: narrow ? 1 : 2.5, pb: 1, minHeight: 56 }}>
          {narrow && current && (
            <IconButton onClick={() => go(null)} aria-label={t`All settings`}>
              <BackIcon />
            </IconButton>
          )}
          <Typography id={titleId} variant="h2" component="h2" sx={{ fontSize: 22, flex: 1, paddingInlineStart: narrow && !current ? 1 : 0 }}>
            <Trans>Settings</Trans>
          </Typography>
          <IconButton onClick={close} aria-label={t`Close settings`} edge="end">
            <CloseIcon />
          </IconButton>
        </Box>
        <Box sx={{ display: "flex", flexDirection: "row", flex: 1, minHeight: 0 }}>
          {showList && (narrow ? <Box sx={{ flex: 1, overflowY: "auto" }}>{navigation}</Box> : navigation)}
          {current && Page && (
            <Box
              component="section"
              aria-labelledby={headingId}
              data-settings-page={current.id}
              sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", minHeight: 0 }}
            >
              <Typography
                ref={headingRef}
                tabIndex={-1}
                id={headingId}
                variant="h3"
                component="h3"
                sx={{ fontSize: 20, px: narrow ? 2 : 3, pt: 1, pb: 1.5, outline: "none" }}
              >
                {i18n._(current.label)}
              </Typography>
              <Box sx={{ flex: 1, minHeight: 0, overflowY: "auto", px: narrow ? 2 : 3, pb: 3 }}>
                <Suspense fallback={<CircularProgress size={24} aria-label={t`Loading`} />}>
                  <Page key={`${current.id}-${shown.key}`} params={current.id === shown.id ? shown.params : undefined} setDirty={setDirty} />
                </Suspense>
              </Box>
            </Box>
          )}
          {waiting && (
            <Box sx={{ flex: 1, display: "grid", placeItems: "center" }}>
              <CircularProgress size={24} aria-label={t`Loading`} />
            </Box>
          )}
        </Box>
      </Dialog>
      <ConfirmDialog
        open={pending !== null}
        title={t`Discard changes?`}
        confirmLabel={t`Discard`}
        cancelLabel={t`Keep editing`}
        danger
        onConfirm={() => {
          const action = pending;
          setPending(null);
          dirtyRef.current = false;
          action?.();
        }}
        onClose={() => setPending(null)}
      >
        {t`Your changes on this page have not been saved.`}
      </ConfirmDialog>
    </>
  );
}
