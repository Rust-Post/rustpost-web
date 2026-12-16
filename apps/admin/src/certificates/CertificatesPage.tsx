import { Trans, useLingui } from "@lingui/react/macro";
import RefreshIcon from "@mui/icons-material/Refresh";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Skeleton from "@mui/material/Skeleton";
import { PageHeader } from "@rustpost/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ProblemError } from "@rustpost/jmap-client";
import { tlsApi, type TlsState } from "../api/tls.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { Surface } from "../components/Surface.tsx";
import { useLocale } from "../i18n/i18n.tsx";
import { NotFoundPage } from "../shell/SimplePages.tsx";
import { AcmeSection } from "./AcmeSection.tsx";
import { TlsController, type ControllerState, type Mutation, type TlsIo } from "./controller.ts";
import { KeyRotation } from "./KeyRotation.tsx";
import { ServedCertificate } from "./ServedCertificate.tsx";
import { FailureAlert } from "./parts.tsx";
import { noteFailure, tlsProblem } from "./text.ts";
import { UploadSection } from "./UploadSection.tsx";

function send(mutation: Mutation, signal: AbortSignal) {
  switch (mutation.kind) {
    case "acme":
      return tlsApi.setAcme(mutation.settings, signal);
    case "renew":
      return tlsApi.renew(signal);
    case "upload":
      return tlsApi.upload({ cert: mutation.cert, key: mutation.key, confirmKeyChange: mutation.confirmKeyChange }, signal);
    case "stageKey":
      return tlsApi.stageKey(signal);
    case "switchKey":
      return tlsApi.switchKey(mutation.tlsa, signal);
    case "discardKey":
      return tlsApi.discardKey(mutation.tlsa, signal);
  }
}

const io: TlsIo = {
  get: (signal) => tlsApi.get(signal).catch(noteFailure),
  mutate: (mutation, signal) => send(mutation, signal).catch(noteFailure),
  preflight: (names, signal) => tlsApi.preflight(names, signal).catch(noteFailure),
};

/** The page's controller, started while the page is shown. */
function useTlsController() {
  const [controller] = useState(() => new TlsController(io));
  useEffect(() => controller.start(), [controller]);
  // A hidden tab isn't polled (rule 7).
  useEffect(() => {
    const update = () => controller.setVisible(document.visibilityState !== "hidden");
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [controller]);
  const state = useSyncExternalStore(controller.subscribe, controller.getState);

  // A 401 or 403 may mean the session changed in another tab: the session
  // gate looks into it once per failure (see useAuthLost).
  const authLost = useAuthLost();
  const seen = useRef(new WeakSet<object>());
  const errors = [state.loadError, state.failure?.error, state.preflight.error];
  const [loadError, failureError, checkError] = errors;
  useEffect(() => {
    for (const error of [loadError, failureError, checkError]) {
      if (!(error instanceof ProblemError) || seen.current.has(error)) continue;
      seen.current.add(error);
      authLost(error);
    }
  }, [loadError, failureError, checkError, authLost]);
  return { controller, state };
}

/** The key section: its steps for automatic certificates; otherwise the keys there are, and a staged key's discard. */
const keysShown = (tls: TlsState) => tls.source === "acme" || Boolean(tls.keys.next) || Boolean(tls.keys.current);

/**
 * A failed change whose section the state read after it hides (the file took
 * over, the key or the ACME settings went away): shown at the top instead.
 */
function hiddenFailure(tls: TlsState, state: ControllerState): boolean {
  const action = state.failure?.action;
  if (!action) return false;
  if (!tls.editable) return true;
  if (action === "renew") return !tls.acme;
  if (action === "stageKey" || action === "switchKey" || action === "discardKey") return !keysShown(tls);
  return false;
}

/**
 * The server's TLS certificate (server docs/acme.md, section 11): what is
 * served, automatic certificates from an ACME authority, an upload, and the
 * key rotation. The certificate is the server's, so only server admins get
 * here; to anyone else the page does not exist.
 */
export function CertificatesPage() {
  const { can } = useSession();
  if (!can.serverAdmin) return <NotFoundPage />;
  return <Certificates />;
}

function Certificates() {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const { controller, state } = useTlsController();
  const { tls } = state;

  return (
    <>
      <PageHeader
        title={t`Certificates`}
        description={t`The certificate this server presents to mail apps, browsers and other mail servers, for every protocol.`}
        actions={
          tls ? (
            <Button variant="outlined" startIcon={<RefreshIcon />} onClick={controller.refresh} disabled={state.loading || state.busy !== null}>
              <Trans>Refresh</Trans>
            </Button>
          ) : null
        }
      />
      {state.loadError ? (
        <Alert
          severity={tls ? "warning" : "error"}
          role="alert"
          sx={{ mb: 2 }}
          action={
            <Button color="inherit" size="small" onClick={controller.refresh} disabled={state.loading}>
              <Trans>Try again</Trans>
            </Button>
          }
        >
          {tls ? <Trans>Couldn't get the latest state. The page shows what was known before.</Trans> : null}{" "}
          {tlsProblem(state.loadError, i18n, intl, false)}
        </Alert>
      ) : null}
      {tls && hiddenFailure(tls, state) ? <FailureAlert error={state.failure!.error} onClose={() => controller.dismissFailure(state.failure!.action)} sx={{ mb: 2 }} /> : null}
      {!tls ? (
        state.loadError ? null : (
          <Surface title={t`Served certificate`} padded>
            <Box aria-busy="true" aria-label={t`Loading`}>
              <Skeleton height={32} />
              <Skeleton height={32} />
              <Skeleton height={32} />
            </Box>
          </Surface>
        )
      ) : (
        <>
          <ServedCertificate tls={tls} />
          {tls.editable && (
            <>
              <AcmeSection tls={tls} state={state} controller={controller} />
              <UploadSection tls={tls} state={state} controller={controller} />
              {keysShown(tls) && <KeyRotation tls={tls} state={state} controller={controller} />}
            </>
          )}
        </>
      )}
    </>
  );
}
