import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import DownloadIcon from "@mui/icons-material/DownloadOutlined";
import UploadFileIcon from "@mui/icons-material/UploadFileOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import { ConfirmDialog } from "@rustpost/ui";
import { ProblemError } from "@rustpost/jmap-client";
import { useId, useState } from "react";
import { antispamApi, type NewSenderEntry, type SenderKind, type SenderList } from "../../api/antispam.ts";
import { engineApi, type ImportResult } from "../../api/engine.ts";
import { fieldErrors } from "../../api/http.ts";
import { useAuthLost } from "../../auth/session.tsx";
import { Surface } from "../../components/Surface.tsx";
import { useToast } from "../../shell/toasts.tsx";
import { useEngine } from "./EngineContext.tsx";
import { EngineSection } from "./EngineSection.tsx";
import { isDirty } from "./settingsController.ts";
import { engineFieldMessage, engineProblem } from "./text.ts";
import { timed } from "./timed.ts";

const EXPORT_NAME = "rustpost-spam-config.json";

type SenderStatus = { state: "idle" } | { state: "busy" } | { state: "added" } | { state: "failed"; message: MessageDescriptor };

/** A sender of the imported document, as the senders API takes it; null when it is not one. */
export function senderFrom(value: unknown): NewSenderEntry | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as Record<string, unknown>;
  const list = entry.list;
  const kind = entry.kind;
  if ((list !== "allow" && list !== "block") || (kind !== "address" && kind !== "domain" && kind !== "ip") || typeof entry.value !== "string")
    return null;
  const sender: NewSenderEntry = { list: list as SenderList, kind: kind as SenderKind, value: entry.value };
  if (list === "block" && (entry.action === "reject" || entry.action === "junk")) sender.action = entry.action;
  if (typeof entry.note === "string" && entry.note) sender.note = entry.note;
  return sender;
}

function Senders({ senders }: { senders: unknown[] }) {
  const { t, i18n } = useLingui();
  const authLost = useAuthLost();
  const entries = senders.map(senderFrom);
  const [status, setStatus] = useState<SenderStatus[]>(() => entries.map(() => ({ state: "idle" })));
  const add = async (index: number) => {
    const entry = entries[index];
    if (!entry) return;
    setStatus((previous) => previous.map((item, at) => (at === index ? { state: "busy" } : item)));
    let next: SenderStatus;
    try {
      await timed((signal) => antispamApi.createSender(entry, signal));
      next = { state: "added" };
    } catch (failure) {
      if (authLost(failure)) return;
      const field = fieldErrors(failure)[0];
      next = {
        state: "failed",
        message: field ? engineFieldMessage(field.code) : failure instanceof ProblemError ? engineProblem(failure) : engineProblem(failure),
      };
    }
    setStatus((previous) => previous.map((item, at) => (at === index ? next : item)));
  };
  const addAll = async () => {
    // One at a time, in order, so a full list stops cleanly.
    for (let index = 0; index < entries.length; index++) {
      if (status[index]?.state === "added") continue;
      await add(index);
    }
  };
  const pending = status.filter((item) => item.state === "idle" || item.state === "failed").length;
  return (
    <>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap", mt: 2, mb: 1 }}>
        <Typography variant="subtitle2" component="h3" sx={{ flex: "1 1 auto" }}>
          <Trans>Allowed and blocked senders in the file</Trans>
        </Typography>
        <Button variant="outlined" onClick={() => void addAll()} disabled={pending === 0 || status.some((item) => item.state === "busy")}>
          <Trans>Add all</Trans>
        </Button>
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        <Trans>They are not imported on their own: add the ones you want. A sender already on a list is reported, not added twice.</Trans>
      </Typography>
      <TableContainer>
        <Table size="small" aria-label={t`Senders in the file`}>
          <TableHead>
            <TableRow>
              <TableCell>
                <Trans>Sender</Trans>
              </TableCell>
              <TableCell>
                <Trans>List</Trans>
              </TableCell>
              <TableCell align="right">
                <Trans>Status</Trans>
              </TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {entries.map((entry, index) => {
              const item = status[index] ?? { state: "idle" };
              return (
                <TableRow key={index}>
                  <TableCell>
                    <span dir="ltr">{entry?.value ?? t`(not a sender)`}</span>
                  </TableCell>
                  <TableCell>{entry ? (entry.list === "allow" ? t`Allowed` : t`Blocked`) : "–"}</TableCell>
                  <TableCell align="right">
                    {!entry ? (
                      t`Skipped`
                    ) : item.state === "added" ? (
                      t`Added`
                    ) : item.state === "busy" ? (
                      <CircularProgress size={16} aria-label={t`Adding`} />
                    ) : (
                      <>
                        {item.state === "failed" && (
                          <Typography variant="body2" color="error" component="span" sx={{ marginInlineEnd: 1 }}>
                            {i18n._(item.message)}
                          </Typography>
                        )}
                        <Button size="small" onClick={() => void add(index)} aria-label={t`Add ${entry.value}`}>
                          <Trans>Add</Trans>
                        </Button>
                      </>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </>
  );
}

function Backup() {
  const { t, i18n } = useLingui();
  const toast = useToast();
  const authLost = useAuthLost();
  const fileId = useId();
  const { controller, state } = useEngine();
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);
  const [chosen, setChosen] = useState<{ name: string; value: unknown } | null>(null);
  const [readError, setReadError] = useState<MessageDescriptor | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<{ message: MessageDescriptor; fields: string[] } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const dirty = isDirty(state);

  const download = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const blob = await timed((signal) => engineApi.exportDocument(signal));
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.setAttribute("download", EXPORT_NAME);
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) {
      if (!authLost(failure)) setExportError(failure);
    } finally {
      setExporting(false);
    }
  };
  const doImport = async () => {
    if (!chosen || !state.base) return;
    setImporting(true);
    setImportError(null);
    try {
      const answer = await timed((signal) => engineApi.importDocument(chosen.value, state.base!.version, signal));
      setResult(answer);
      setChosen(null);
      toast(t`Configuration imported.`);
      void controller.load();
    } catch (failure) {
      if (authLost(failure)) return;
      // Someone saved since the settings were loaded: load them, so the next try is based on theirs.
      if (failure instanceof ProblemError && failure.code === "engine.settings_changed") void controller.load();
      const fields = fieldErrors(failure);
      setImportError({
        message: fields.length > 0 ? engineFieldMessage(fields[0]!.code) : engineProblem(failure),
        fields: fields.map((entry) => `${entry.field}: ${i18n._(engineFieldMessage(entry.code))}`),
      });
    } finally {
      setImporting(false);
    }
  };

  return (
    <>
      <Surface
        title={t`Export`}
        description={t`One JSON file with the content filter's settings, the domains' policies and the allowed and blocked senders. The Rspamd password is left out.`}
        padded
      >
        <Button
          variant="outlined"
          startIcon={exporting ? <CircularProgress size={16} color="inherit" /> : <DownloadIcon />}
          onClick={() => void download()}
          disabled={exporting}
        >
          <Trans>Download the configuration</Trans>
        </Button>
        {exportError ? (
          <Alert severity="error" role="alert" sx={{ mt: 2 }}>
            {i18n._(engineProblem(exportError))}
          </Alert>
        ) : null}
      </Surface>
      <Surface
        title={t`Import`}
        description={t`Replaces the content filter's settings and the policies of the domains this server hosts with those of a file exported here or on another server.`}
        padded
      >
        {dirty && (
          <Alert severity="warning" role="status" sx={{ mb: 2 }}>
            <Trans>You have unsaved changes in the content filter. Save or discard them before importing.</Trans>
          </Alert>
        )}
        <Button component="label" htmlFor={fileId} variant="outlined" startIcon={<UploadFileIcon />} disabled={dirty || importing}>
          <Trans>Choose a file to import</Trans>
          <input
            id={fileId}
            type="file"
            accept=".json,application/json"
            hidden
            disabled={dirty || importing}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              setReadError(null);
              setResult(null);
              setImportError(null);
              try {
                setChosen({ name: file.name, value: JSON.parse(await file.text()) as unknown });
              } catch {
                setReadError(engineFieldMessage("format.unknown"));
              }
            }}
          />
        </Button>
        {readError && (
          <Alert severity="error" role="alert" sx={{ mt: 2 }}>
            {i18n._(readError)}
          </Alert>
        )}
        {result && (
          <Box role="region" aria-label={t`Import result`} sx={{ mt: 2 }}>
            <Alert severity="success">
              <Trans>Imported: the settings and {result.domainPolicies} domain policies.</Trans>
            </Alert>
            {result.rspamdPasswordCleared && (
              <Alert severity="warning" sx={{ mt: 1 }}>
                <Trans>The file names another Rspamd host, so no saved password goes to it. Set the Rspamd password again in the Rspamd tab.</Trans>
              </Alert>
            )}
            {result.skippedDomains.length > 0 && (
              <Alert severity="warning" sx={{ mt: 1 }}>
                <Trans>These domains are not on this server, so their policies were skipped:</Trans>{" "}
                <span dir="ltr">{result.skippedDomains.join(", ")}</span>
              </Alert>
            )}
            {result.senders.length > 0 && <Senders senders={result.senders} />}
          </Box>
        )}
      </Surface>
      <ConfirmDialog
        open={chosen !== null}
        title={t`Import this configuration?`}
        confirmLabel={t`Import`}
        destructive
        busy={importing}
        error={
          importError ? (
            <Alert severity="error" role="alert">
              {i18n._(importError.message)}
              {importError.fields.length > 1 && (
                <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                  {importError.fields.map((line) => (
                    <li key={line} dir="ltr">
                      {line}
                    </li>
                  ))}
                </Box>
              )}
            </Alert>
          ) : undefined
        }
        onClose={() => {
          setChosen(null);
          setImportError(null);
        }}
        onConfirm={() => void doImport()}
      >
        <Trans>
          The settings of <span dir="auto">{chosen?.name}</span> replace the current ones on every server, and the domains in it get its policies.
          This can't be undone, so download the current configuration first if you may want it back.
        </Trans>
      </ConfirmDialog>
    </>
  );
}

/** Download the configuration, and import one. */
export function BackupPanel() {
  return (
    <EngineSection>
      <Backup />
    </EngineSection>
  );
}
