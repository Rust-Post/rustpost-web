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
import { memo, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ChangeEvent, type FormEvent, type RefObject } from "react";
import { ATTACHMENT_LIMITS, attachmentsApi, parseExtensions } from "../api/attachments.ts";
import { problemMessage } from "../api/problems.ts";
import { useAuthLost } from "../auth/session.tsx";
import { Surface } from "../components/Surface.tsx";
import { formatDateTime } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { useToast } from "../shell/toasts.tsx";
import {
  AttachmentsController,
  conflictChanges,
  isDirty,
  isFrozen,
  outcomeView,
  RequestTimeout,
  type AttachmentsIo,
  type AttachmentsState,
  type Conflict,
  type OutcomeView,
} from "./controller.ts";
import { noChanges, type Changes } from "./draft.ts";
import { gate, useFocusKeeper } from "./focusKeeper.ts";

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

/**
 * The custom list, one chip with a remove button per type. Rendered again only when the list, its
 * usability or the language changes, not on every key typed in the field: a list may hold 500 types.
 */
const RemovableTypes = memo(function RemovableTypes({
  extensions,
  unusable,
  onRemove,
}: {
  extensions: string[];
  unusable: boolean;
  onRemove: (extension: string, index: number) => void;
}) {
  const { t } = useLingui();
  const remove = gate(unusable);
  return (
    <Box component="ul" aria-label={t`Blocked types`} sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, listStyle: "none", p: 0, m: 0 }}>
      {extensions.map((extension, index) => (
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
                  data-remove=""
                  {...remove.aria}
                  onClick={remove.run(() => onRemove(extension, index))}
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
  );
});

/**
 * What the administrator changed before another administrator's save got in (rule 4 of the controller):
 * exactly the changes Reapply applies (`conflictChanges`), only what is stored now doesn't have yet. Their
 * own lost save may have landed, and the other save kept some of it: that part is not lost, so it is not
 * listed.
 */
function ConflictAlert({
  conflict,
  changes,
  claim,
  onUnclaimed,
  onReapply,
  onClose,
  onDiscard,
}: {
  conflict: Conflict;
  /** What Reapply would apply. */
  changes: Changes;
  /** Asks the focus keeper for focus (its rule 5). */
  claim: (element: HTMLElement | null) => boolean;
  /** Focus stayed elsewhere on the page: the conflict must be said another way. */
  onUnclaimed: (conflict: Conflict) => void;
  onReapply: () => void;
  /** Nothing to reapply: the conflict ends, the rest of the form as it is. */
  onClose: () => void;
  onDiscard: () => void;
}) {
  const { t } = useLingui();
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const textId = useId();
  const listId = useId();
  // Focused once the read decided it, unless the administrator is elsewhere on the page: read out once,
  // as a region (not also as an alert).
  useEffect(() => {
    if (!claim(ref.current)) onUnclaimed(conflict);
  }, [claim, conflict, onUnclaimed]);
  const nothing = noChanges(changes);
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
      role="region"
      aria-labelledby={titleId}
      // Focused, the region is read with what it says and its list of changes.
      aria-describedby={nothing ? textId : `${textId} ${listId}`}
      severity="warning"
      sx={{ mb: 2 }}
      action={
        <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5, alignItems: "flex-end" }}>
          {/* A conflict is shown only once the saved policy is read, and no save waits meanwhile (rule 4). */}
          {nothing ? (
            <Button color="inherit" size="small" onClick={onClose}>
              <Trans>OK</Trans>
            </Button>
          ) : (
            <>
              <Button color="inherit" size="small" onClick={onReapply}>
                <Trans>Reapply my changes</Trans>
              </Button>
              <Button color="inherit" size="small" onClick={onDiscard}>
                <Trans>Discard them</Trans>
              </Button>
            </>
          )}
        </Box>
      }
    >
      <AlertTitle id={titleId}>
        <Trans>Another administrator changed these settings</Trans>
      </AlertTitle>
      {nothing ? (
        <Box component="p" id={textId} sx={{ m: 0 }}>
          <Trans>
            They saved their changes while you were editing. What is stored now already has the changes you made, so there is nothing to
            reapply. The form shows what is stored.
          </Trans>
        </Box>
      ) : (
        <>
          <Box component="p" id={textId} sx={{ m: 0 }}>
            <Trans>
              They saved their changes while you were editing. The form now shows what is stored, which doesn't have these changes of yours.
              Reapply or discard them before saving again:
            </Trans>
          </Box>
          <Box component="ul" id={listId} sx={{ my: 0.5, pl: 2.5 }}>
            {lines.map((line) => (
              <li key={line} dir="auto">
                {line}
              </li>
            ))}
          </Box>
        </>
      )}
    </Alert>
  );
}

/** The list's error, from a 422 or from too many extensions here (rule 8 of the controller). */
function listError(view: OutcomeView, i18nText: { invalid: (extension: string | null) => string; range: string; other: string }): string | null {
  if (view.kind === "tooMany") return i18nText.range;
  const list = view.kind === "refused" ? view.invalid?.list : null;
  if (!list) return null;
  if (list.code === "extension.invalid") return i18nText.invalid(list.extension);
  if (list.code === "value.range") return i18nText.range;
  return i18nText.other;
}

/** What the form says about the latest save (rule 11 of the controller), and whether it offers Check again. */
function useOutcomeText(): (view: OutcomeView) => { text: string; severity: "error" | "warning"; check: boolean } | null {
  const { t, i18n } = useLingui();
  return (view) => {
    switch (view.kind) {
      case "unconfirmed":
        return { text: t`Your changes may have been saved, but we couldn't confirm it.`, severity: "warning", check: true };
      case "notStoredUnchecked":
        return {
          text: t`Your changes were not saved: the settings changed while you were editing, and we couldn't check what is stored now.`,
          severity: "error",
          check: true,
        };
      case "notStored":
        return view.by === "mine"
          ? { text: t`What is stored now is an earlier save of yours, without these changes. Save them again.`, severity: "error", check: false }
          : {
              text: t`What is stored now doesn't have your changes (another administrator may have saved after you). Save them again.`,
              severity: "error",
              check: false,
            };
      case "refused":
        return view.invalid && !view.invalid.form ? null : { text: i18n._(problemMessage(view.error)), severity: "error", check: false };
      default:
        return null;
    }
  };
}

/** What a failed read means; a time limit has its own words. */
function useLoadFailureText(): (error: unknown) => string {
  const { t, i18n } = useLingui();
  return (error) => (error instanceof RequestTimeout ? t`The server didn't answer in time.` : i18n._(problemMessage(error)));
}

/** Text typed in the field to add types and not added yet, and what is wrong with it. */
interface Typing {
  text: string;
  setText: (text: string) => void;
  /** What is wrong, not its words: they are written at render time, in the language of the moment. */
  invalid: Said<{ token: string }> | null;
  setInvalid: (token: string | null) => void;
  tooMany: Said<TooMany> | null;
  setTooMany: (refusal: TooMany | null) => void;
  /** The text changed: what was typed then is no longer refused; the node stays if the defaults' refusal holds. */
  endTyped: () => void;
}

/**
 * "Too many types", whatever was refused: the built-in types (`defaults`), the text typed then (`typed`), or both.
 * It is about that very list (`list`), not its types: every change to the list makes a new one (a draft the
 * controller keeps, it keeps whole), so once the list changes it is never said again, not even when the same types
 * come back. It is said while the list is that one and a part holds: the defaults' part for as long, the typed part
 * until the text changes, for good. Each refusal renews it, a new node the live region announces; a part that ends
 * leaves it as it is.
 */
type TooMany = { list: readonly string[]; defaults: boolean; typed: boolean };

/**
 * An error as said: `said` numbers each refusal. What can't be a type in the text (`invalid`, the first such) lasts
 * until the text changes; a save is a new attempt and ends every refusal before it.
 */
type Said<T> = T & { said: number };

/**
 * The form of one domain. What is typed in the field to add types is kept by the card (`typing`), which
 * unmounts when the domain changes, so what is typed stays with its domain.
 */
function AttachmentsForm({
  name,
  state,
  controller,
  saveRef,
  typing,
  notice,
  onRemove,
}: {
  name: string;
  state: AttachmentsState;
  controller: AttachmentsController;
  saveRef: RefObject<HTMLButtonElement | null>;
  /** What is typed in the field to add types, and its error: kept by the card, which drops them on Discard. */
  typing: Typing;
  /** Something to say in the form's alert region when nothing else is said there. */
  notice: string | null;
  /** Removes a type; focus goes on to the remove button that takes its place. */
  onRemove: (extension: string, index: number) => void;
}) {
  const { t } = useLingui();
  const { intl } = useLocale();
  const outcomeText = useOutcomeText();
  const labelId = useId();
  const { text, setText, invalid, setInvalid, tooMany, setTooMany, endTyped } = typing;
  const { draft, saved, saving, conflict } = state;
  const view = outcomeView(state);
  const said = outcomeText(view);
  if (!draft || !saved) return null;
  // Saving, checking what a 409 means, or a conflict open: the form takes no edits (rules 2 and 4 of the
  // controller). Every control goes through one guard (`gate`): aria-disabled, its handlers doing nothing.
  const busy = saving || isFrozen(state) || conflict !== null;
  const edit = gate(busy);
  const addable = gate(busy || !text.trim());
  const encrypted = gate(busy || !draft.enabled);
  const dimmed = (unusable: boolean) => (unusable ? { opacity: 0.6 } : undefined);
  // Typed but not added yet counts when it changes the list: saving adds it first.
  const typed = draft.useDefaults ? null : parseExtensions(text);
  const typedChanges = typed !== null && (typed.invalid !== null || typed.extensions.some((extension) => !draft.custom.includes(extension)));
  const canSave = !busy && (isDirty(state) || typedChanges);
  const invalidText = (extension: string | null) =>
    extension === null
      ? t`One of the types isn't valid. Use 1 to 32 letters, digits, - or _.`
      : t`"${extension}" isn't a valid type. Use 1 to 32 letters, digits, - or _.`;
  const maxTypes = ATTACHMENT_LIMITS.maxExtensions;
  const rangeText = t`A list can have at most ${maxTypes} types.`;
  const count = saved.defaults.length;
  const changedAt = saved.updatedAt === null ? null : formatDateTime(saved.updatedAt, intl);
  /** More types than a list may hold once these join it: they stay typed, and never reach the draft (rule 8). */
  const overflows = (extensions: readonly string[]) => new Set([...draft.custom, ...extensions]).size > maxTypes;
  const onList = tooMany !== null && tooMany.list === draft.custom;
  const tooManyShown = onList && (tooMany.defaults || tooMany.typed) ? tooMany : null;
  /**
   * One more part refused on this list. A refusal of the defaults holds for the whole list, so it takes the typed
   * part's place; a refusal of what is typed keeps the defaults' part. Not for a save, which ends what held before.
   */
  const refuse = (part: "defaults" | "typed") =>
    setTooMany(part === "defaults" ? { list: draft.custom, defaults: true, typed: false } : { list: draft.custom, defaults: onList && tooMany.defaults, typed: true });
  // Each error in a node of its own, numbered per refusal: when one ends, the other is not said again.
  const refused = invalid !== null || tooManyShown !== null;
  const fieldError =
    listError(view, {
      invalid: invalidText,
      range: rangeText,
      other: t`The list isn't valid.`,
    });

  const addTyped = () => {
    const parsed = parseExtensions(text);
    if (parsed.invalid !== null) {
      setInvalid(parsed.invalid);
      return;
    }
    if (overflows(parsed.extensions)) {
      refuse("typed");
      return;
    }
    const { extensions } = parsed;
    if (extensions.length === 0) return;
    controller.add(extensions);
    setText("");
  };

  /** The built-in types join the list, unless the list would then be too long (rule 8): it stays as it is. */
  const addDefaults = () => {
    if (overflows(saved.defaults)) {
      refuse("defaults");
      return;
    }
    controller.addDefaults();
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // Save stays focusable while it can't be used (aria-disabled): a click then does nothing.
    if (!canSave) return;
    // A save is a new attempt: what an earlier one was refused for is no longer said, refused or not.
    setInvalid(null);
    setTooMany(null);
    // Typed but not added yet: add it first, as the administrator meant to.
    if (typed && text.trim()) {
      const refusedNow = typed.invalid !== null || overflows(typed.extensions);
      if (typed.invalid !== null) setInvalid(typed.invalid);
      // Not `refuse`: the refusals held before this save are gone.
      else if (refusedNow) setTooMany({ list: draft.custom, defaults: false, typed: true });
      if (refusedNow) {
        document.getElementById(`attachments-add-${name}`)?.focus();
        return;
      }
      controller.add(typed.extensions);
      setText("");
    }
    // The card says "saved" when the controller confirms it (rule 10).
    void controller.save();
  };

  return (
    <Box component="form" onSubmit={submit} noValidate aria-label={t`Blocked attachments of ${name}`}>
      <FormControlLabel
        control={
          <Switch
            checked={draft.enabled}
            onChange={edit.run((_event: unknown, checked: boolean) => controller.setEnabled(checked))}
            // The focus keeper's fallback: the first control of the form, named by its label.
            slotProps={{ input: { ...edit.aria, "data-focus-fallback": "" } as object }}
          />
        }
        sx={dimmed(busy)}
        label={t`Block dangerous attachment types`}
      />
      {!draft.enabled && (
        <Alert severity="warning" role="status" sx={{ mt: 1, mb: 2 }}>
          <Trans>
            With blocking off, this policy no longer refuses mail with programs, scripts and other dangerous files (another domain's
            policy can still refuse what it receives). The lists below are kept.
          </Trans>
        </Alert>
      )}

      <FormControl component="fieldset" sx={{ display: "block", mt: 2 }}>
        <FormLabel id={labelId}>
          <Trans>Which types are blocked</Trans>
        </FormLabel>
        <RadioGroup
          aria-labelledby={labelId}
          {...edit.aria}
          sx={dimmed(busy)}
          value={draft.useDefaults ? DEFAULTS : CUSTOM}
          onChange={edit.run((_event: unknown, value: string) => controller.setUseDefaults(value === DEFAULTS))}
        >
          <FormControlLabel value={DEFAULTS} control={<Radio slotProps={{ input: edit.aria as object }} />} label={t`The default list`} />
          <FormControlLabel value={CUSTOM} control={<Radio slotProps={{ input: edit.aria as object }} />} label={t`A custom list`} />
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
            <RemovableTypes extensions={draft.custom} unusable={busy} onRemove={onRemove} />
          ) : draft.enabled ? (
            // With blocking off nothing is refused, as the warning above says.
            <Alert severity="info" variant="outlined">
              <Trans>
                The list is empty: no type is blocked. If password-protected archives are blocked, those and
                attachments that can't be checked are still refused; otherwise nothing is.
              </Trans>
            </Alert>
          ) : null}
          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 1, mt: 2 }}>
            <TextField
              id={`attachments-add-${name}`}
              label={t`Add types`}
              value={text}
              // Read-only while the form takes no edits: nothing typed reaches here then.
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                setText(event.target.value);
                setInvalid(null);
                endTyped();
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                // Enter adds what was typed instead of saving the form (and does nothing while it can't).
                event.preventDefault();
                edit.run(addTyped)();
              }}
              error={refused || fieldError !== null}
              // A new node each time a refusal is said, the same one again included: the live region announces it.
              // What the server refused in the list has a node of its own too, so a refusal of the form coming and
              // going does not say it again.
              helperText={
                refused || fieldError !== null ? (
                  <>
                    {invalid !== null && (
                      <span key={invalid.said} style={{ display: "block" }}>
                        {invalidText(invalid.token)}
                      </span>
                    )}
                    {tooManyShown !== null && (
                      <span key={tooManyShown.said} style={{ display: "block" }}>
                        {rangeText}
                      </span>
                    )}
                    {fieldError !== null && (
                      <span key="list" style={{ display: "block" }}>
                        {fieldError}
                      </span>
                    )}
                  </>
                ) : (
                  t`Such as exe or .js. Separate several with commas or spaces.`
                )
              }
              size="small"
              sx={{ flex: "1 1 260px", maxWidth: 420 }}
              // A polite live region that is there before its text changes: an error under the field is announced.
              slotProps={{
                htmlInput: { dir: "ltr", autoComplete: "off", spellCheck: false, readOnly: busy, "data-add-types": "", ...edit.aria },
                formHelperText: { "aria-live": "polite" } as object,
              }}
            />
            <Button variant="outlined" onClick={addable.run(addTyped)} {...addable.aria} sx={{ mt: 0.25, "&[aria-disabled='true']": { opacity: 0.5, cursor: "default" } }}>
              <Trans>Add</Trans>
            </Button>
            {/* The built-in types join the administrator's own: nothing typed or added is lost. */}
            <Button onClick={edit.run(addDefaults)} {...edit.aria} sx={{ mt: 0.25, "&[aria-disabled='true']": { opacity: 0.5, cursor: "default" } }}>
              <Trans>Add the default types</Trans>
            </Button>
          </Box>
        </Box>
      )}

      <Box sx={{ mt: 3 }}>
        <FormControlLabel
          // With blocking off the server refuses nothing, these archives included: the value is kept, not used.
          control={
            <Checkbox
              checked={draft.blockEncrypted}
              // With blocking off the value is kept, not changed (the controller allows it, the card doesn't).
              onChange={encrypted.run((_event: unknown, checked: boolean) => controller.setBlockEncrypted(checked))}
              slotProps={{ input: encrypted.aria as object }}
            />
          }
          sx={dimmed(busy || !draft.enabled)}
          label={t`Block password-protected archives (ZIP, RAR, 7z)`}
        />
        <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 760, ml: 4 }}>
          <Trans>
            Applies only while blocking is on. Their contents can't be checked, so they are a common way to hide
            malware. Some legitimate senders use them too, for example for invoices or payslips.
          </Trans>
        </Typography>
      </Box>

      {/* Mounted empty with the form, filled when a save fails or a conflict opens unseen (the form says nothing
          about saving while a conflict is open): announced once. */}
      <Box role="alert" sx={{ mt: said || notice ? 2 : 0 }}>
        {notice && (
          <Alert severity="warning" role="none">
            {notice}
          </Alert>
        )}
        {said && (
          <Alert
            severity={said.severity}
            role="none"
            action={
              said.check ? (
                // Shown only with no read or save on its way; it goes away as its read starts (the focus keeper
                // moves focus to the card's first fallback, `data-focus-fallback`).
                <Button color="inherit" size="small" onClick={() => controller.refresh()}>
                  <Trans>Check again</Trans>
                </Button>
              ) : undefined
            }
          >
            {said.text}
          </Alert>
        )}
      </Box>
      <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 2, mt: 2 }}>
        {changedAt !== null && (
          <Typography variant="body2" color="text.secondary" sx={{ marginInlineEnd: "auto" }}>
            <Trans>Last changed {changedAt}</Trans>
          </Typography>
        )}
        <Button
          ref={saveRef}
          type="submit"
          variant="contained"
          // aria-disabled, not disabled: focus stays here while it saves, instead of falling to the page.
          aria-disabled={!canSave}
          // Only while a request is on its way: a conflict waits for the administrator, not the server.
          startIcon={
            saving || isFrozen(state) ? <CircularProgress size={16} color="inherit" aria-label={saving ? t`Saving…` : t`Checking what is saved…`} /> : null
          }
          sx={{ "&[aria-disabled='true']": { bgcolor: "action.disabledBackground", color: "action.disabled", boxShadow: "none", cursor: "default" } }}
        >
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
  const toast = useToast();
  const loadFailureText = useLoadFailureText();
  const [controller] = useState(() => new AttachmentsController(io));
  // The page is keyed by route, so another domain mounts a new card (and a new controller).
  useEffect(() => controller.open(name), [controller, name]);
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const { cardRef, saveRef, act, claim } = useFocusKeeper(controller.getState);
  const [text, setText] = useState("");
  /** Stable, so the list of remove buttons renders only when it changes. */
  const onRemove = useCallback((extension: string, index: number) => act({ kind: "remove", index }, () => controller.remove(extension)), [act, controller]);
  /** Numbers each refusal said (`Said`). */
  const saidCount = useRef(0);
  const [invalid, setInvalidValue] = useState<Said<{ token: string }> | null>(null);
  const setInvalid = (token: string | null) => setInvalidValue(token === null ? null : { token, said: ++saidCount.current });
  const [tooMany, setTooManyValue] = useState<Said<TooMany> | null>(null);
  const setTooMany = (refusal: TooMany | null) => setTooManyValue(refusal === null ? null : { ...refusal, said: ++saidCount.current });
  const endTyped = () => setTooManyValue((held) => (held === null || !held.typed ? held : held.defaults ? { ...held, typed: false } : null));
  /** A conflict that opened while focus was elsewhere on the page: said in the form's alert region. */
  const [unseen, setUnseen] = useState<Conflict | null>(null);
  // A signed-out session ends here rather than as an error in the card; each failure is looked at.
  const saveError = state.attempts.at(-1)?.error;
  const { loadError, confirmed } = state;
  const seen = useRef(confirmed);
  const view = outcomeView(state);
  // The form says it itself, with Check again, when the latest save waits for a read that failed.
  const ownCheck = view.kind === "unconfirmed" || view.kind === "notStoredUnchecked";
  // While a save waits, its answer will tell what is stored: an earlier failed read is not shown. A read
  // that starts clears it, so its region is empty before the next failure fills it: the same failure is
  // announced again.
  const shownLoadError = loadError && !ownCheck && !state.saving ? loadError : null;
  useEffect(() => {
    if (saveError) authLost(saveError);
  }, [saveError, authLost]);
  useEffect(() => {
    if (loadError) authLost(loadError);
  }, [loadError, authLost]);
  // "Saved" once per save the controller says so for (rules 10 and 11).
  useEffect(() => {
    const before = seen.current;
    seen.current = confirmed;
    if (confirmed > before) toast(t`Blocked attachment types of ${name} saved.`);
  }, [name, confirmed, toast, t]);
  const reason = shownLoadError ? loadFailureText(shownLoadError) : "";

  return (
    <Surface
      title={t`Blocked attachments`}
      description={
        <Trans>
          Mail with files of these types is refused, both mail received by {name} and mail sent from it. Files inside
          ZIP archives are checked too. While blocking is on, attachments that can't be checked, such as damaged or
          unusual archives, are refused too, as long as the list isn't empty or password-protected archives are
          blocked. The sender gets the refusal; nothing is delivered.
        </Trans>
      }
      padded
    >
      {/* The focus keeper watches focus inside this box. */}
      <Box ref={cardRef}>
        {/* Live regions, mounted empty and filled later, so what they say is announced. */}
        <Box role="status" sx={{ display: "flex", alignItems: "center", gap: 1, mb: view.kind === "checking" || view.kind === "saving" ? 2 : 0 }}>
          {(view.kind === "checking" || view.kind === "saving") && (
            <>
              <CircularProgress size={16} aria-label={view.kind === "checking" ? t`Checking what is saved…` : t`Saving…`} />
              <Typography variant="body2">{view.kind === "checking" ? <Trans>Checking what is saved…</Trans> : <Trans>Saving…</Trans>}</Typography>
            </>
          )}
        </Box>
        <Box role="alert" sx={{ mb: shownLoadError ? 2 : 0 }}>
          {shownLoadError ? (
            <Alert
              severity="error"
              role="none"
              action={
                // Shown only with no read or save on its way; it goes away as its read starts (the focus keeper
                // moves focus on), and comes back when that read fails too: a fallback of the focus keeper then.
                <Button color="inherit" size="small" data-focus-fallback="" onClick={() => controller.refresh()}>
                  <Trans>Try again</Trans>
                </Button>
              }
            >
              {state.draft ? t`Couldn't check what is saved. ${reason}` : reason}
            </Alert>
          ) : null}
        </Box>
        {state.conflict && (
          <ConflictAlert
            conflict={state.conflict}
            changes={conflictChanges(state)!}
            onUnclaimed={setUnseen}
            claim={claim}
            // With the edits of a conflict dealt with, the keyboard goes on from Save.
            onReapply={() => act({ kind: "save" }, controller.reapply)}
            // Nothing to reapply: the conflict ends; what was typed and not added stays.
            onClose={() => act({ kind: "save" }, controller.discard)}
            onDiscard={() =>
              act({ kind: "save" }, () => {
                // Discard drops every unsaved edit, what was typed and not added included.
                controller.discard();
                setText("");
                setInvalid(null);
              })
            }
          />
        )}
        {!state.draft ? (
          state.loadError ? null : (
            // A fallback of the focus keeper while it is there: named, with a focus ring.
            <Box
              role="status"
              aria-label={t`Loading blocked attachment types…`}
              tabIndex={-1}
              data-focus-fallback=""
              sx={{ borderRadius: 1, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 } }}
            >
              <Skeleton height={40} />
              <Skeleton height={40} />
              <Skeleton height={40} />
            </Box>
          )
        ) : (
          <AttachmentsForm
            name={name}
            state={state}
            controller={controller}
            saveRef={saveRef}
            typing={{ text, setText, invalid, setInvalid, tooMany, setTooMany, endTyped }}
            notice={
              // What the conflict box says, for a conflict that opened without focus.
              state.conflict && state.conflict === unseen
                ? noChanges(conflictChanges(state)!)
                  ? t`Another administrator changed these settings. What is stored already has your changes.`
                  : // A 409 refused the save; a lost save another save passed may have been saved before it.
                    state.conflict.cause === "refused"
                    ? t`Not saved: another administrator changed these settings.`
                    : t`Your changes are not in what is stored: another administrator changed these settings.`
                : null
            }
            onRemove={onRemove}
          />
        )}
      </Box>
    </Surface>
  );
}
