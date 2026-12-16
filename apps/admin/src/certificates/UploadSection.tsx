import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import UploadFileIcon from "@mui/icons-material/UploadFileOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import TextField from "@mui/material/TextField";
import { ConfirmDialog, MONO_STACK } from "@rustpost/ui";
import { useCallback, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import type { TlsState } from "../api/tls.ts";
import { Surface } from "../components/Surface.tsx";
import { useToast } from "../shell/toasts.tsx";
import type { ControllerState, TlsController } from "./controller.ts";
import { FailureAlert } from "./parts.tsx";

/** PEM text is at most a few kilobytes; a larger file is not a certificate. */
const MAX_FILE_BYTES = 256 * 1024;
const PEM = /-----BEGIN [A-Z0-9 ]+-----/;

function PemField({
  label,
  value,
  onChange,
  error,
  helper,
  disabled,
  chooseLabel,
  onReading,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  helper: string;
  disabled: boolean;
  chooseLabel: string;
  /** A file read started (true) or ended (false). */
  onReading: (reading: boolean) => void;
}) {
  const { t } = useLingui();
  const input = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  // A read that ends after a newer choice or edit is dropped. While one is on
  // its way the form doesn't upload (onReading), so it can't fill the fields
  // the upload cleared either.
  const reads = useRef(0);
  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const ticket = ++reads.current;
    if (file.size > MAX_FILE_BYTES) {
      // This choice replaces a read on its way: that one no longer counts.
      onReading(false);
      setFileError(t`This file is too large to be a PEM file.`);
      return;
    }
    setFileError(null);
    onReading(true);
    let text: string;
    try {
      text = await file.text();
    } catch {
      if (ticket !== reads.current) return;
      onReading(false);
      setFileError(t`The file couldn't be read.`);
      return;
    }
    if (ticket !== reads.current) return;
    onReading(false);
    onChange(text);
  };
  return (
    <Box>
      <TextField
        label={label}
        value={value}
        onChange={(event) => {
          reads.current += 1;
          onReading(false);
          setFileError(null);
          onChange(event.target.value);
        }}
        error={Boolean(error ?? fileError)}
        helperText={error ?? fileError ?? helper}
        disabled={disabled}
        multiline
        minRows={4}
        maxRows={10}
        fullWidth
        slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none", autoCorrect: "off", style: { fontFamily: MONO_STACK, fontSize: 12 } } }}
      />
      <input ref={input} type="file" accept=".pem,.crt,.cer,.key,text/plain" hidden onChange={(event) => void choose(event)} />
      <Button size="small" startIcon={<UploadFileIcon />} onClick={() => input.current?.click()} disabled={disabled} sx={{ mt: 0.5 }}>
        {chooseLabel}
      </Button>
    </Box>
  );
}

/** A certificate and key from elsewhere, pasted or read from files. */
export function UploadSection({ tls, state, controller }: { tls: TlsState; state: ControllerState; controller: TlsController }) {
  const { t, i18n } = useLingui();
  const toast = useToast();
  const [cert, setCert] = useState("");
  const [key, setKey] = useState("");
  const [errors, setErrors] = useState<{ cert?: MessageDescriptor; key?: MessageDescriptor }>({});
  const uploading = state.busy === "upload";
  const failure = state.failure?.action === "upload" ? state.failure.error : null;
  const confirming = state.keyChange;

  // File reads on their way: no upload until they end (it would send the field's older text).
  const [reading, setReading] = useState({ cert: false, key: false });
  const certReading = useCallback((now: boolean) => setReading((was) => (was.cert === now ? was : { ...was, cert: now })), []);
  const keyReading = useCallback((now: boolean) => setReading((was) => (was.key === now ? was : { ...was, key: now })), []);
  const busyReading = reading.cert || reading.key;

  const done = () => {
    setCert("");
    setKey("");
    // Stored: the certificate section says when the server presents it (pendingGeneration).
    toast(t`Certificate stored. The section above says when the server presents it.`);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next: typeof errors = {};
    if (!PEM.test(cert)) next.cert = msg`Paste the certificate chain in PEM form, starting with -----BEGIN CERTIFICATE-----.`;
    if (!PEM.test(key)) next.key = msg`Paste the private key in PEM form, starting with -----BEGIN PRIVATE KEY----- or similar.`;
    setErrors(next);
    if (next.cert || next.key || busyReading) return;
    if ((await controller.run({ kind: "upload", cert, key, confirmKeyChange: false })) === "done") done();
  };

  const confirm = async () => {
    if ((await controller.confirmKeyChange()) === "done") done();
  };

  const message = (descriptor: MessageDescriptor | undefined) => (descriptor ? i18n._(descriptor) : undefined);

  return (
    <Surface
      title={t`Upload a certificate`}
      description={
        tls.source === "acme" ? (
          <Trans>Uploading a certificate stops the automatic renewals: you then have to upload the next one before this one expires.</Trans>
        ) : (
          <Trans>A certificate you got elsewhere, with its private key. The server checks that they match and name this server before it uses them.</Trans>
        )
      }
      padded
    >
      <Box component="form" onSubmit={(event) => void submit(event)} noValidate aria-label={t`Upload a certificate`} sx={{ display: "grid", gap: 2 }}>
        <PemField
          label={t`Certificate chain (PEM)`}
          value={cert}
          onChange={(value) => {
            setCert(value);
            setErrors((now) => ({ ...now, cert: undefined }));
          }}
          error={message(errors.cert)}
          helper={t`The server's certificate first, then the intermediate ones, as in fullchain.pem.`}
          disabled={uploading}
          chooseLabel={t`Read the certificate from a file`}
          onReading={certReading}
        />
        <PemField
          label={t`Private key (PEM)`}
          value={key}
          onChange={(value) => {
            setKey(value);
            setErrors((now) => ({ ...now, key: undefined }));
          }}
          error={message(errors.key)}
          helper={t`Unencrypted, as in privkey.pem. It is stored in the server's database.`}
          disabled={uploading}
          chooseLabel={t`Read the key from a file`}
          onReading={keyReading}
        />
        {failure && !confirming ? <FailureAlert error={failure} onClose={() => controller.dismissFailure("upload")} /> : null}
        <Box>
          <Button
            type="submit"
            variant="contained"
            disabled={state.busy !== null || busyReading}
            startIcon={uploading && !confirming ? <CircularProgress size={16} color="inherit" aria-hidden /> : null}
          >
            <Trans>Upload certificate</Trans>
          </Button>
        </Box>
      </Box>
      <ConfirmDialog
        open={Boolean(confirming)}
        title={t`Use a certificate no TLSA record accepts?`}
        confirmLabel={t`Use it anyway`}
        destructive
        busy={uploading}
        error={failure && confirming ? <FailureAlert error={failure} /> : null}
        onConfirm={() => void confirm()}
        onClose={controller.cancelKeyChange}
      >
        <p>
          <Trans>
            No published TLSA record accepts this certificate (or the server couldn't look them up). DANE senders may
            defer mail until the records are updated.
          </Trans>
        </p>
        <p>
          <Trans>
            The safe order: publish a TLSA record that accepts the new certificate (for a new key, its 3 1 1 record)
            next to the current one, then wait for as long as
            the old TLSA records' TTL was before you added it (lowering the TTL only counts once the old value has
            passed), then upload. Remove the old record only once the new certificate is served here, and its TTL after
            that. Nothing was changed yet.
          </Trans>
        </p>
      </ConfirmDialog>
    </Surface>
  );
}
