import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import AddIcon from "@mui/icons-material/Add";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import Skeleton from "@mui/material/Skeleton";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { ProblemError } from "@rustpost/jmap-client";
import { PageHeader } from "@rustpost/ui";
import { flushSync } from "react-dom";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { fieldErrors } from "../api/http.ts";
import { problemMessage } from "../api/problems.ts";
import { MAX_NETWORKS } from "../api/serverSettings.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { Surface } from "../components/Surface.tsx";
import { NotFoundPage } from "../shell/SimplePages.tsx";
import { FIELD_OF, LIMITS, canSave, draftProblems, hasUnsaved, outcomeUnknown, type LimitName } from "./controller.ts";
import { ServerInfoSection } from "./ServerInfoSection.tsx";
import { useServerSettingsController } from "./ServerSettingsHost.tsx";

const NETWORK_PROBLEMS: Record<string, MessageDescriptor> = {
  "cidr.invalid": msg`Enter an IP address or a network, such as 192.0.2.7 or 192.0.2.0/24.`,
  "network.too_wide": msg`This network is too large. Use at least /8, or /16 for IPv6.`,
  "network.duplicate": msg`This network is already in the list.`,
};

function loadProblem(error: unknown): MessageDescriptor {
  // The settings always exist: a server without them is an older one.
  if (error instanceof ProblemError && error.status === 404) return msg`This server's version has no settings to change here. Update the server first.`;
  return problemMessage(error);
}

/**
 * Server-wide limits (server docs/server-settings.md), and what the
 * configuration file says. They are the server's, so only server admins get
 * here.
 */
export function ServerSettingsPage() {
  const { t } = useLingui();
  const { can } = useSession();
  if (!can.serverAdmin) return <NotFoundPage />;
  return (
    <>
      <PageHeader title={t`Settings`} description={t`Limits for the whole server, and how it was started.`} />
      <SettingsForm />
      <ServerInfoSection />
    </>
  );
}

function Fields({ children }: { children: ReactNode }) {
  return (
    <Box sx={{ display: "grid", gap: 2.5, gridTemplateColumns: { xs: "minmax(0, 1fr)", sm: "repeat(2, minmax(0, 1fr))", lg: "repeat(4, minmax(0, 1fr))" } }}>
      {children}
    </Box>
  );
}

function SettingsForm() {
  const { t, i18n } = useLingui();
  const controller = useServerSettingsController();
  useEffect(() => controller.start(), [controller]);
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const { draft, stored, loadError, saveError } = state;
  const addButton = useRef<HTMLButtonElement>(null);
  /** The row just added, which takes the focus. */
  const [added, setAdded] = useState<number | null>(null);

  // A 401 or 403 may mean that the session changed in another tab.
  const authLost = useAuthLost();
  useEffect(() => {
    for (const error of [loadError, saveError]) if (error instanceof ProblemError) authLost(error);
  }, [loadError, saveError, authLost]);

  const locked = state.saving || state.loading;
  /** Where the outcome of a request shows. */
  const outcome = useRef<HTMLDivElement>(null);
  /** A request the user started from the form, whose button it disables. */
  const started = useRef(false);
  useEffect(() => {
    if (locked || !started.current) return;
    started.current = false;
    // The button stays disabled or is gone: keep the keyboard's place.
    const active = document.activeElement;
    if (!active || active === document.body || (active instanceof HTMLButtonElement && active.disabled)) outcome.current?.focus({ preventScroll: true });
  }, [locked]);

  const reload = (
    <Button
      color="inherit"
      size="small"
      onClick={() => {
        started.current = stored !== null;
        void controller.reload();
      }}
      disabled={locked}
    >
      {stored ? <Trans>Load the current settings</Trans> : <Trans>Try again</Trans>}
    </Button>
  );
  if (!stored || !draft) {
    return loadError ? (
      <Alert severity="error" role="alert" action={reload} sx={{ mb: 3 }}>
        {i18n._(loadProblem(loadError))}
      </Alert>
    ) : (
      <Skeleton variant="rounded" height={320} aria-label={t`Loading the settings`} sx={{ mb: 3 }} />
    );
  }

  const problems = draftProblems(draft);
  const refused = new Map(fieldErrors(saveError).map(({ field, code }) => [field, code]));
  const number = (name: LimitName, label: string, help?: string) => {
    const [low, high] = LIMITS[name];
    const wrong = problems.limits.has(name) || refused.has(FIELD_OF[name]);
    return (
      <TextField
        label={label}
        value={draft.limits[name]}
        disabled={locked}
        error={wrong}
        helperText={wrong ? t`Enter a whole number from ${i18n.number(low)} to ${i18n.number(high)}.` : help}
        onChange={(event) => controller.setLimit(name, event.target.value)}
        slotProps={{ htmlInput: { inputMode: "numeric", dir: "ltr" }, inputLabel: { shrink: true } }}
        fullWidth
      />
    );
  };

  return (
    <>
      <Surface
        title={t`Failed logins`}
        description={t`After this many wrong passwords, further logins are refused until the time is over. The webmail, this console, IMAP, sending, filter editors and calendar and contact apps count together.`}
        padded
      >
        <Fields>
          {number("perUser", t`Per user`, t`Networks the user signed in from in the last 30 days are counted apart, so strangers can't lock the user out there.`)}
          {number("perClient", t`Per network address`, t`All users of one address together.`)}
          {number("windowMinutes", t`Minutes`)}
        </Fields>
      </Surface>

      <Surface
        title={t`Connections per network address`}
        description={t`How many connections one address may have open at a time. People behind one router share an address. A lower limit closes no open connection.`}
        padded
      >
        <Fields>
          {number("imap", t`Reading mail (IMAP)`, t`Mail apps open several per account.`)}
          {number("submission", t`Sending mail`)}
          {number("smtp", t`Mail from other servers (port 25)`)}
          {number("managesieve", t`Filter editors (ManageSieve)`)}
        </Fields>
      </Surface>

      <Surface
        title={t`Trusted networks`}
        description={t`Addresses that many people share, such as an office or a proxy. The two limits per address above don't apply to them; the limit per user still does.`}
        padded
      >
        <FormControlLabel
          control={<Switch checked={draft.trustMicrosoft} disabled={locked} onChange={(event) => controller.setTrustMicrosoft(event.target.checked)} />}
          label={t`Trust Microsoft's mail service`}
        />
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2.5, maxWidth: 720 }}>
          <Trans>The new Outlook and Outlook for phones connect from Microsoft's cloud, so many people arrive from a few addresses.</Trans>
        </Typography>
        {draft.networks.length > 0 && (
          <Box component="ul" aria-label={t`Trusted networks`} sx={{ listStyle: "none", p: 0, m: 0, mb: 2, display: "grid", gap: 2 }}>
            {draft.networks.map((row, index) => {
              const code = refused.get(`trustedNetworks[${index}].network`);
              const position = i18n.number(index + 1);
              const noteWrong = problems.notes.has(row.id) || refused.has(`trustedNetworks[${index}].note`);
              return (
                <Box component="li" key={row.id} sx={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 1.5 }}>
                  <TextField
                    label={t`Network ${position}`}
                    value={row.network}
                    placeholder="192.0.2.0/24"
                    disabled={locked}
                    error={Boolean(code)}
                    // An empty row keeps Save off, so it says what it needs.
                    helperText={code || problems.networks.has(row.id) ? i18n._(NETWORK_PROBLEMS[code ?? ""] ?? NETWORK_PROBLEMS["cidr.invalid"]!) : undefined}
                    autoFocus={row.id === added}
                    onChange={(event) => controller.editNetwork(row.id, { network: event.target.value })}
                    slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" }, inputLabel: { shrink: true } }}
                    sx={{ flex: "1 1 220px" }}
                  />
                  <TextField
                    label={t`Note ${position}`}
                    value={row.note}
                    disabled={locked}
                    error={noteWrong}
                    helperText={noteWrong ? t`Use at most 200 characters, without tabs or line breaks.` : undefined}
                    onChange={(event) => controller.editNetwork(row.id, { note: event.target.value })}
                    slotProps={{ inputLabel: { shrink: true } }}
                    sx={{ flex: "2 1 220px" }}
                  />
                  <IconButton
                    aria-label={t`Remove network ${position}`}
                    disabled={locked}
                    onClick={() => {
                      // The button goes with its row. A full list keeps the
                      // other one disabled until this has rendered.
                      flushSync(() => controller.removeNetwork(row.id));
                      addButton.current?.focus();
                    }}
                    sx={{ mt: 1 }}
                  >
                    <DeleteOutlineIcon />
                  </IconButton>
                </Box>
              );
            })}
          </Box>
        )}
        <Button
          ref={addButton}
          variant="outlined"
          startIcon={<AddIcon />}
          disabled={locked || draft.networks.length >= MAX_NETWORKS}
          onClick={() => {
            controller.addNetwork();
            setAdded(controller.getState().draft?.networks.at(-1)?.id ?? null);
          }}
        >
          <Trans>Add a network</Trans>
        </Button>
      </Surface>

      <Surface title={t`Sending`} padded>
        <Fields>
          {number("maxRecipientsPerHour", t`Recipients per hour and user`, t`Slows down an account whose password was stolen. With several servers, each one counts on its own.`)}
        </Fields>
      </Surface>

      <Box ref={outcome} tabIndex={-1} sx={{ outline: "none" }}>
      {loadError ? (
        <Alert severity="error" role="alert" sx={{ mb: 2 }} action={reload}>
          {i18n._(problemMessage(loadError))}
        </Alert>
      ) : null}
      {saveError ? (
        <Alert severity="error" role="alert" sx={{ mb: 2 }} action={state.mustReload && !loadError ? reload : undefined}>
          {outcomeUnknown(saveError) ? (
            <Trans>
              The server didn't confirm the change, so it may or may not be saved. Load the current settings to see; that
              replaces what you have here.
            </Trans>
          ) : state.mustReload ? (
            <Trans>
              Someone else changed the settings since you opened this page. Nothing was saved. Load the current settings
              and make your changes again.
            </Trans>
          ) : (
            i18n._(problemMessage(saveError))
          )}
        </Alert>
      ) : null}
      {state.justSaved && (
        <Alert severity="success" role="status" sx={{ mb: 2 }}>
          <Trans>Saved. With several servers, all of them use it within half a minute.</Trans>
        </Alert>
      )}
      </Box>
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, mb: 4 }}>
        <Button
          variant="contained"
          disabled={!canSave(state)}
          onClick={() => {
            started.current = true;
            void controller.save();
          }}
          startIcon={state.saving ? <CircularProgress size={18} color="inherit" /> : null}
        >
          {state.saving ? <Trans>Saving…</Trans> : <Trans>Save</Trans>}
        </Button>
        <Button disabled={!hasUnsaved(state) || locked} onClick={controller.discard}>
          <Trans>Discard changes</Trans>
        </Button>
      </Box>
    </>
  );
}
