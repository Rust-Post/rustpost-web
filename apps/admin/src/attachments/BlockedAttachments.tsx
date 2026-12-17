import { Trans, useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormLabel from "@mui/material/FormLabel";
import IconButton from "@mui/material/IconButton";
import Radio from "@mui/material/Radio";
import RadioGroup from "@mui/material/RadioGroup";
import Skeleton from "@mui/material/Skeleton";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { ATTACHMENT_LIMITS, attachmentsApi, parseExtensions } from "../api/attachments.ts";
import { problemMessage } from "../api/problems.ts";
import { useAuthLost } from "../auth/session.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { Surface } from "../components/Surface.tsx";
import { formatDateTime } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { useToast } from "../shell/toasts.tsx";
import {
  AttachmentsController,
  isDirty,
  RequestTimeout,
  type AttachmentsIo,
  type AttachmentsState,
  type Conflict,
  type SaveFailure,
} from "./controller.ts";
import { changesOf, type Changes } from "./draft.ts";

const io: AttachmentsIo = { get: attachmentsApi.get, update: attachmentsApi.update };

const DEFAULTS = "defaults";
const CUSTOM = "custom";

/** A short list of extensions, as the form writes them: ".exe, .js". */
const dotted = (extensions: readonly string[]) => extensions.map((extension) => `.${extension}`).join(", ");

/** Read-only chips of a list of extensions. */
function ExtensionList({ extensions, label }: { extensions: readonly string[]; label: string }) {
  return (
    <Box component="ul" aria-label={label} sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, listStyle: "none", p: 0, m: 0 }}>
      {extensions.map((extension) => (
        <li key={extension}>
          <Chip size="small" variant="outlined" label={`.${extension}`} dir="ltr" />
        </li>
      ))}
    </Box>
  );
}

/** What the administrator changed before another administrator's save got in (rule 4 of the controller). */
function ConflictAlert({
  conflict,
  loaded,
  ready,
  onReapply,
  onDiscard,
}: {
  conflict: Conflict;
  /** The policy saved now is shown. */
  loaded: boolean;
  ready: boolean;
  onReapply: () => void;
  onDiscard: () => void;
}) {
  const { t } = useLingui();
  const ref = useRef<HTMLDivElement>(null);
  // The form goes away while the saved policy is read: keyboard users land here, not on the page.
  useEffect(() => ref.current?.focus(), []);
  const changes: Changes = changesOf(conflict.from, conflict.mine);
  const lines: string[] = [];
  if (changes.enabled !== undefined) lines.push(changes.enabled ? t`Turn blocking on` : t`Turn blocking off`);
  if (changes.useDefaults !== undefined) lines.push(changes.useDefaults ? t`Use the default list` : t`Use a custom list`);
  const added = dotted(changes.added);
  const removed = dotted(changes.removed);
  if (changes.added.length > 0) lines.push(t`Add ${added}`);
  if (changes.removed.length > 0) lines.push(t`Remove ${removed}`);
  if (changes.blockEncrypted !== undefined) {
    lines.push(changes.blockEncrypted ? t`Block password-protected archives` : t`Allow password-protected archives`);
  }
  return (
    <Alert
      ref={ref}
      tabIndex={-1}
      severity="warning"
      sx={{ mb: 2 }}
      action={
        <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5, alignItems: "flex-end" }}>
          <Button color="inherit" size="small" onClick={onReapply} disabled={!ready}>
            <Trans>Reapply my changes</Trans>
          </Button>
          <Button color="inherit" size="small" onClick={onDiscard}>
            <Trans>Discard them</Trans>
          </Button>
        </Box>
      }
    >
      <AlertTitle>
        <Trans>Another administrator changed these settings</Trans>
      </AlertTitle>
      {loaded ? (
        <Trans>
          They saved while you were editing, so your changes were not saved. The form now shows what is saved. Reapply
          or discard your changes before saving again. Your changes were:
        </Trans>
      ) : (
        <Trans>They saved while you were editing, so your changes were not saved. Your changes were:</Trans>
      )}
      <Box component="ul" sx={{ my: 0.5, pl: 2.5 }}>
        {lines.map((line) => (
          <li key={line} dir="auto">
            {line}
          </li>
        ))}
      </Box>
    </Alert>
  );
}

function listError(failure: SaveFailure | null, i18nText: { invalid: (extension: string | null) => string; range: string; other: string }): string | null {
  const list = failure?.list;
  if (!list) return null;
  if (list.code === "extension.invalid") return i18nText.invalid(list.extension);
  if (list.code === "value.range") return i18nText.range;
  return i18nText.other;
}

/** The form of one domain. It unmounts when the domain changes, so what is typed stays with its domain. */
function AttachmentsForm({ name, state, controller }: { name: string; state: AttachmentsState; controller: AttachmentsController }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const toast = useToast();
  const labelId = useId();
  const [text, setText] = useState("");
  const [typedError, setTypedError] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  /** After a removal, focus goes to the remove button that took its place. */
  const focusAfter = useRef<number | null>(null);
  const { draft, saved, saving, saveFailure, conflict } = state;
  const custom = draft?.custom;
  useEffect(() => {
    const index = focusAfter.current;
    if (index === null) return;
    focusAfter.current = null;
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [];
    const target = buttons[Math.min(index, buttons.length - 1)] ?? document.getElementById(`attachments-add-${name}`);
    target?.focus();
  }, [custom, name]);
  if (!draft || !saved) return null;
  const busy = saving;
  // Typed but not added yet counts when it changes the list: saving adds it first.
  const typed = draft.useDefaults ? null : parseExtensions(text);
  const typedChanges = typed !== null && (typed.invalid !== null || typed.extensions.some((extension) => !draft.custom.includes(extension)));
  const dirty = isDirty(state) || typedChanges;
  const invalidText = (extension: string | null) =>
    extension === null
      ? t`One of the types isn't valid. Use 1 to 32 letters, digits, - or _.`
      : t`"${extension}" isn't a valid type. Use 1 to 32 letters, digits, - or _.`;
  const maxTypes = ATTACHMENT_LIMITS.maxExtensions;
  const count = saved.defaults.length;
  const changedAt = saved.updatedAt === null ? null : formatDateTime(saved.updatedAt, intl);
  const fieldError =
    typedError ??
    listError(saveFailure, {
      invalid: invalidText,
      range: t`A list can have at most ${maxTypes} types.`,
      other: t`The list isn't valid.`,
    });

  const addTyped = () => {
    const { extensions, invalid } = parseExtensions(text);
    if (invalid !== null) {
      setTypedError(invalidText(invalid));
      return;
    }
    setTypedError(null);
    if (extensions.length === 0) return;
    controller.add(extensions);
    setText("");
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // Typed but not added yet: add it first, as the administrator meant to.
    if (typed && text.trim()) {
      if (typed.invalid !== null) {
        setTypedError(invalidText(typed.invalid));
        document.getElementById(`attachments-add-${name}`)?.focus();
        return;
      }
      controller.add(typed.extensions);
      setText("");
    }
    const outcome = await controller.save();
    if (outcome === "saved") toast(t`Blocked attachment types of ${name} saved.`);
  };

  return (
    <Box component="form" onSubmit={submit} noValidate aria-label={t`Blocked attachments of ${name}`}>
      <FormControlLabel
        control={<Switch checked={draft.enabled} onChange={(_event, checked) => controller.setEnabled(checked)} disabled={busy} />}
        label={t`Block dangerous attachment types`}
      />
      {!draft.enabled && (
        <Alert severity="warning" role="status" sx={{ mt: 1, mb: 2 }}>
          <Trans>With blocking off, mail with programs, scripts and other dangerous files is delivered and sent. The lists below are kept.</Trans>
        </Alert>
      )}

      <FormControl component="fieldset" sx={{ display: "block", mt: 2 }} disabled={busy}>
        <FormLabel id={labelId}>
          <Trans>Which types are blocked</Trans>
        </FormLabel>
        <RadioGroup
          aria-labelledby={labelId}
          value={draft.useDefaults ? DEFAULTS : CUSTOM}
          onChange={(_event, value) => controller.setUseDefaults(value === DEFAULTS)}
        >
          <FormControlLabel value={DEFAULTS} control={<Radio />} label={t`The default list`} />
          <FormControlLabel value={CUSTOM} control={<Radio />} label={t`A custom list`} />
        </RadioGroup>
      </FormControl>

      {draft.useDefaults ? (
        <Box sx={{ mt: 1 }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5, maxWidth: 760 }}>
            <Trans>
              The {count} types RustPost blocks by default: programs, scripts, shortcuts and disk
              images. The list follows RustPost updates, so new dangerous types are blocked when the server is
              upgraded.
            </Trans>
          </Typography>
          <ExtensionList extensions={saved.defaults} label={t`The default list`} />
        </Box>
      ) : (
        <Box sx={{ mt: 1 }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5, maxWidth: 760 }}>
            <Trans>A custom list doesn't change when RustPost is upgraded.</Trans>
          </Typography>
          {draft.custom.length > 0 ? (
            <Box
              component="ul"
              ref={listRef}
              aria-label={t`Blocked types`}
              sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, listStyle: "none", p: 0, m: 0 }}
            >
              {draft.custom.map((extension, index) => (
                <li key={extension}>
                  {/* A plain chip with a real button in it: one focusable control per type. */}
                  <Chip
                    size="small"
                    dir="ltr"
                    sx={{ pr: 0 }}
                    label={
                      <Box component="span" sx={{ display: "inline-flex", alignItems: "center" }}>
                        .{extension}
                        <IconButton
                          size="small"
                          aria-label={t`Remove .${extension}`}
                          disabled={busy}
                          onClick={() => {
                            focusAfter.current = index;
                            controller.remove(extension);
                          }}
                          sx={{ p: 0.25, marginInlineStart: 0.25 }}
                        >
                          <CloseIcon sx={{ fontSize: 14 }} />
                        </IconButton>
                      </Box>
                    }
                  />
                </li>
              ))}
            </Box>
          ) : (
            <Alert severity="info" variant="outlined">
              <Trans>The list is empty: no type is blocked. Only password-protected archives can be refused, if that is on.</Trans>
            </Alert>
          )}
          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 1, mt: 2 }}>
            <TextField
              id={`attachments-add-${name}`}
              label={t`Add types`}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setTypedError(null);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                // Enter adds what was typed instead of saving the form.
                event.preventDefault();
                addTyped();
              }}
              disabled={busy}
              error={fieldError !== null}
              helperText={fieldError ?? t`Such as exe or .js. Separate several with commas or spaces.`}
              size="small"
              sx={{ flex: "1 1 260px", maxWidth: 420 }}
              // An error under the field is announced, whether it comes from typing or from the server.
              slotProps={{ htmlInput: { dir: "ltr", autoComplete: "off", spellCheck: false }, formHelperText: { role: fieldError ? "alert" : undefined } }}
            />
            <Button variant="outlined" onClick={addTyped} disabled={busy || !text.trim()} sx={{ mt: 0.25 }}>
              <Trans>Add</Trans>
            </Button>
            <Button onClick={() => controller.resetToDefaults()} disabled={busy} sx={{ mt: 0.25 }}>
              <Trans>Reset to defaults</Trans>
            </Button>
          </Box>
        </Box>
      )}

      <Box sx={{ mt: 3 }}>
        <FormControlLabel
          control={<Checkbox checked={draft.blockEncrypted} onChange={(_event, checked) => controller.setBlockEncrypted(checked)} disabled={busy} />}
          label={t`Block password-protected archives (ZIP, RAR, 7z)`}
        />
        <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 760, ml: 4 }}>
          <Trans>
            Their contents can't be checked, so they are a common way to hide malware. Some legitimate senders use
            them too, for example for invoices or payslips.
          </Trans>
        </Typography>
      </Box>

      {saveFailure?.form && (
        <Alert severity="error" role="alert" sx={{ mt: 2 }}>
          {saveFailure.error instanceof RequestTimeout
            ? t`The server didn't answer in time, so the settings may or may not be saved. They are read again to show what is saved.`
            : i18n._(problemMessage(saveFailure.error))}
        </Alert>
      )}
      <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 2, mt: 2 }}>
        {changedAt !== null && (
          <Typography variant="body2" color="text.secondary" sx={{ marginInlineEnd: "auto" }}>
            <Trans>Last changed {changedAt}</Trans>
          </Typography>
        )}
        <Button type="submit" variant="contained" disabled={busy || !dirty || conflict !== null} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}>
          <Trans>Save blocked types</Trans>
        </Button>
      </Box>
    </Box>
  );
}

/**
 * The "Blocked attachments" card of a domain page: which file types mail to
 * and from the domain may not carry. Server admins and the domain's own
 * admins can change it (server docs/attachments.md rule 10).
 */
export function BlockedAttachments({ name }: { name: string }) {
  const { t } = useLingui();
  const authLost = useAuthLost();
  const [controller] = useState(() => new AttachmentsController(io));
  // Before paint: the policy of the domain left is never shown under the new name.
  useLayoutEffect(() => controller.open(name), [controller, name]);
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  // A signed-out session ends here rather than as an error in the card; each failure is looked at.
  const saveError = state.saveFailure?.error;
  const { loadError } = state;
  useEffect(() => {
    if (saveError) authLost(saveError);
  }, [saveError, authLost]);
  useEffect(() => {
    if (loadError) authLost(loadError);
  }, [loadError, authLost]);

  return (
    <Surface
      title={t`Blocked attachments`}
      description={
        <Trans>
          Mail with files of these types is refused, both mail received by {name} and mail sent from it. Files inside
          ZIP archives are checked too. The sender gets the refusal; nothing is delivered.
        </Trans>
      }
      padded
    >
      {state.conflict && (
        <ConflictAlert
          conflict={state.conflict}
          loaded={state.draft !== null}
          ready={state.draft !== null && !state.saving}
          onReapply={controller.reapply}
          onDiscard={controller.discard}
        />
      )}
      {state.loadError && !state.draft ? (
        <LoadError error={state.loadError} onRetry={controller.refresh} />
      ) : !state.draft ? (
        <Box role="status" aria-label={t`Loading blocked attachment types…`}>
          <Skeleton height={40} />
          <Skeleton height={40} />
          <Skeleton height={40} />
        </Box>
      ) : (
        <AttachmentsForm name={name} state={state} controller={controller} />
      )}
    </Surface>
  );
}
