import { useLingui } from "@lingui/react/macro";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Collapse from "@mui/material/Collapse";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { SieveDiagnostic, SieveScript } from "@rustpost/jmap-client";
import { MONO_STACK } from "@rustpost/ui";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useToast } from "../../shell/toasts.tsx";
import { useIntlLocale } from "./hooks.ts";
import { diagnosticLine, formatNumber, formatSize, saveFailureText } from "./labels.ts";
import { RULES_SCRIPT_NAME } from "./sieve.ts";
import { SaveError, scriptBytes, type ScriptsStore } from "./store.ts";

const lf = (text: string) => text.replace(/\r\n/g, "\n");

/** The offset of a 1-based line and column in text with LF line ends. */
export function offsetOf(text: string, line: number, column: number): number {
  let offset = 0;
  for (let current = 1; current < line; current++) {
    const next = text.indexOf("\n", offset);
    if (next < 0) return text.length;
    offset = next + 1;
  }
  const end = text.indexOf("\n", offset);
  return Math.min(offset + Math.max(0, column - 1), end < 0 ? text.length : end);
}

/**
 * The raw script editor (sieve.md 7.5): a plain monospace field, Check and
 * Save, and the server's diagnostics as buttons that move the caret. No
 * code-editor library.
 */
export function ScriptEditor({
  store,
  script,
  reason,
  readOnly,
  maxSize,
  onStartOver,
  onBackToRules,
  setDirty,
}: {
  store: ScriptsStore;
  /** Null: a new script (there is none yet). */
  script: SieveScript | null;
  reason: "handWritten" | "changed" | "chosen";
  readOnly: boolean;
  maxSize: number;
  onStartOver: () => void;
  onBackToRules?: () => void;
  setDirty: (dirty: boolean) => void;
}) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const locale = useIntlLocale();
  const toast = useToast();
  const fieldId = useId();
  const labelId = useId();
  const [original, setOriginal] = useState<string | null>(script ? null : "");
  const [text, setText] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<"check" | "save" | null>(null);
  const [result, setResult] = useState<{ errors: SieveDiagnostic[]; warnings: SieveDiagnostic[]; message: string | null; ok: boolean } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [panelOpen, setPanelOpen] = useState(true);
  const area = useRef<HTMLTextAreaElement>(null);
  const checkButton = useRef<HTMLButtonElement>(null);
  const blobId = script?.blobId;

  useEffect(() => {
    if (!script) return;
    let cancelled = false;
    store
      .content(script)
      .then((content) => {
        if (cancelled) return;
        setOriginal(lf(content));
        setText(lf(content));
      })
      .catch(() => !cancelled && setLoadFailed(true));
    return () => {
      cancelled = true;
    };
    // The content belongs to the blob id; a save gives a new one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, blobId]);

  const dirty = original !== null && text !== original;
  useEffect(() => setDirty(dirty), [dirty, setDirty]);

  const size = scriptBytes(text);
  const tooLarge = size > maxSize;
  const sizeText = formatSize(size, locale);
  const maxText = formatSize(maxSize, locale);
  const name = script?.name ?? RULES_SCRIPT_NAME;

  const check = async () => {
    setBusy("check");
    try {
      const outcome = await store.check(text);
      setResult({ errors: outcome.errors, warnings: outcome.warnings, message: outcome.description, ok: outcome.errors.length === 0 && !outcome.description });
      setPanelOpen(true);
    } catch (error) {
      setResult({ errors: [], warnings: [], message: error instanceof SaveError ? saveFailureText(i18n, error.failure, locale, maxSize) : t`The script could not be checked.`, ok: false });
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (readOnly || busy) return;
    setBusy("save");
    try {
      const warnings = await store.saveScript(script, name, text);
      setOriginal(text);
      setResult({ errors: [], warnings, message: null, ok: true });
      toast(t`Script saved`);
    } catch (error) {
      if (error instanceof SaveError && error.failure.kind === "setError" && error.failure.error.type === "invalidSieve") {
        setResult({ errors: error.failure.error.rustpostDiagnostics ?? [], warnings: [], message: error.failure.error.rustpostDiagnostics?.length ? null : (error.failure.error.description ?? null), ok: false });
        setPanelOpen(true);
      } else if (error instanceof SaveError) {
        setResult({ errors: [], warnings: [], message: saveFailureText(i18n, error.failure, locale, maxSize), ok: false });
      } else {
        setResult({ errors: [], warnings: [], message: t`The script could not be saved.`, ok: false });
      }
    } finally {
      setBusy(null);
    }
  };

  const goTo = (diagnostic: SieveDiagnostic) => {
    const element = area.current;
    if (!element) return;
    const offset = offsetOf(text, diagnostic.line, diagnostic.column);
    element.focus();
    element.setSelectionRange(offset, offset);
    const line = formatNumber(diagnostic.line, locale);
    const column = formatNumber(diagnostic.column, locale);
    setAnnouncement(t`Line ${line}, column ${column}`);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      const element = event.currentTarget;
      const start = element.selectionStart;
      const end = element.selectionEnd;
      const next = text.slice(0, start) + "    " + text.slice(end);
      setText(next);
      requestAnimationFrame(() => element.setSelectionRange(start + 4, start + 4));
    } else if (event.key === "Escape") {
      // Leaves the field instead of closing the settings.
      event.preventDefault();
      event.stopPropagation();
      checkButton.current?.focus();
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void save();
    }
  };

  const diagnostics = result ? [...result.errors.map((d) => ({ d, kind: "error" as const })), ...result.warnings.map((d) => ({ d, kind: "warning" as const }))] : [];
  const problems = (
    <Box>
      {result?.message && (
        <Alert severity="error" role="alert" sx={{ mb: 1 }}>
          {result.message}
        </Alert>
      )}
      {result?.ok && diagnostics.length === 0 && (
        <Alert severity="success" sx={{ mb: 1 }}>
          {t`No problems found.`}
        </Alert>
      )}
      {diagnostics.length > 0 && (
        <Box component="ul" aria-label={t`Problems in the script`} sx={{ listStyle: "none", m: 0, p: 0, display: "flex", flexDirection: "column", gap: 0.5 }}>
          {diagnostics.map(({ d, kind }, index) => (
            <li key={`${kind}-${index}`}>
              <Button
                onClick={() => goTo(d)}
                color={kind === "error" ? "error" : "warning"}
                sx={{ justifyContent: "flex-start", textAlign: "start", textTransform: "none", width: "100%" }}
              >
                {kind === "error" ? t`Error:` : t`Warning:`} {diagnosticLine(i18n, d, locale)}
              </Button>
            </li>
          ))}
        </Box>
      )}
    </Box>
  );

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2, height: narrow ? "100%" : undefined }}>
      {reason !== "chosen" && (
        <Alert
          severity="info"
          action={
            !readOnly && (
              <Button color="inherit" size="small" onClick={onStartOver} sx={{ whiteSpace: "nowrap" }}>
                {t`Start over with rules`}
              </Button>
            )
          }
        >
          {reason === "changed"
            ? t`Your rules were changed outside the webmail, so they are shown as a script. You can edit them here, or start over with rules; the script is then kept as a backup.`
            : t`These filters were written by hand or by another program, so they are shown as a script. You can edit them here, or start over with rules; the script is then kept as a backup.`}
        </Alert>
      )}
      {loadFailed && <Alert severity="error">{t`The script could not be loaded.`}</Alert>}
      <Box sx={{ display: "flex", alignItems: "baseline", gap: 2, flexWrap: "wrap" }}>
        <Typography id={labelId} component="label" htmlFor={fieldId} sx={{ fontWeight: 700 }}>
          {t`Script`} <span dir="ltr">{name}</span>
        </Typography>
        <Typography variant="body2" color={tooLarge ? "error" : "text.secondary"}>
          {t`${sizeText} of ${maxText}`}
        </Typography>
        <Box sx={{ flex: 1 }} />
        {onBackToRules && (
          <Button size="small" onClick={onBackToRules}>
            {t`Back to rules`}
          </Button>
        )}
      </Box>
      {original === null && !loadFailed ? (
        <CircularProgress size={24} aria-label={t`Loading`} />
      ) : (
        <Box
          component="textarea"
          ref={area}
          id={fieldId}
          dir="ltr"
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          wrap="off"
          readOnly={readOnly}
          value={text}
          onChange={(event) => setText((event.target as HTMLTextAreaElement).value)}
          onKeyDown={onKeyDown}
          aria-describedby={diagnostics.length > 0 ? `${fieldId}-problems` : undefined}
          sx={{
            width: "100%",
            minHeight: narrow ? "50dvh" : 340,
            flex: narrow ? 1 : undefined,
            resize: "vertical",
            fontFamily: MONO_STACK,
            fontSize: 13,
            lineHeight: 1.55,
            tabSize: 4,
            p: 1.5,
            borderRadius: 2,
            border: `1px solid ${tooLarge ? c.error : c.outline}`,
            backgroundColor: c.surfaceContainerLowest,
            color: c.onSurface,
            outline: "none",
            "&:focus": { borderColor: c.primary, boxShadow: `0 0 0 1px ${c.primary}` },
            "&[readonly]": { backgroundColor: alpha(c.onSurface, 0.04) },
          }}
        />
      )}
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
        <Button ref={checkButton} variant="outlined" onClick={() => void check()} disabled={busy !== null || original === null} sx={{ flex: narrow ? 1 : undefined }}>
          {busy === "check" ? t`Checking…` : t`Check`}
        </Button>
        <Button variant="contained" onClick={() => void save()} disabled={readOnly || busy !== null || original === null || tooLarge || (!dirty && script !== null)} sx={{ flex: narrow ? 1 : undefined }}>
          {busy === "save" ? t`Saving…` : t`Save`}
        </Button>
      </Box>
      <Box id={`${fieldId}-problems`}>
        {narrow && diagnostics.length > 0 ? (
          <>
            <Button onClick={() => setPanelOpen((value) => !value)} endIcon={panelOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />} aria-expanded={panelOpen}>
              {t`Problems (${diagnostics.length})`}
            </Button>
            <Collapse in={panelOpen}>{problems}</Collapse>
          </>
        ) : (
          problems
        )}
      </Box>
      <Box role="status" aria-live="polite" sx={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>
        {announcement}
      </Box>
    </Box>
  );
}
