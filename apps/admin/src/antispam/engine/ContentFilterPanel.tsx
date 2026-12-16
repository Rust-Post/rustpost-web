import { Trans, useLingui } from "@lingui/react/macro";
import Alert from "@mui/material/Alert";
import Switch from "@mui/material/Switch";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import type { EngineDocument } from "../../api/engine.ts";
import { Surface } from "../../components/Surface.tsx";
import { useLinkProps } from "../../router.tsx";
import { ANALYZERS, CATEGORIES, CATEGORY_DEFAULTS, analyzerOf, capOf, getPath, sameJson, usesRspamd } from "./document.ts";
import { useEngine } from "./EngineContext.tsx";
import { EngineSection } from "./EngineSection.tsx";
import { EngineNumberField, EngineSelect, EngineSwitch, FieldGrid, useFieldError, useNumberText } from "./fields.tsx";
import { ANALYZER_DESCRIPTIONS, ANALYZER_LABELS, CATEGORY_LABELS, MODE_LABELS } from "./text.ts";

const numeric = { dir: "ltr", inputMode: "decimal", autoComplete: "off" } as const;

/** A number in a table cell bound to a whole object at `path` (an analyzer or a cap). */
function CellNumber({
  path,
  field,
  value,
  label,
  build,
}: {
  path: string;
  field: string;
  value: number;
  label: string;
  build: (next: number) => unknown;
}) {
  const { i18n, t } = useLingui();
  const { controller, state } = useEngine();
  const invalidKey = `${path}.${field}`;
  const { text, invalid, change } = useNumberText(invalidKey, value);
  const serverError = useFieldError(invalidKey);
  return (
    <TextField
      size="small"
      value={text}
      // Setting the whole object also clears the invalid text kept below it.
      onChange={(event) => change(event.target.value, (parsed) => controller.set(path, build(parsed ?? 0)))}
      error={invalid || Boolean(serverError)}
      helperText={invalid ? t`Enter a number.` : serverError ? i18n._(serverError) : undefined}
      disabled={state.busy === "save"}
      sx={{ width: 104 }}
      slotProps={{ htmlInput: { ...numeric, "aria-label": label } }}
    />
  );
}

/**
 * The value to store for an object field (an analyzer, a cap): what is
 * saved when the object means the same as the saved one, so putting a
 * field back is no change, else `next`.
 */
function objectValue<T>(base: EngineDocument, path: string, next: T, effective: (document: EngineDocument) => T): unknown {
  return sameJson(next, effective(base)) ? getPath(base, path) : next;
}

function AnalyzersTable({ draft, available }: { draft: EngineDocument; available: readonly string[] }) {
  const { t, i18n } = useLingui();
  const { controller, state } = useEngine();
  const names = [...ANALYZERS, ...available.filter((name) => !(ANALYZERS as readonly string[]).includes(name))];
  return (
    <TableContainer>
      <Table aria-label={t`Analyzers`}>
        <TableHead>
          <TableRow>
            <TableCell>
              <Trans>Analyzer</Trans>
            </TableCell>
            <TableCell>
              <Trans>On</Trans>
            </TableCell>
            <TableCell>
              <Trans>Multiplier</Trans>
            </TableCell>
            <TableCell>
              <Trans>Observe only</Trans>
            </TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {names.map((name) => {
            const settings = analyzerOf(draft, name);
            const path = `analyzers.${name}`;
            const store = (next: typeof settings) =>
              state.base ? objectValue(state.base.settings, path, next, (document) => analyzerOf(document, name)) : next;
            const label = ANALYZER_LABELS[name] ? i18n._(ANALYZER_LABELS[name]) : name;
            const rspamd = name === "rspamd";
            const enabled = rspamd ? usesRspamd(String(draft.mode)) : settings.enabled;
            const notHere = available.length > 0 && !available.includes(name) && !rspamd;
            return (
              <TableRow key={name}>
                <TableCell sx={{ verticalAlign: "top" }}>
                  <Typography component="span" sx={{ display: "block", fontWeight: 600 }}>
                    {label}
                  </Typography>
                  <Typography component="span" variant="body2" color="text.secondary" sx={{ display: "block" }}>
                    {ANALYZER_DESCRIPTIONS[name] ? i18n._(ANALYZER_DESCRIPTIONS[name]) : null}
                    {notHere && (
                      <>
                        {" "}
                        <Trans>This server doesn't run it.</Trans>
                      </>
                    )}
                  </Typography>
                </TableCell>
                <TableCell sx={{ verticalAlign: "top" }}>
                  <Switch
                    checked={enabled}
                    disabled={rspamd || state.busy === "save"}
                    onChange={(_event, checked) => controller.set(path, store({ ...settings, enabled: checked }))}
                    slotProps={{ input: { "aria-label": t`Run ${label}` } }}
                  />
                </TableCell>
                <TableCell sx={{ verticalAlign: "top" }}>
                  <CellNumber
                    path={path}
                    field="multiplier"
                    value={settings.multiplier}
                    label={t`Multiplier of ${label}`}
                    build={(multiplier) => store({ ...settings, multiplier })}
                  />
                </TableCell>
                <TableCell sx={{ verticalAlign: "top" }}>
                  <Switch
                    checked={settings.observe}
                    disabled={state.busy === "save"}
                    onChange={(_event, checked) => controller.set(path, store({ ...settings, observe: checked }))}
                    slotProps={{ input: { "aria-label": t`Only observe ${label}` } }}
                  />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function CategoriesTable({ draft }: { draft: EngineDocument }) {
  const { t, i18n } = useLingui();
  const { state } = useEngine();
  return (
    <TableContainer>
      <Table aria-label={t`Category caps`}>
        <TableHead>
          <TableRow>
            <TableCell>
              <Trans>Category</Trans>
            </TableCell>
            <TableCell>
              <Trans>Most it can add</Trans>
            </TableCell>
            <TableCell>
              <Trans>Most it can take off</Trans>
            </TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {CATEGORIES.map((category) => {
            const cap = capOf(draft, category);
            const path = `categories.${category}`;
            const label = i18n._(CATEGORY_LABELS[category]!);
            // A cap equal to the default is not saved, so "reset weights" can find it.
            // A cap equal to the saved one is no change; one equal to the default is not saved, so "reset weights" finds it.
            const build = (next: typeof cap) =>
              state.base && sameJson(next, capOf(state.base.settings, category))
                ? getPath(state.base.settings, path)
                : sameJson(next, CATEGORY_DEFAULTS[category])
                  ? undefined
                  : next;
            return (
              <TableRow key={category}>
                <TableCell>{label}</TableCell>
                <TableCell>
                  <CellNumber
                    path={path}
                    field="maxPositive"
                    value={cap.maxPositive}
                    label={t`Most ${label} can add`}
                    build={(maxPositive) => build({ ...cap, maxPositive })}
                  />
                </TableCell>
                <TableCell>
                  <CellNumber
                    path={path}
                    field="maxNegative"
                    value={cap.maxNegative}
                    label={t`Most ${label} can take off`}
                    build={(maxNegative) => build({ ...cap, maxNegative })}
                  />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function Form() {
  const { t, i18n } = useLingui();
  const link = useLinkProps();
  const { state, draft } = useEngine();
  if (!draft || !state.base) return null;
  const mode = String(draft.mode);
  const quarantineOn = draft.quarantineThreshold !== null && draft.quarantineThreshold !== undefined;
  const domainsLink = link({ page: "domains" });
  return (
    <>
      <Surface
        title={t`How the content filter decides`}
        description={t`The content filter reads each message after the sender checks of the General tab and adds its own score. The thresholds for Junk and for refusing are the ones of the General tab; each domain can have its own on its page.`}
        padded
      >
        <FieldGrid>
          <EngineSelect
            path="mode"
            label={t`Engine`}
            options={Object.entries(MODE_LABELS).map(([value, label]) => [value, i18n._(label)] as const)}
            helperText={t`Rspamd is optional and runs next to the server; set its address in the Rspamd tab.`}
          />
          {mode === "shadow" && (
            <EngineSelect
              path="primary"
              label={t`In shadow mode, deliver by`}
              options={Object.entries({ native: t`The built-in engine`, rspamd: t`Rspamd` })}
              helperText={t`The other engine's verdict is only recorded, and differences are listed under Rspamd.`}
            />
          )}
        </FieldGrid>
        <EngineSwitch
          path="observe"
          label={t`Observe only`}
          description={t`Analyze and record everything in the message trace, but let nothing the content filter finds change where mail goes. Use it to try new settings safely.`}
        />
        <EngineSwitch
          path="contentReject"
          label={t`Let the content score refuse mail`}
          description={t`Off: a message whose score reaches the refusal threshold because of its content goes to Junk or quarantine instead. The sender checks of the General tab can still refuse.`}
        />
        {draft.contentReject && (
          <Alert severity="warning" role="status" sx={{ mb: 2 }}>
            <Trans>
              With this on, mail is refused because of what it says. A refused message is not delivered anywhere, so a false positive is lost for the
              recipient; only the sender is told. Keep it off unless the filter has proved itself in observation, and prefer quarantine.
            </Trans>
          </Alert>
        )}
      </Surface>

      <Surface
        title={t`Quarantine`}
        description={t`Quarantined messages are held on the server instead of being delivered, until an administrator releases or deletes them, or they expire.`}
        padded
      >
        <FieldGrid>
          <EngineNumberField
            path="quarantineThreshold"
            empty={null}
            label={t`Hold in quarantine at a score of`}
            helperText={
              quarantineOn
                ? t`From this score up to the refusal threshold, messages are held instead of going to Junk.`
                : t`Empty: no quarantine; such messages go to Junk.`
            }
          />
          <EngineNumberField path="quarantineDays" whole label={t`Keep held messages for (days)`} helperText={t`From 1 to 3650.`} />
        </FieldGrid>
        <Typography variant="body2" color="text.secondary">
          <Trans>
            Users can turn quarantine off for their own mail in the webmail; domains can change it on their pages (
            <a href={domainsLink.href} onClick={domainsLink.onClick}>
              Domains
            </a>
            ).
          </Trans>
        </Typography>
      </Surface>

      <Surface title={t`Header fields`} description={t`What the filter adds to each delivered message.`} padded>
        <EngineSwitch path="headers.status" label={t`X-Spam-Status: the verdict and the rules that fired`} fallback />
        <EngineSwitch path="headers.score" label={t`X-Spam-Score: the total score`} fallback />
        <EngineSwitch path="headers.flag" label={t`X-Spam-Flag: YES for Junk and quarantine`} fallback />
        <EngineSwitch path="headers.report" label={t`X-Spam-Report: each rule with its score`} />
        <EngineSwitch
          path="headers.stripIncoming"
          label={t`Remove X-Spam and X-Rspamd fields that come with the message`}
          description={t`Anybody can write these fields; keep this on so mail clients only see this server's.`}
          fallback
        />
      </Surface>

      <Surface
        title={t`Limits`}
        description={t`Bounds that keep a huge or malicious message from slowing delivery. A message over a limit is analyzed in part.`}
        padded
      >
        <FieldGrid columns={3}>
          <EngineNumberField path="limits.maxMessageBytes" whole label={t`Bytes analyzed per message`} />
          <EngineNumberField path="limits.maxMimeParts" whole label={t`MIME parts`} />
          <EngineNumberField path="limits.maxMimeDepth" whole label={t`MIME depth`} />
          <EngineNumberField path="limits.maxUrls" whole label={t`Links`} />
          <EngineNumberField path="limits.maxTextBytes" whole label={t`Bytes of text`} />
          <EngineNumberField path="limits.maxHtmlBytes" whole label={t`Bytes of HTML`} />
          <EngineNumberField path="limits.maxAttachments" whole label={t`Attachments`} />
          <EngineNumberField path="limits.analyzerTimeoutMs" whole label={t`Time per analyzer (ms)`} />
          <EngineNumberField path="limits.totalTimeoutMs" whole label={t`Time per message (ms)`} />
          <EngineNumberField path="limits.maxConcurrent" whole label={t`Messages analyzed at once`} />
        </FieldGrid>
      </Surface>

      <Surface
        title={t`Analyzers`}
        description={t`Each analyzer reports rules; a rule's weight times the analyzer's multiplier is what it adds to the score. An analyzer that only observes is recorded in the trace but counts nothing.`}
      >
        <AnalyzersTable draft={draft} available={state.base.analyzers} />
      </Surface>

      <Surface
        title={t`Category caps`}
        description={t`However many rules of a category fire, together they add at most this much, and take off at most that much. This keeps one kind of evidence from deciding alone.`}
      >
        <CategoriesTable draft={draft} />
      </Surface>
    </>
  );
}

/** Mode, observation, refusals, quarantine, header fields, limits, analyzers and caps. */
export function ContentFilterPanel() {
  return (
    <EngineSection>
      <Form />
    </EngineSection>
  );
}
