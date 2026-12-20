import { Trans, useLingui } from "@lingui/react/macro";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import SearchIcon from "@mui/icons-material/Search";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import MenuItem from "@mui/material/MenuItem";
import Skeleton from "@mui/material/Skeleton";
import Switch from "@mui/material/Switch";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { ConfirmDialog, MONO_STACK } from "@rustpost/ui";
import { memo, useDeferredValue, useState } from "react";
import { engineApi, type EngineDocument, type EngineRule, type RuleOverride } from "../../api/engine.ts";
import { LoadError } from "../../components/LoadError.tsx";
import { hideBelow } from "../../components/styles.ts";
import { Surface } from "../../components/Surface.tsx";
import { useLoad } from "../../components/useLoad.ts";
import { ANALYZERS, CATEGORIES, cleanOverride, parseDecimal } from "./document.ts";
import { useEngine } from "./EngineContext.tsx";
import { EngineSection } from "./EngineSection.tsx";
import { useFieldError } from "./fields.tsx";
import { isDirty, type EngineSettingsController } from "./settingsController.ts";
import { ANALYZER_LABELS, CATEGORY_LABELS, engineProblem } from "./text.ts";

const ALL = "all";
const numeric = { dir: "ltr", inputMode: "decimal", autoComplete: "off" } as const;

interface RowProps {
  rule: EngineRule;
  override: RuleOverride | undefined;
  invalidText: string | undefined;
  controller: EngineSettingsController;
  busy: boolean;
}

/** One rule: its switch, its weight and a way back to the default. */
const RuleRow = memo(function RuleRow({ rule, override, invalidText, controller, busy }: RowProps) {
  const { t, i18n } = useLingui();
  const path = `rules.${rule.id}`;
  const weight = override?.weight ?? rule.defaultWeight;
  const enabled = override?.enabled ?? true;
  // Derived on every render (as useNumberText does), so it never disagrees with the controller.
  const [local, setLocal] = useState<string | null>(null);
  const text = invalidText ?? (local !== null && parseDecimal(local) === weight ? local : String(weight));
  const serverError = useFieldError(path);
  const customized = !enabled || weight !== rule.defaultWeight || invalidText !== undefined;
  const update = (next: RuleOverride) => {
    const clean: RuleOverride = { ...next };
    if (clean.weight === rule.defaultWeight) delete clean.weight;
    controller.set(path, cleanOverride(clean));
  };
  const standard = String(rule.defaultWeight);
  const analyzer = ANALYZER_LABELS[rule.analyzer] ? i18n._(ANALYZER_LABELS[rule.analyzer]!) : rule.analyzer;
  const category = CATEGORY_LABELS[rule.category] ? i18n._(CATEGORY_LABELS[rule.category]!) : rule.category;
  return (
    <TableRow>
      <TableCell sx={{ verticalAlign: "top" }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
          <Typography component="span" dir="ltr" sx={{ fontFamily: MONO_STACK, fontWeight: 700, fontSize: 14, overflowWrap: "anywhere" }}>
            {rule.id}
          </Typography>
          {customized && <Chip size="small" variant="outlined" color="primary" label={t`Customized`} />}
        </Box>
        <Typography component="span" variant="body2" color="text.secondary" sx={{ display: "block" }}>
          {rule.description}
        </Typography>
        <Typography component="span" variant="caption" color="text.secondary" sx={{ display: "block" }}>
          {analyzer} · {category}
        </Typography>
      </TableCell>
      <TableCell sx={{ verticalAlign: "top" }}>
        <Switch
          checked={enabled}
          disabled={busy}
          onChange={(_event, checked) => update({ weight: override?.weight, enabled: checked ? undefined : false })}
          slotProps={{ input: { "aria-label": t`Use ${rule.id}` } }}
        />
      </TableCell>
      <TableCell sx={{ verticalAlign: "top" }}>
        <TextField
          size="small"
          value={text}
          onChange={(event) => {
            const parsed = parseDecimal(event.target.value);
            setLocal(parsed === null ? null : event.target.value);
            if (parsed === null) controller.setInvalid(path, event.target.value);
            else update({ enabled: override?.enabled, weight: parsed });
          }}
          error={invalidText !== undefined || Boolean(serverError)}
          helperText={invalidText !== undefined ? t`Enter a number.` : serverError ? i18n._(serverError) : undefined}
          disabled={busy}
          sx={{ width: 104 }}
          slotProps={{ htmlInput: { ...numeric, "aria-label": t`Weight of ${rule.id}` } }}
        />
      </TableCell>
      <TableCell sx={{ ...hideBelow("sm"), verticalAlign: "top", pt: 3 }}>
        <span dir="ltr">{standard}</span>
      </TableCell>
      <TableCell align="right" sx={{ verticalAlign: "top", py: 1.5 }}>
        <Tooltip title={t`Restore ${rule.id} to its default, weight ${standard}`}>
          <span>
            <IconButton
              aria-label={t`Restore ${rule.id} to its default, weight ${standard}`}
              disabled={busy || !customized}
              onClick={() => {
                setLocal(null);
                controller.discard([path]);
                controller.set(path, undefined);
              }}
            >
              <RestartAltIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
      </TableCell>
    </TableRow>
  );
});

function RulesTable({ rules, draft }: { rules: EngineRule[]; draft: EngineDocument }) {
  const { t, i18n } = useLingui();
  const { controller, state } = useEngine();
  const [analyzer, setAnalyzer] = useState(ALL);
  const [category, setCategory] = useState(ALL);
  const [query, setQuery] = useState("");
  const [onlyCustom, setOnlyCustom] = useState(false);
  const search = useDeferredValue(query.trim().toLowerCase());
  const overrides = draft.rules ?? {};
  const visible = rules.filter((rule) => {
    if (analyzer !== ALL && rule.analyzer !== analyzer) return false;
    if (category !== ALL && rule.category !== category) return false;
    if (search && !`${rule.id} ${rule.description}`.toLowerCase().includes(search)) return false;
    if (onlyCustom) {
      const override = overrides[rule.id];
      if (!override && !(`rules.${rule.id}` in state.invalid)) return false;
    }
    return true;
  });
  const busy = state.busy === "save";
  return (
    <>
      <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", px: { xs: 2, sm: 3 }, pb: 2 }}>
        <TextField
          label={t`Search rules`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          sx={{ flex: "2 1 220px" }}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            },
          }}
        />
        <TextField select label={t`Analyzer`} value={analyzer} onChange={(event) => setAnalyzer(event.target.value)} sx={{ flex: "1 1 160px" }}>
          <MenuItem value={ALL}>
            <Trans>All analyzers</Trans>
          </MenuItem>
          {ANALYZERS.filter((name) => rules.some((rule) => rule.analyzer === name)).map((name) => (
            <MenuItem key={name} value={name}>
              {ANALYZER_LABELS[name] ? i18n._(ANALYZER_LABELS[name]!) : name}
            </MenuItem>
          ))}
        </TextField>
        <TextField select label={t`Category`} value={category} onChange={(event) => setCategory(event.target.value)} sx={{ flex: "1 1 160px" }}>
          <MenuItem value={ALL}>
            <Trans>All categories</Trans>
          </MenuItem>
          {CATEGORIES.map((name) => (
            <MenuItem key={name} value={name}>
              {i18n._(CATEGORY_LABELS[name]!)}
            </MenuItem>
          ))}
        </TextField>
        <Box sx={{ display: "flex", alignItems: "center" }}>
          <Switch
            checked={onlyCustom}
            onChange={(_event, checked) => setOnlyCustom(checked)}
            slotProps={{ input: { "aria-label": t`Only customized rules` } }}
          />
          <Typography variant="body2">
            <Trans>Only customized</Trans>
          </Typography>
        </Box>
      </Box>
      <Typography variant="body2" color="text.secondary" role="status" sx={{ px: { xs: 2, sm: 3 }, pb: 1 }}>
        <Trans>
          {visible.length} of {rules.length} rules
        </Trans>
      </Typography>
      <TableContainer>
        <Table aria-label={t`Rules`}>
          <TableHead>
            <TableRow>
              <TableCell>
                <Trans>Rule</Trans>
              </TableCell>
              <TableCell>
                <Trans>On</Trans>
              </TableCell>
              <TableCell>
                <Trans>Weight</Trans>
              </TableCell>
              <TableCell sx={hideBelow("sm")}>
                <Trans>Default</Trans>
              </TableCell>
              <TableCell align="right">
                <Trans>Restore</Trans>
              </TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {visible.map((rule) => (
              <RuleRow
                key={rule.id}
                rule={rule}
                override={overrides[rule.id]}
                invalidText={state.invalid[`rules.${rule.id}`]}
                controller={controller}
                busy={busy}
              />
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </>
  );
}

function Rules() {
  const { t, i18n } = useLingui();
  const { controller, state, draft } = useEngine();
  const [confirming, setConfirming] = useState(false);
  const [resetTried, setResetTried] = useState(false);
  // The catalog (ids, descriptions, defaults); weights come from the document.
  const catalog = useLoad((signal) => engineApi.rules(signal), "engine-rules");
  if (!draft) return null;
  const dirty = isDirty(state);
  return (
    <Surface
      title={t`Rules`}
      description={t`Every rule the content filter can report, with the weight it adds to the score. A negative weight counts in favour of the message. Changes are saved with the other content filter settings.`}
      actions={
        <Tooltip title={dirty ? t`Save or discard your changes first.` : ""}>
          <span>
            <Button
              variant="outlined"
              startIcon={<RestartAltIcon />}
              disabled={dirty || state.busy !== null || state.conflict}
              onClick={() => setConfirming(true)}
            >
              <Trans>Restore default weights</Trans>
            </Button>
          </span>
        </Tooltip>
      }
    >
      {catalog.error ? (
        <Box sx={{ px: { xs: 2, sm: 3 } }}>
          <LoadError error={catalog.error} onRetry={catalog.reload} />
        </Box>
      ) : !catalog.data ? (
        <Box sx={{ px: { xs: 2, sm: 3 }, pb: 2 }}>
          <Skeleton height={44} />
          <Skeleton height={44} />
          <Skeleton height={44} />
        </Box>
      ) : (
        <RulesTable rules={catalog.data} draft={draft} />
      )}
      <ConfirmDialog
        open={confirming}
        title={t`Restore default weights?`}
        confirmLabel={t`Restore defaults`}
        busy={state.busy === "reset"}
        error={
          state.saveError && resetTried ? (
            <Alert severity="error" role="alert">
              {i18n._(engineProblem(state.saveError))}
            </Alert>
          ) : undefined
        }
        onClose={() => {
          setConfirming(false);
          setResetTried(false);
        }}
        onConfirm={async () => {
          // Only this dialog's own attempt explains a failure here, not an earlier save's.
          setResetTried(true);
          const done = await controller.resetWeights();
          // A conflict is explained by the save bar.
          if (done || controller.getState().conflict) setConfirming(false);
        }}
      >
        <Trans>
          Every rule weight, analyzer multiplier and category cap goes back to its default, on every server. Rules you switched off stay off.
        </Trans>
      </ConfirmDialog>
    </Surface>
  );
}

/** The catalog of rules with their weights and switches. */
export function RulesPanel() {
  return (
    <EngineSection>
      <Rules />
    </EngineSection>
  );
}
