import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import AutorenewIcon from "@mui/icons-material/Autorenew";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutlined";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutlined";
import HelpOutlineIcon from "@mui/icons-material/HelpOutlined";
import RemoveCircleOutlineIcon from "@mui/icons-material/RemoveCircleOutlined";
import WarningAmberIcon from "@mui/icons-material/WarningAmberOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import CircularProgress from "@mui/material/CircularProgress";
import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormHelperText from "@mui/material/FormHelperText";
import FormLabel from "@mui/material/FormLabel";
import Link from "@mui/material/Link";
import Radio from "@mui/material/Radio";
import RadioGroup from "@mui/material/RadioGroup";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { ProblemError } from "@rustpost/jmap-client";
import { MONO_STACK } from "@rustpost/ui";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { problemCode } from "../api/http.ts";
import { formErrors } from "../api/problems.ts";
import {
  LETS_ENCRYPT,
  LETS_ENCRYPT_STAGING,
  LETS_ENCRYPT_TERMS,
  type AcmeChallenge,
  type AcmeSettings,
  type KeyType,
  type PreflightResult,
  type TlsState,
} from "../api/tls.ts";
import { Surface } from "../components/Surface.tsx";
import { useNow } from "../components/useNow.ts";
import { Badge, useToneColor, type Tone } from "../domains/dnsStatus.tsx";
import { formatDateTime, formatRelativeDays } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { useToast } from "../shell/toasts.tsx";
import { orderActive, outcomeUnknown, type ControllerState, type TlsController } from "./controller.ts";
import { Fact, Facts, FailureAlert } from "./parts.tsx";
import { KEY_TYPES, LAST_ERRORS, LEFT_OUT, PHASES, PREFLIGHT, UNKNOWN_LAST_ERROR, UNKNOWN_LEFT_OUT } from "./text.ts";

interface SectionProps {
  tls: TlsState;
  state: ControllerState;
  controller: TlsController;
}

/** `""` while none is chosen: saved settings without a directory. */
type Authority = "letsencrypt" | "staging" | "custom" | "";

interface AcmeForm {
  authority: Authority;
  url: string;
  contact: string;
  /**
   * Every name ticked, whether or not its domain is still hosted: which of
   * them are sent is decided against the state shown now (`splitNames`), as
   * domains can come and go while the page is open.
   */
  ticked: string[];
  /** Saved names the page doesn't offer by itself (such as webmail.example.org), shown under their domain. */
  known: string[];
  /** The administrator changed the ticks: a DNS check no longer sets them. */
  touched: boolean;
  challenge: AcmeChallenge;
  keyType: KeyType;
  eabKeyId: string;
  eabHmacKey: string;
  agreeTerms: boolean;
}

/** Field names, as the server's field errors name them (`authority` is the form's own). */
type Field = "authority" | "directory" | "contact" | "names" | "challenge" | "keyType" | "eab" | "eab.keyId" | "eab.hmacKey" | "agreeTerms";
const ALWAYS_SHOWN: readonly Field[] = ["contact", "names", "challenge", "keyType", "agreeTerms"];
const CUSTOM_ONLY: readonly Field[] = ["directory", "eab", "eab.keyId", "eab.hmacKey"];

/** The hosted domain a name belongs to (the longest that matches), or null. */
function domainOf(name: string, tls: TlsState): string | null {
  const domains = tls.candidates.map((candidate) => candidate.domain).filter((domain) => name === domain || name.endsWith(`.${domain}`));
  return domains.sort((a, b) => b.length - a.length)[0] ?? null;
}

const ADDRESS = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** The optional names one certificate holds besides the host name (server limit). */
const MAX_OPTIONAL_NAMES = 99;

function authorityOf(acme: TlsState["acme"]): Authority {
  if (!acme) return "letsencrypt";
  const directory = acme.directory;
  // Saved settings without a directory: the administrator chooses, nothing is assumed.
  if (!directory) return "";
  if (directory === LETS_ENCRYPT) return "letsencrypt";
  return directory === LETS_ENCRYPT_STAGING ? "staging" : "custom";
}

function directoryOf(form: AcmeForm): string {
  if (form.authority === "letsencrypt") return LETS_ENCRYPT;
  if (form.authority === "staging") return LETS_ENCRYPT_STAGING;
  return form.url.trim();
}

/** The ACME settings as saved, as the form shows them. */
interface Settings {
  authority: Authority;
  url: string;
  contact: string;
  ticked: string[];
  challenge: AcmeChallenge;
  keyType: KeyType;
  /** The saved directory, to know whether its terms were accepted. */
  directory: string | null;
  /** Settings were saved at all (automatic certificates are set up). */
  saved: boolean;
}

function savedSettings(tls: TlsState): Settings {
  const acme = tls.acme;
  const authority = authorityOf(acme);
  return {
    authority,
    url: authority === "custom" ? (acme?.directory ?? "") : "",
    contact: (acme?.contact ?? "").replace(/^mailto:/i, ""),
    ticked: acme?.names ?? [],
    challenge: acme?.challenge === "http-01" && tls.httpChallengeAvailable ? "http-01" : "tls-alpn-01",
    keyType: acme?.keyType === "rsa-2048" ? "rsa-2048" : "ecdsa-p256",
    directory: acme?.directory ?? null,
    saved: Boolean(acme),
  };
}

type Edits = Partial<Pick<Settings, "authority" | "url" | "contact" | "ticked" | "challenge" | "keyType">>;

/**
 * The administrator's editing session. Until the first edit there is none:
 * the form shows the server's settings as they come. The first edit takes a
 * snapshot of all the settings and their epoch; from then on the form shows
 * the snapshot with the edits, and nothing in it follows the server. Saving
 * sends that epoch, so settings another administrator saved meanwhile are
 * never overwritten: the server refuses (tls.settings_changed).
 */
interface Draft {
  snapshot: Settings;
  epoch: number | null;
  edits: Edits;
  /** The ticks came from a DNS check, not from the administrator: a new check may set them again. */
  ticksAuto: boolean;
  /** Typed for the directory the form showed then: any change of the directory clears them. */
  eab: { directory: string; keyId: string; hmacKey: string } | null;
  agreed: { directory: string; value: boolean } | null;
  /** Kept over newer settings ("Keep editing"): to be looked at again before saving. */
  review: boolean;
}

function newDraft(tls: TlsState): Draft {
  return { snapshot: savedSettings(tls), epoch: tls.settingsEpoch ?? null, edits: {}, ticksAuto: false, eab: null, agreed: null, review: false };
}

/** The form as shown: the server's settings, or the snapshot with the edits. */
function effectiveForm(draft: Draft | null, tls: TlsState): AcmeForm {
  const base = draft?.snapshot ?? savedSettings(tls);
  const edits = draft?.edits ?? {};
  const offered = new Set(tls.candidates.flatMap((candidate) => candidate.names));
  const ticked = edits.ticked ?? base.ticked;
  const form: AcmeForm = {
    authority: edits.authority ?? base.authority,
    url: edits.url ?? base.url,
    contact: edits.contact ?? base.contact,
    ticked,
    known: [...new Set([...base.ticked, ...ticked])].filter((name) => !offered.has(name)),
    touched: (edits.ticked !== undefined && !draft?.ticksAuto) || base.saved,
    challenge: edits.challenge ?? base.challenge,
    keyType: edits.keyType ?? base.keyType,
    eabKeyId: "",
    eabHmacKey: "",
    agreeTerms: false,
  };
  const directory = directoryOf(form);
  if (draft?.eab && draft.eab.directory === directory) Object.assign(form, { eabKeyId: draft.eab.keyId, eabHmacKey: draft.eab.hmacKey });
  // Accepted when the settings of this very directory were saved; any other directory asks again.
  const acceptedBefore = base.directory !== null && base.directory === directory && form.authority !== "";
  form.agreeTerms = draft?.agreed && draft.agreed.directory === directory ? draft.agreed.value : acceptedBefore;
  return form;
}

/** The same settings in two forms (not counting EAB and terms). */
function sameForm(a: AcmeForm, b: AcmeForm): boolean {
  const names = (list: string[]) => JSON.stringify([...list].sort());
  return (
    a.authority === b.authority &&
    directoryOf(a) === directoryOf(b) &&
    a.contact.trim() === b.contact.trim() &&
    names(a.ticked) === names(b.ticked) &&
    a.challenge === b.challenge &&
    a.keyType === b.keyType
  );
}

/** The form holds what the server has saved now (the administrator's own save, its answer lost). */
function sameAsSaved(form: AcmeForm, tls: TlsState): boolean {
  return sameForm(effectiveForm(null, tls), form);
}

/**
 * The ticked names the server takes now (under a hosted domain, offered or
 * not), and those it can't (their domain is no longer hosted): saving drops
 * them, and the form says so.
 */
function splitNames(form: AcmeForm, tls: TlsState): { names: string[]; dropped: string[] } {
  return {
    names: form.ticked.filter((name) => domainOf(name, tls) !== null),
    dropped: form.ticked.filter((name) => domainOf(name, tls) === null),
  };
}

/** Checks the form; answers the settings to send, or what is wrong per field. */
function validate(form: AcmeForm, tls: TlsState): { settings: AcmeSettings } | { errors: Partial<Record<Field, MessageDescriptor>> } {
  const errors: Partial<Record<Field, MessageDescriptor>> = {};
  if (form.authority === "") errors.authority = msg`Choose a certificate authority.`;
  const directory = directoryOf(form);
  if (form.authority === "custom") {
    let url: URL | null = null;
    try {
      url = new URL(directory);
    } catch {
      url = null;
    }
    if (!url || url.protocol !== "https:") errors.directory = msg`Enter the authority's directory address, starting with https://`;
  }
  const contact = form.contact.trim();
  if (contact && !ADDRESS.test(contact)) errors.contact = msg`Enter an address such as postmaster@example.org, or leave it empty.`;
  const keyId = form.eabKeyId.trim();
  const hmacKey = form.eabHmacKey.trim();
  const eab = form.authority === "custom" && (keyId || hmacKey);
  if (eab && !keyId) errors["eab.keyId"] = msg`Enter both the key ID and the HMAC key, or neither.`;
  if (eab && !hmacKey) errors["eab.hmacKey"] = msg`Enter both the key ID and the HMAC key, or neither.`;
  if (!form.agreeTerms) errors.agreeTerms = msg`Accept the authority's terms of service to go on.`;
  if (splitNames(form, tls).names.length > MAX_OPTIONAL_NAMES) {
    errors.names = msg`Too many names: a certificate holds at most 99 besides the host name. Untick some.`;
  }
  if (Object.keys(errors).length > 0) return { errors };
  const settings: AcmeSettings = {
    directory,
    contact: contact || null,
    challenge: form.challenge,
    keyType: form.keyType,
    names: splitNames(form, tls).names,
    agreeTerms: true,
    eab: eab ? { keyId, hmacKey } : null,
  };
  return { settings };
}

const PREFLIGHT_ICONS: Record<Tone, typeof CheckCircleOutlineIcon> = {
  success: CheckCircleOutlineIcon,
  warning: WarningAmberIcon,
  error: ErrorOutlineIcon,
  neutral: RemoveCircleOutlineIcon,
};

function PreflightBadge({ result }: { result: PreflightResult }) {
  const { i18n } = useLingui();
  const color = useToneColor();
  const info = PREFLIGHT[result.status];
  const tone: Tone = info?.tone ?? "neutral";
  const Icon = info ? PREFLIGHT_ICONS[tone] : HelpOutlineIcon;
  return <Badge icon={<Icon aria-hidden sx={{ fontSize: 16, color: color(tone) }} />}>{info ? i18n._(info.label) : result.status}</Badge>;
}

/** The state of automatic certificates: what the server is doing, and what went wrong last. */
function AcmeStatusView({ tls, state, controller }: SectionProps) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const toast = useToast();
  const now = useNow(30_000);
  const acme = tls.acme!;
  const phase = PHASES[acme.phase] ? i18n._(PHASES[acme.phase]!) : acme.phase;
  const running = orderActive(tls);
  const when = (iso: string) => `${formatDateTime(iso, intl)} (${formatRelativeDays(iso, intl, now)})`;
  const nextAttempt = acme.nextAttempt && Date.parse(acme.nextAttempt) > now ? acme.nextAttempt : null;
  const lastError = acme.lastError;
  const failedAt = lastError ? formatDateTime(lastError.at, intl) : "";
  const allowedIn = acme.nextAttempt ? formatRelativeDays(acme.nextAttempt, intl, now) : "";
  const busy = state.busy === "renew";

  const renew = async () => {
    if ((await controller.run({ kind: "renew" })) === "done") toast(t`Renewal asked for. The page follows its progress.`);
  };

  return (
    <Box sx={{ mb: 3 }}>
      <Facts>
        <Fact label={<Trans>Now</Trans>}>
          <Box component="span" role="status" sx={{ display: "inline-flex", alignItems: "center", gap: 1 }}>
            {running && <CircularProgress size={14} aria-hidden />}
            {phase}
          </Box>
        </Fact>
        <Fact label={<Trans>Next renewal</Trans>}>{acme.renewAt ? when(acme.renewAt) : <Trans>Not planned yet</Trans>}</Fact>
        {nextAttempt && <Fact label={<Trans>No new order before</Trans>}>{when(nextAttempt)}</Fact>}
      </Facts>
      {lastError && (
        <Alert severity={running || acme.phase === "backoff" ? "warning" : "error"} role="status" sx={{ mt: 2 }}>
          <Typography component="p" sx={{ fontWeight: 600 }}>
            <Trans>The last attempt failed ({failedAt}).</Trans>
          </Typography>
          <Typography component="p">{i18n._(LAST_ERRORS[lastError.code] ?? UNKNOWN_LAST_ERROR)}</Typography>
          {lastError.names.length > 0 && (
            <Typography component="p" sx={{ mt: 0.5 }}>
              <Trans>Names concerned:</Trans> <span dir="ltr">{lastError.names.join(", ")}</span>
            </Typography>
          )}
          {lastError.detail && (
            <Typography component="p" dir="ltr" sx={{ mt: 0.5, fontFamily: MONO_STACK, fontSize: 12, overflowWrap: "anywhere", textAlign: "start" }}>
              {lastError.detail}
            </Typography>
          )}
        </Alert>
      )}
      {acme.leftOut.length > 0 && (
        <Box sx={{ mt: 2 }}>
          <Typography component="h3" sx={{ fontWeight: 700 }}>
            <Trans>Names left out of the certificate</Trans>
          </Typography>
          <Box component="ul" aria-label={t`Names left out`} sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
            {acme.leftOut.map((entry) => {
              const until = entry.until ? formatDateTime(entry.until, intl) : "";
              return (
                <li key={entry.name}>
                  <Box component="span" dir="ltr" sx={{ fontWeight: 600 }}>
                    {entry.name}
                  </Box>
                  {": "}
                  {i18n._(LEFT_OUT[entry.reason] ?? UNKNOWN_LEFT_OUT)}
                  {entry.detail ? (
                    <Box component="span" dir="ltr">
                      {" "}
                      ({entry.detail})
                    </Box>
                  ) : null}
                  {entry.until ? (
                    <>
                      {" "}
                      <Trans>It is tried again after {until}.</Trans>
                    </>
                  ) : null}
                </li>
              );
            })}
          </Box>
        </Box>
      )}
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap", mt: 2 }}>
        <Button
          variant="outlined"
          startIcon={busy ? <CircularProgress size={16} color="inherit" aria-hidden /> : <AutorenewIcon />}
          // The server refuses an order before the next allowed attempt (acme.rate_limited).
          disabled={state.busy !== null || acme.renewRequested || running || nextAttempt !== null}
          onClick={() => void renew()}
        >
          <Trans>Renew now</Trans>
        </Button>
        <Typography variant="body2" color="text.secondary">
          {acme.renewRequested ? (
            <Trans>A renewal was asked for and starts as soon as the limits allow.</Trans>
          ) : nextAttempt ? (
            <Trans>The limits allow the next order {allowedIn}; "Renew now" comes back then.</Trans>
          ) : (
            <Trans>Renewal is automatic. Renew by hand only after changing something the authority checks, such as DNS.</Trans>
          )}
        </Typography>
      </Box>
      {state.failure?.action === "renew" && <FailureAlert error={state.failure.error} onClose={() => controller.dismissFailure("renew")} sx={{ mt: 2 }} />}
    </Box>
  );
}

/** The ACME settings: authority, contact, names, challenge, key type and terms. */
function AcmeSettingsForm({ tls, state, controller, onSaved }: SectionProps & { onSaved: () => void }) {
  const { t, i18n } = useLingui();
  const toast = useToast();
  const id = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const form = effectiveForm(draft, tls);
  const [errors, setErrors] = useState<Partial<Record<Field, MessageDescriptor>>>({});
  const saving = state.busy === "acme";
  const failure = state.failure?.action === "acme" ? state.failure.error : null;
  // A save whose outcome is unknown (its answer lost): what it sent, to check against the next state.
  const [refusedOn, setRefusedOn] = useState<{ tls: TlsState | null } | null>(null);
  const [uncertain, setUncertain] = useState<{ sent: AcmeForm; epoch: number | null; withEab: boolean } | null>(null);
  // Only that save can be confirmed by a state, and only one without an EAB key:
  // the state doesn't show which key is stored.
  const landed =
    uncertain !== null &&
    (tls.settingsEpoch ?? null) !== uncertain.epoch &&
    !uncertain.withEab &&
    sameAsSaved(uncertain.sent, tls) &&
    sameForm(uncertain.sent, form);
  // The save landed: nothing is edited any more, and its failure is no failure.
  const [confirmed, setConfirmed] = useState(0);
  if (landed) {
    setDraft(null);
    setUncertain(null);
    setConfirmed((count) => count + 1);
  }
  useEffect(() => {
    // Only the failure of that save: another action's failure stays shown.
    if (confirmed > 0) controller.dismissFailure("acme");
  }, [confirmed, controller]);
  // Settings another administrator saved meanwhile: the server refused this save.
  const changedElsewhere = draft !== null && failure instanceof ProblemError && failure.code === "tls.settings_changed";
  // Only fields on screen take the server's field errors; the others go to the alert.
  const shown = form.authority === "custom" ? [...ALWAYS_SHOWN, ...CUSTOM_ONLY] : ALWAYS_SHOWN;
  const server = failure ? formErrors(failure, shown) : { fields: {} as Record<string, MessageDescriptor>, form: null };
  const fieldError = (field: Field) => {
    const message = errors[field] ?? server.fields[field];
    return message ? i18n._(message) : undefined;
  };
  const namesOf = (domain: string, offered: string[]) => [...offered, ...form.known.filter((name) => !offered.includes(name) && domainOf(name, tls) === domain)];
  const { dropped } = splitNames(form, tls);
  const allNames = tls.candidates.flatMap((candidate) => namesOf(candidate.domain, candidate.names));
  const preflight = state.preflight;
  const hostnameAddresses = preflight.answer?.hostnameAddresses.join(", ") ?? "";
  const droppedNames = dropped.join(", ");
  const results = new Map((preflight.answer?.results ?? []).map((result) => [result.name, result]));
  const directory = directoryOf(form);

  /** An edit: the first one takes the snapshot the form shows from then on. */
  const update = (edits: Edits, extra: Partial<Pick<Draft, "ticksAuto" | "eab" | "agreed">> = {}) => {
    setDraft((now) => {
      const current = now ?? newDraft(tls);
      const next = { ...current, ...extra, edits: { ...current.edits, ...edits } };
      // A change of the directory drops what was given for the one before, for good.
      if (directoryOf(effectiveForm(next, tls)) !== directoryOf(effectiveForm(current, tls))) return { ...next, eab: null, agreed: null };
      return next;
    });
    setErrors({});
    // The server's verdict was about the values before this edit.
    if (failure) controller.dismissFailure("acme");
  };
  const toggle = (name: string, on: boolean) =>
    update({ ticked: on ? [...form.ticked.filter((other) => other !== name), name] : form.ticked.filter((other) => other !== name) }, { ticksAuto: false });

  const check = () => controller.checkDns(allNames);
  // Names that point here are ticked by a check, until the administrator
  // ticks by hand, and only as many as a certificate holds.
  const pointing = (preflight.answer?.results ?? []).filter((result) => result.status === "ok").map((result) => result.name);
  const tooMany = pointing.length > MAX_OPTIONAL_NAMES;
  const pointingCount = pointing.length;
  const [applied, setApplied] = useState(preflight.answer);
  if (preflight.answer !== applied) {
    setApplied(preflight.answer);
    if (preflight.answer && !form.touched && !tooMany) {
      setDraft((now) => {
        const current = now ?? newDraft(tls);
        return { ...current, ticksAuto: true, edits: { ...current.edits, ticked: pointing } };
      });
    }
  }

  // The settings saved now have been read since the refusal: a state newer than
  // the one shown when the server refused, with another epoch.
  const fresh = draft !== null && refusedOn !== null && tls !== refusedOn.tls && (tls.settingsEpoch ?? null) !== draft.epoch;
  const discardChanges = () => {
    setDraft(null);
    controller.dismissFailure("acme");
  };
  /** Keeps the edits over the settings saved now, with their epoch. */
  const keepEditing = () => {
    setDraft((now) => (now ? { ...now, snapshot: savedSettings(tls), epoch: tls.settingsEpoch ?? null, review: true } : now));
    controller.dismissFailure("acme");
  };
  const savedNow = savedSettings(tls);
  const savedDirectory = savedNow.directory ?? t`none`;
  const savedContact = savedNow.contact || t`none`;
  const savedNames = savedNow.ticked.length;
  const savedKey = KEY_TYPES[savedNow.keyType] ? i18n._(KEY_TYPES[savedNow.keyType]!) : savedNow.keyType;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const checked = validate(form, tls);
    if ("errors" in checked) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    // The settings this form started from: changed meanwhile, the server refuses.
    const expectedEpoch = draft ? draft.epoch : (tls.settingsEpoch ?? null);
    const sent = form;
    const outcome = await controller.run({ kind: "acme", settings: { ...checked.settings, expectedEpoch } });
    const failed = controller.getState().failure;
    // The state shown when the server refused: Keep editing waits for a newer one.
    setRefusedOn(failed?.action === "acme" && problemCode(failed.error) === "tls.settings_changed" ? { tls: controller.getState().tls } : null);
    setUncertain(
      outcome === "failed" && failed?.action === "acme" && outcomeUnknown(failed.error)
        ? { sent, epoch: expectedEpoch, withEab: checked.settings.eab !== null }
        : null,
    );
    if (outcome === "done") {
      toast(tls.source === "acme" ? t`Saved. The server applies the new settings now.` : t`Saved. The server orders its certificate now; the page follows the order.`);
      onSaved();
    }
  };

  const radio = (value: Authority | AcmeChallenge | KeyType, label: ReactNode, hint?: ReactNode, disabled = false) => (
    <FormControlLabel
      value={value}
      control={<Radio />}
      disabled={disabled || saving}
      sx={{ alignItems: "flex-start", mt: 0.5 }}
      label={
        <Box sx={{ pt: 1 }}>
          <Typography component="span" sx={{ display: "block", fontWeight: 600 }}>
            {label}
          </Typography>
          {hint && (
            <Typography component="span" variant="body2" color="text.secondary" sx={{ display: "block" }}>
              {hint}
            </Typography>
          )}
        </Box>
      }
    />
  );

  const hostname = tls.hostname;
  const letsEncrypt = form.authority === "letsencrypt" || form.authority === "staging";
  const termsLink = !letsEncrypt ? null : (
      <Link href={LETS_ENCRYPT_TERMS} target="_blank" rel="noopener noreferrer">
        <Trans>Read Let's Encrypt's subscriber agreement</Trans>
      </Link>
    );
  const keyTypeChanged = tls.acme && tls.acme.keyType !== form.keyType;

  return (
    <Box component="form" onSubmit={(event) => void submit(event)} noValidate aria-label={t`Automatic certificate settings`}>
      <FormControl component="fieldset" sx={{ display: "block", mb: 2 }}>
        <FormLabel component="legend" id={`${id}-authority`} sx={{ fontWeight: 700, color: "text.primary" }}>
          <Trans>Certificate authority</Trans>
        </FormLabel>
        <RadioGroup aria-labelledby={`${id}-authority`} value={form.authority} onChange={(_event, value) => update({ authority: value as Authority })}>
          {radio("letsencrypt", t`Let's Encrypt`, t`Free, trusted everywhere. Certificates last 90 days and are renewed automatically.`)}
          {radio("staging", t`Let's Encrypt staging`, t`For trying the setup out: higher limits, but its certificates are not trusted by anyone.`)}
          {radio("custom", t`Another ACME authority`, t`Such as ZeroSSL, Google Trust Services or a private step-ca.`)}
        </RadioGroup>
        {fieldError("authority") && <FormHelperText error>{fieldError("authority")}</FormHelperText>}
      </FormControl>
      {form.authority === "custom" && (
        <Box sx={{ mb: 2, display: "grid", gap: 2 }}>
          <TextField
            label={t`Directory address`}
            value={form.url}
            onChange={(event) => update({ url: event.target.value })}
            error={Boolean(fieldError("directory"))}
            helperText={fieldError("directory") ?? t`The authority's ACME directory URL, such as https://acme.example.com/directory.`}
            disabled={saving}
            slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none", inputMode: "url" } }}
          />
          <Typography variant="body2" color="text.secondary">
            {/* The server keeps a stored key only for the directory it was given for. */}
            {tls.acme?.eab && form.url.trim() === tls.acme.directory ? (
              <Trans>A key for external account binding (EAB) is stored. Enter one only to replace it.</Trans>
            ) : (
              <Trans>Some authorities require external account binding (EAB): enter the key ID and HMAC key they gave you. Leave both empty otherwise.</Trans>
            )}
          </Typography>
          <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" } }}>
            <TextField
              label={t`EAB key ID`}
              value={form.eabKeyId}
              onChange={(event) => update({}, { eab: { directory, keyId: event.target.value, hmacKey: form.eabHmacKey } })}
              error={Boolean(fieldError("eab.keyId") ?? fieldError("eab"))}
              helperText={fieldError("eab.keyId") ?? fieldError("eab")}
              disabled={saving}
              autoComplete="off"
              slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" } }}
            />
            <TextField
              label={t`EAB HMAC key`}
              type="password"
              value={form.eabHmacKey}
              onChange={(event) => update({}, { eab: { directory, keyId: form.eabKeyId, hmacKey: event.target.value } })}
              error={Boolean(fieldError("eab.hmacKey") ?? fieldError("eab"))}
              helperText={fieldError("eab.hmacKey") ?? t`Base64url, as the authority gave it.`}
              disabled={saving}
              autoComplete="off"
              slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" } }}
            />
          </Box>
        </Box>
      )}
      <TextField
        label={t`Contact address (optional)`}
        type="email"
        value={form.contact}
        onChange={(event) => update({ contact: event.target.value })}
        error={Boolean(fieldError("contact"))}
        helperText={fieldError("contact") ?? t`The authority may write here about the account, for example when its terms change.`}
        disabled={saving}
        fullWidth
        sx={{ mb: 3, maxWidth: 520 }}
        slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" } }}
      />

      <FormControl component="fieldset" sx={{ display: "block", mb: 3 }} error={Boolean(fieldError("names"))}>
        <FormLabel component="legend" sx={{ fontWeight: 700, color: "text.primary" }}>
          <Trans>Names on the certificate</Trans>
        </FormLabel>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          <Trans>
            The server's host name is always on it. Add the names mail apps look up for each domain whose DNS points
            to this server; a name that doesn't is left out of the order, so it can't make the whole certificate fail.
          </Trans>
        </Typography>
        <FormControlLabel control={<Checkbox checked disabled />} label={<span dir="ltr">{hostname}</span>} />
        {tls.candidates.map((candidate) => (
          <Box key={candidate.domain} role="group" aria-label={candidate.domain} sx={{ mt: 1 }}>
            <Typography component="p" dir="ltr" sx={{ fontWeight: 600, textAlign: "start" }}>
              {candidate.domain}
            </Typography>
            {namesOf(candidate.domain, candidate.names).map((name) => {
              const result = results.get(name);
              return (
                <Box key={name} sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                  <FormControlLabel
                    control={<Checkbox checked={form.ticked.includes(name)} onChange={(event) => toggle(name, event.target.checked)} disabled={saving} />}
                    label={<span dir="ltr">{name}</span>}
                  />
                  {result && <PreflightBadge result={result} />}
                  {result && result.addresses.length > 0 && result.status !== "ok" && (
                    <Typography variant="body2" color="text.secondary" dir="ltr">
                      {result.addresses.join(", ")}
                    </Typography>
                  )}
                </Box>
              );
            })}
          </Box>
        ))}
        {dropped.length > 0 && (
          <Alert severity="info" role="note" sx={{ mt: 1 }}>
            <Trans>
              No longer on the list: <span dir="ltr">{droppedNames}</span>. They belong to domains this server no longer
              hosts, so saving removes them from the certificate.
            </Trans>
          </Alert>
        )}
        {tooMany && !form.touched && (
          <Alert severity="info" role="note" sx={{ mt: 1 }}>
            <Trans>
              {pointingCount} names point here, more than the 99 a certificate holds besides the host name, so none was
              ticked. Tick the ones to include.
            </Trans>
          </Alert>
        )}
        {fieldError("names") && <FormHelperText>{fieldError("names")}</FormHelperText>}
        <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap", mt: 1.5 }}>
          <Button variant="outlined" onClick={check} disabled={preflight.busy} startIcon={preflight.busy ? <CircularProgress size={16} color="inherit" aria-hidden /> : null}>
            <Trans>Check DNS</Trans>
          </Button>
          {preflight.answer && (
            <Typography variant="body2" role="status" color={preflight.answer.hostnameAddresses.length > 0 ? "text.secondary" : "error"}>
              {preflight.answer.hostnameAddresses.length > 0 ? (
                <Trans>
                  {hostname} resolves to <span dir="ltr">{hostnameAddresses}</span>. Names marked "Points here" resolve to the same
                  addresses.
                </Trans>
              ) : (
                <Trans>{hostname} doesn't resolve to an address, so no certificate can be ordered. Add its A or AAAA record first.</Trans>
              )}
            </Typography>
          )}
        </Box>
        {preflight.error ? <FailureAlert error={preflight.error} change={false} sx={{ mt: 1.5 }} /> : null}
      </FormControl>

      <FormControl component="fieldset" sx={{ display: "block", mb: 3 }} error={Boolean(fieldError("challenge"))}>
        <FormLabel component="legend" id={`${id}-challenge`} sx={{ fontWeight: 700, color: "text.primary" }}>
          <Trans>How the authority checks the names</Trans>
        </FormLabel>
        <RadioGroup aria-labelledby={`${id}-challenge`} value={form.challenge} onChange={(_event, value) => update({ challenge: value as AcmeChallenge })}>
          {radio("tls-alpn-01", t`TLS-ALPN-01 on port 443 (recommended)`, t`Needs nothing more than the HTTPS port. It doesn't work behind a proxy that decrypts HTTPS in front of this server.`)}
          {radio(
            "http-01",
            t`HTTP-01 on port 80`,
            tls.httpChallengeAvailable
              ? t`Works behind a proxy that passes port 80 through.`
              : t`Not available: set acme_listen in the [http] section of the configuration file and publish port 80 first.`,
            !tls.httpChallengeAvailable,
          )}
        </RadioGroup>
        {fieldError("challenge") && <FormHelperText>{fieldError("challenge")}</FormHelperText>}
      </FormControl>

      <FormControl component="fieldset" sx={{ display: "block", mb: 3 }} error={Boolean(fieldError("keyType"))}>
        <FormLabel component="legend" id={`${id}-key`} sx={{ fontWeight: 700, color: "text.primary" }}>
          <Trans>Kind of key</Trans>
        </FormLabel>
        <RadioGroup aria-labelledby={`${id}-key`} value={form.keyType} onChange={(_event, value) => update({ keyType: value as KeyType })}>
          {radio("ecdsa-p256", t`ECDSA P-256 (recommended)`, t`Small and fast; every current mail server and app supports it.`)}
          {radio("rsa-2048", t`RSA 2048`, t`Only for very old mail servers that don't support ECDSA.`)}
        </RadioGroup>
        {fieldError("keyType") && <FormHelperText>{fieldError("keyType")}</FormHelperText>}
        {keyTypeChanged && (
          <Alert severity="warning" role="note" sx={{ mt: 1 }}>
            <Trans>
              The kind of key applies to the next key: the current key, and its TLSA record, stay as they are. To move
              to the new kind, make a new key with the key rotation steps below once this is saved.
            </Trans>
          </Alert>
        )}
      </FormControl>

      <FormControl error={Boolean(fieldError("agreeTerms"))} sx={{ display: "block", mb: 2 }}>
        <FormControlLabel
          control={<Checkbox checked={form.agreeTerms} onChange={(event) => update({}, { agreed: { directory, value: event.target.checked } })} disabled={saving} />}
          label={
            !letsEncrypt ? (
              <Trans>I accept the terms of service of this certificate authority</Trans>
            ) : (
              <Trans>I accept Let's Encrypt's subscriber agreement</Trans>
            )
          }
        />
        {termsLink && <Box sx={{ ml: 4 }}>{termsLink}</Box>}
        {fieldError("agreeTerms") && <FormHelperText>{fieldError("agreeTerms")}</FormHelperText>}
      </FormControl>

      {changedElsewhere && (
        <Alert
          severity="warning"
          role="alert"
          sx={{ mb: 2 }}
          action={
            <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
              <Button color="inherit" size="small" onClick={discardChanges}>
                <Trans>Discard my changes</Trans>
              </Button>
              {/* Rebased only on the settings saved now, once read; a failed read is tried again. */}
              {fresh ? (
                <Button color="inherit" size="small" onClick={keepEditing}>
                  <Trans>Keep editing</Trans>
                </Button>
              ) : (
                <Button color="inherit" size="small" onClick={controller.refresh} disabled={state.loading}>
                  <Trans>Try again</Trans>
                </Button>
              )}
            </Box>
          }
        >
          {fresh ? (
            <Trans>
              Another administrator changed these settings while you edited them, so nothing was saved. Saved now:
              directory {savedDirectory}, contact {savedContact}, {savedNames} optional names, {savedKey}.
            </Trans>
          ) : state.loading ? (
            <Trans>Another administrator changed these settings while you edited them, so nothing was saved. Reading what is saved now…</Trans>
          ) : (
            <Trans>
              Another administrator changed these settings while you edited them, so nothing was saved, and the settings
              saved now couldn't be read.
            </Trans>
          )}
        </Alert>
      )}
      {draft?.review && !changedElsewhere && (
        <Alert severity="info" role="status" sx={{ mb: 2 }}>
          <Trans>Your changes are kept over the settings saved now. Review them, then save again.</Trans>
        </Alert>
      )}
      {failure && server.form && !changedElsewhere ? <FailureAlert error={failure} onClose={() => controller.dismissFailure("acme")} sx={{ mb: 2 }} /> : null}
      <Button
        type="submit"
        variant="contained"
        disabled={state.busy !== null}
        startIcon={saving ? <CircularProgress size={16} color="inherit" aria-hidden /> : null}
      >
        {tls.source === "acme" ? <Trans>Save settings</Trans> : <Trans>Use automatic certificates</Trans>}
      </Button>
    </Box>
  );
}

/** Automatic certificates from an ACME authority: status, renewal and settings. */
export function AcmeSection(props: SectionProps) {
  const { t } = useLingui();
  const [formKey, setFormKey] = useState(0);
  const { tls } = props;
  return (
    <Surface
      title={t`Automatic certificate (ACME)`}
      description={
        tls.source === "acme" ? (
          <Trans>The server gets its certificate from the authority below and renews it by itself, well before it expires.</Trans>
        ) : (
          <Trans>Let the server get a free certificate from Let's Encrypt or another ACME authority and renew it by itself. No certbot, no restart.</Trans>
        )
      }
      padded
    >
      {tls.acme && <AcmeStatusView {...props} />}
      <AcmeSettingsForm key={formKey} {...props} onSaved={() => setFormKey((now) => now + 1)} />
    </Surface>
  );
}
