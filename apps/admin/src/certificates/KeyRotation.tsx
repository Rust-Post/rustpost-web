import { Trans, useLingui } from "@lingui/react/macro";
import AddIcon from "@mui/icons-material/Add";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Typography from "@mui/material/Typography";
import { ConfirmDialog, MONO_STACK } from "@rustpost/ui";
import { useState, type ReactNode } from "react";
import { problemCode } from "../api/http.ts";
import { tlsaName, type TlsState } from "../api/tls.ts";
import { Surface } from "../components/Surface.tsx";
import { useNow } from "../components/useNow.ts";
import { formatDateTime, formatRelativeDays } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { useToast } from "../shell/toasts.tsx";
import type { ActionKind, ControllerState, TlsController } from "./controller.ts";
import { FailureAlert, RecordValue } from "./parts.tsx";
import { KEY_TYPES } from "./text.ts";

const KEY_ACTIONS: ActionKind[] = ["stageKey", "switchKey", "discardKey"];

/**
 * Changing the certificate's key without breaking DANE (server docs/acme.md,
 * section 6): stage a new key, publish its TLSA record, wait, switch.
 */
export function KeyRotation({ tls, state, controller }: { tls: TlsState; state: ControllerState; controller: TlsController }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const toast = useToast();
  const now = useNow(15_000);
  /** The staged key the dialog asks about, as shown when it opened. */
  const [discarding, setDiscarding] = useState<{ tlsa: string } | null>(null);
  const { current, next } = tls.keys;
  const failure = state.failure && KEY_ACTIONS.includes(state.failure.action) ? state.failure : null;
  const busy = (action: ActionKind) => state.busy === action;
  const spinner = (action: ActionKind) => (busy(action) ? <CircularProgress size={16} color="inherit" aria-hidden /> : null);
  const keyType = (value: string) => (KEY_TYPES[value] ? i18n._(KEY_TYPES[value]!) : value);
  const recordName = tlsaName(tls.hostname);
  const currentType = current ? keyType(current.keyType) : "";
  const currentMade = current ? formatDateTime(current.createdAt, intl) : "";
  const nextType = next ? keyType(next.keyType) : "";
  const nextMade = next ? formatDateTime(next.createdAt, intl) : "";

  const stage = async () => {
    if ((await controller.run({ kind: "stageKey" })) === "done") toast(t`New key made. Publish its TLSA record next.`);
  };
  const switchKey = async () => {
    // Bound to the key shown: another key staged meanwhile is refused (tls.key_changed).
    if ((await controller.run({ kind: "switchKey", tlsa: next?.tlsa ?? null })) === "done") {
      toast(t`Switched. The server gets a certificate with the new key now.`);
    }
  };
  const discard = async () => {
    if (!discarding) return;
    // The key the administrator confirmed, not one a poll brought in meanwhile (tls.key_changed then).
    const outcome = await controller.run({ kind: "discardKey", tlsa: discarding.tlsa });
    if (outcome === "done") {
      setDiscarding(null);
      toast(t`New key discarded. Remove its TLSA record from DNS if you published it.`);
    } else if (problemCode(controller.getState().failure?.error) === "tls.key_changed") {
      // The dialog asked about a key that is gone: close it; the page shows the one staged now.
      setDiscarding(null);
    }
  };

  // The dialog closes once the key is gone, also when its answer was lost.
  if (discarding && !next) setDiscarding(null);

  // The current key isn't the served certificate's yet: only a served
  // certificate with the new key allows removing the old record.
  const served = tls.certificate?.tlsa ?? null;
  const deploying = Boolean(current?.tlsa && served && current.tlsa !== served);
  // The server stages and switches keys only for automatic certificates (tls.not_acme).
  const rotating = tls.source === "acme";
  const discardButton = (
    <Button
      color="error"
      startIcon={<DeleteOutlineIcon />}
      onClick={() => {
        // A new dialog starts without the error of the last attempt.
        if (failure?.action === "discardKey") controller.dismissFailure();
        if (next?.tlsa) setDiscarding({ tlsa: next.tlsa });
      }}
      // Both name the key by its TLSA record; without one the server refuses.
      disabled={state.busy !== null || !next?.tlsa}
    >
      <Trans>Discard the new key</Trans>
    </Button>
  );

  let wait: ReactNode;
  // The server sets the time only once the switch is allowed (docs/acme.md,
  // section 11), so the client's clock doesn't decide.
  const allowed = Boolean(next?.switchAllowedAt);
  if (next) {
    const seen = next.firstSeenInDns ? formatDateTime(next.firstSeenInDns, intl) : "";
    const since = next.firstSeenInDns ? formatRelativeDays(next.firstSeenInDns, intl, now) : "";
    if (allowed) {
      wait = next.firstSeenInDns ? (
        <Trans>The record was found in DNS on {seen} and has been there long enough. You can switch now.</Trans>
      ) : (
        <Trans>No TLSA record is published for this server, so there is nothing to wait for. You can switch now.</Trans>
      );
    } else if (next.firstSeenInDns) {
      wait = (
        <Trans>
          The record was found in DNS on {seen} ({since}). The switch is allowed once it has been there for a day and
          for its TTL; this page asks the server again every minute.
        </Trans>
      );
    } else {
      wait = (
        <Trans>
          Waiting for the record to show up in DNS. Every minute this page asks the server, which then looks the record
          up with DNSSEC; once it has been there for a day and for its TTL, the switch is allowed.
        </Trans>
      );
    }
  }

  return (
    <Surface
      title={t`Key rotation`}
      description={
        <Trans>
          Renewals keep the certificate's key, so a TLSA record keeps matching. To change the key, stage a new one,
          publish its TLSA record next to the current one, and switch once DNS has it.
        </Trans>
      }
      padded
    >
      {deploying && (
        <Alert severity="info" role="status" sx={{ mb: 2 }}>
          <Trans>
            The server is getting a certificate with the new key, and still serves the one with the old key. Keep the
            TLSA records of both keys until the new certificate is served here, and remove the old one only a TTL
            after that.
          </Trans>
        </Alert>
      )}
      {current && (
        <Box sx={{ mb: 3 }}>
          <Typography component="h3" sx={{ fontWeight: 700, mb: 0.5 }}>
            <Trans>Current key ({currentType}, made {currentMade})</Trans>
          </Typography>
          <RecordValue
            name={recordName}
            value={current.tlsa}
            copyName={t`Copy the name of the current key's TLSA record`}
            copyValue={t`Copy the value of the current key's TLSA record`}
          />
        </Box>
      )}
      {!rotating ? (
        <>
          <Typography variant="body2" color="text.secondary">
            <Trans>
              Changing the key is part of automatic certificates. An uploaded certificate brings its own key: upload one
              with the new key instead.
            </Trans>
          </Typography>
          {next && (
            <Box sx={{ mt: 2 }}>
              <Typography sx={{ fontWeight: 700 }}>
                <Trans>A new key staged earlier</Trans>
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                <Trans>
                  It can't be switched to while the certificate isn't automatic. Discard it, and remove its TLSA record
                  from DNS if you published it.
                </Trans>
              </Typography>
              <RecordValue
                name={recordName}
                value={next.tlsa}
                copyName={t`Copy the name of the new key's TLSA record`}
                copyValue={t`Copy the value of the new key's TLSA record`}
              />
              <Box sx={{ mt: 1 }}>{discardButton}</Box>
            </Box>
          )}
        </>
      ) : !next ? (
        <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
          <Button variant="outlined" startIcon={spinner("stageKey") ?? <AddIcon />} onClick={() => void stage()} disabled={state.busy !== null}>
            <Trans>Make a new key</Trans>
          </Button>
          <Typography variant="body2" color="text.secondary">
            <Trans>Nothing changes until you switch: the new key waits, unused.</Trans>
          </Typography>
        </Box>
      ) : (
        <Box component="ol" aria-label={t`Steps to change the key`} sx={{ m: 0, pl: 3, display: "grid", gap: 2 }}>
          <li>
            <Typography sx={{ fontWeight: 700 }}>
              <Trans>Publish the new key's TLSA record</Trans>
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
              <Trans>
                A new {nextType} key was made on {nextMade}. Add this record next to the
                current one; don't remove the current one yet.
              </Trans>
            </Typography>
            <RecordValue
              name={recordName}
              value={next.tlsa}
              copyName={t`Copy the name of the new key's TLSA record`}
              copyValue={t`Copy the value of the new key's TLSA record`}
            />
          </li>
          <li>
            <Typography sx={{ fontWeight: 700 }}>
              <Trans>Wait until DNS has it</Trans>
            </Typography>
            <Typography variant="body2" color="text.secondary" role="status">
              {wait}
            </Typography>
          </li>
          <li>
            <Typography sx={{ fontWeight: 700 }}>
              <Trans>Switch to the new key</Trans>
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
              <Trans>
                The server then gets a certificate with the new key. Keep the old TLSA record until this page shows that
                certificate as served, and for its TTL after that.
              </Trans>
            </Typography>
            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
              <Button
                variant="contained"
                startIcon={spinner("switchKey") ?? <SwapHorizIcon />}
                onClick={() => void switchKey()}
                disabled={!allowed || state.busy !== null || !next.tlsa}
              >
                <Trans>Switch now</Trans>
              </Button>
              {discardButton}
            </Box>
          </li>
        </Box>
      )}
      {failure && !discarding ? <FailureAlert error={failure.error} onClose={controller.dismissFailure} sx={{ mt: 2 }} /> : null}
      <ConfirmDialog
        open={discarding !== null}
        title={t`Discard the new key?`}
        confirmLabel={t`Discard key`}
        destructive
        busy={busy("discardKey")}
        error={failure?.action === "discardKey" ? <FailureAlert error={failure.error} /> : null}
        onConfirm={() => void discard()}
        onClose={() => setDiscarding(null)}
      >
        <Typography component="p" sx={{ mb: 1 }}>
          <Trans>The new key with this TLSA record:</Trans>
        </Typography>
        <Box component="p" dir="ltr" sx={{ fontFamily: MONO_STACK, fontSize: 13, overflowWrap: "anywhere", textAlign: "start", mt: 0 }}>
          {discarding?.tlsa}
        </Box>
        <Trans>The certificate keeps its current key. If you already published the new key's TLSA record, remove it from DNS.</Trans>
      </ConfirmDialog>
    </Surface>
  );
}
