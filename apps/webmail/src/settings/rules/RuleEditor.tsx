import { useLingui } from "@lingui/react/macro";
import AddIcon from "@mui/icons-material/Add";
import CloseIcon from "@mui/icons-material/Close";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import Chip from "@mui/material/Chip";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormHelperText from "@mui/material/FormHelperText";
import IconButton from "@mui/material/IconButton";
import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { Mailbox } from "@rustpost/jmap-client";
import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { ConfirmDialog } from "../../mail/Dialogs.tsx";
import { MoveDialog } from "../../mail/MoveDialog.tsx";
import {
  ACTIONS,
  draftAddresses,
  emptyAction,
  emptyCondition,
  FIELD_OPS,
  FIELDS,
  toRule,
  type ActionDraft,
  type ConditionDraft,
  type RuleDraft,
} from "./draft.ts";
import { useFolders, useIntlLocale } from "./hooks.ts";
import { ACTION_LABELS, defaultRuleName, FIELD_LABELS, OP_LABELS, PROBLEM_LABELS } from "./labels.ts";
import { MAX_ACTIONS, MAX_CONDITIONS, MAX_FORWARD, ruleProblems, type ProblemAt, type Rule } from "./sieve.ts";

const ltr = { dir: "ltr" } as const;
const ERROR_SUFFIX = "-error";
const CONDITION_AT = "condition";
const EXCEPTION_AT = "exception";
const ACTION_AT = "action";

export interface RuleEditorProps {
  open: boolean;
  /** The rule as it starts; `isNew` decides the title. */
  initial: RuleDraft;
  isNew: boolean;
  mailboxes: readonly Mailbox[];
  ownAddresses: readonly string[];
  redirect: "any" | "local" | "off";
  saving?: boolean;
  onSave: (rule: Rule) => void;
  onClose: () => void;
}

/** "New rule" / "Edit rule" (sieve.md 7.3). Full screen on phones. */
export function RuleEditor({ open, initial, isNew, mailboxes, ownAddresses, redirect, saving, onSave, onClose }: RuleEditorProps) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const locale = useIntlLocale();
  const folders = useFolders(mailboxes);
  const base = useId();
  const titleId = `${base}-title`;
  const [draft, setDraft] = useState(initial);
  const [problems, setProblems] = useState<ProblemAt[] | null>(null);
  const [showExceptions, setShowExceptions] = useState(initial.exceptions.length > 0);
  const [picking, setPicking] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [startJson] = useState(() => JSON.stringify(initial));
  const dirty = JSON.stringify(draft) !== startJson;

  const shownName = draft.nameTouched ? draft.name : defaultRuleName(i18n, toRule({ ...draft, name: "" }).conditions[0], locale);
  const rule = useMemo(() => toRule({ ...draft, name: shownName }), [draft, shownName]);
  const live = problems ? ruleProblems(rule, { ownAddresses, redirect }) : [];
  const problemsAt = (at: string) => live.filter((problem) => problem.at === at);
  const fieldId = (at: string) => `${base}-${at}`;
  const errorId = (at: string) => `${base}-${at}${ERROR_SUFFIX}`;

  const update = (patch: Partial<RuleDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const setCondition = (list: "conditions" | "exceptions", key: string, patch: Partial<ConditionDraft>) =>
    setDraft((current) => ({
      ...current,
      [list]: current[list].map((condition) => {
        if (condition.key !== key) return condition;
        const next = { ...condition, ...patch };
        if (patch.field && patch.field !== condition.field) next.op = FIELD_OPS[patch.field][0]!;
        return next;
      }),
    }));
  const setAction = (key: string, patch: Partial<ActionDraft>) =>
    setDraft((current) => ({ ...current, actions: current.actions.map((action) => (action.key === key ? { ...action, ...patch } : action)) }));

  const save = () => {
    const found = ruleProblems(rule, { ownAddresses, redirect });
    setProblems(found);
    if (found.length > 0) {
      const first = found[0]!;
      requestAnimationFrame(() => document.getElementById(fieldId(first.at))?.focus());
      return;
    }
    onSave(rule);
  };

  const close = () => {
    if (dirty) setConfirmClose(true);
    else onClose();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save();
    }
  };

  const errorText = (at: string): ReactNode => {
    const found = problemsAt(at);
    if (found.length === 0) return null;
    return (
      <FormHelperText id={errorId(at)} error role="alert">
        {found.map((problem) => i18n._(PROBLEM_LABELS[problem.problem])).join(" ")}
      </FormHelperText>
    );
  };

  const hasSpam = draft.conditions.some((condition) => condition.field === "spam") || draft.exceptions.some((condition) => condition.field === "spam");
  const actionTypes = ACTIONS.filter((type) => type !== "forward" || redirect !== "off");

  const conditionRow = (list: "conditions" | "exceptions", condition: ConditionDraft, index: number) => {
    const at = `${list === "conditions" ? CONDITION_AT : EXCEPTION_AT}-${index}`;
    const invalid = problemsAt(at).length > 0;
    const legend = list === "conditions" ? t`Condition ${index + 1}` : t`Exception ${index + 1}`;
    const described = invalid ? errorId(at) : undefined;
    const ops = FIELD_OPS[condition.field];
    const opLabel = (op: string) => {
      if (condition.field === "attachment" || condition.field === "spam") return op === "is" ? i18n._(OP_LABELS.is) : i18n._(OP_LABELS.isNot);
      return i18n._(OP_LABELS[op as keyof typeof OP_LABELS]);
    };
    const firstInput = condition.field === "header" ? "name" : condition.field === "size" ? "amount" : condition.field === "attachment" || condition.field === "spam" ? "op" : "value";
    return (
      <Box component="fieldset" key={condition.key} sx={{ border: 0, p: 0, m: 0, mb: 1.5, minWidth: 0 }}>
        <Box component="legend" sx={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>
          {legend}
        </Box>
        <Box sx={{ display: "flex", gap: 1, alignItems: "flex-start", flexWrap: narrow ? "wrap" : "nowrap" }}>
          <TextField
            select
            size="small"
            label={t`Field`}
            value={condition.field}
            onChange={(event) => setCondition(list, condition.key, { field: event.target.value as ConditionDraft["field"] })}
            sx={{ width: narrow ? "100%" : 180, flexShrink: 0 }}
          >
            {FIELDS.map((field) => (
              <MenuItem key={field} value={field}>
                {i18n._(FIELD_LABELS[field])}
              </MenuItem>
            ))}
          </TextField>
          {condition.field === "header" && (
            <TextField id={firstInput === "name" ? fieldId(at) : undefined}
              size="small"
              label={t`Header name`}
              value={condition.name}
              onChange={(event) => setCondition(list, condition.key, { name: event.target.value })}
              error={problemsAt(at).some((problem) => problem.problem === "headerName")}
              slotProps={{ htmlInput: { ...ltr, spellCheck: false, "aria-describedby": described } }}
              sx={{ width: narrow ? "100%" : 160, flexShrink: 0 }}
            />
          )}
          <TextField id={firstInput === "op" ? fieldId(at) : undefined}
            select
            size="small"
            label={t`Operator`}
            value={condition.op}
            onChange={(event) => setCondition(list, condition.key, { op: event.target.value as ConditionDraft["op"] })}
            slotProps={{ htmlInput: {} }}
            sx={{ width: narrow ? "100%" : 170, flexShrink: 0 }}
          >
            {ops.map((op) => (
              <MenuItem key={op} value={op}>
                {opLabel(op)}
              </MenuItem>
            ))}
          </TextField>
          {condition.field === "size" ? (
            <Box sx={{ display: "flex", gap: 1, flex: 1, minWidth: 0 }}>
              <TextField id={fieldId(at)}
                size="small"
                label={t`Size`}
                value={condition.amount}
                onChange={(event) => setCondition(list, condition.key, { amount: event.target.value })}
                error={invalid}
                slotProps={{ htmlInput: { inputMode: "decimal", "aria-describedby": described } }}
                sx={{ flex: 1 }}
              />
              <TextField select size="small" label={t`Unit`} value={condition.unit} onChange={(event) => setCondition(list, condition.key, { unit: event.target.value as "KB" | "MB" })} sx={{ width: 96 }}>
                <MenuItem value="KB">{t`KB`}</MenuItem>
                <MenuItem value="MB">{t`MB`}</MenuItem>
              </TextField>
            </Box>
          ) : condition.field === "attachment" || condition.field === "spam" || condition.op === "exists" || condition.op === "notExists" ? (
            <Box sx={{ flex: 1 }} />
          ) : (
            <TextField id={firstInput === "value" ? fieldId(at) : undefined}
              size="small"
              label={t`Value`}
              value={condition.value}
              onChange={(event) => setCondition(list, condition.key, { value: event.target.value })}
              error={problemsAt(at).some((problem) => problem.problem === "valueRequired")}
              slotProps={{
                htmlInput: {
                  
                  "aria-describedby": described,
                  dir: condition.field === "from" || condition.field === "toCc" || condition.field === "listId" ? "ltr" : "auto",
                  spellCheck: false,
                },
              }}
              sx={{ flex: 1, minWidth: narrow ? "100%" : 0 }}
            />
          )}
          <IconButton
            aria-label={list === "conditions" ? t`Remove condition ${index + 1}` : t`Remove exception ${index + 1}`}
            onClick={() => setDraft((current) => ({ ...current, [list]: current[list].filter((item) => item.key !== condition.key) }))}
            disabled={list === "conditions" && draft.conditions.length === 1}
          >
            <DeleteOutlineIcon />
          </IconButton>
        </Box>
        {errorText(at)}
      </Box>
    );
  };

  const actionRow = (action: ActionDraft, index: number) => {
    const at = `${ACTION_AT}-${index}`;
    const invalid = problemsAt(at).length > 0;
    const described = invalid ? errorId(at) : undefined;
    const addAddress = () => {
      const addresses = draftAddresses(action);
      setAction(action.key, { to: [...new Set(addresses)], pending: "" });
    };
    return (
      <Box component="fieldset" key={action.key} sx={{ border: 0, p: 0, m: 0, mb: 1.5, minWidth: 0 }}>
        <Box component="legend" sx={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>
          {t`Action ${index + 1}`}
        </Box>
        <Box sx={{ display: "flex", gap: 1, alignItems: "flex-start", flexWrap: narrow ? "wrap" : "nowrap" }}>
          <TextField id={["delete", "markRead", "flag", "discard"].includes(action.type) || action.type === "forward" && redirect === "off" ? fieldId(at) : undefined}
            select
            size="small"
            label={t`Action`}
            value={action.type}
            onChange={(event) => setAction(action.key, { type: event.target.value as ActionDraft["type"] })}
            slotProps={{ htmlInput: {} }}
            sx={{ width: narrow ? "100%" : 220, flexShrink: 0 }}
          >
            {[...actionTypes, ...(actionTypes.includes(action.type) ? [] : [action.type])].map((type) => (
              <MenuItem key={type} value={type}>
                {i18n._(ACTION_LABELS[type])}
              </MenuItem>
            ))}
          </TextField>
          <Box sx={{ flex: 1, minWidth: narrow ? "100%" : 0 }}>
            {(action.type === "move" || action.type === "copy") && (
              <Button
                id={fieldId(at)}
                variant="outlined"
                color={invalid ? "error" : "inherit"}
                startIcon={<FolderOutlinedIcon />}
                onClick={() => setPicking(action.key)}
                aria-describedby={described}
                sx={{ justifyContent: "flex-start", textTransform: "none", width: "100%", minHeight: 40 }}
              >
                {action.mailboxId ? <span dir="auto">{folders.display(action.mailboxId, action.path)}</span> : t`Choose a folder…`}
              </Button>
            )}
            {action.type === "keyword" && (
              <TextField id={fieldId(at)}
                size="small"
                fullWidth
                label={t`Keyword`}
                value={action.keyword}
                onChange={(event) => setAction(action.key, { keyword: event.target.value })}
                error={invalid}
                slotProps={{ htmlInput: { ...ltr, spellCheck: false, "aria-describedby": described } }}
              />
            )}
            {action.type === "forward" && (
              <>
                <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5, mb: action.to.length > 0 ? 1 : 0 }}>
                  {action.to.map((address) => (
                    <Chip key={address} label={<span dir="ltr">{address}</span>} onDelete={() => setAction(action.key, { to: action.to.filter((item) => item !== address) })} size="small" />
                  ))}
                </Box>
                {action.to.length < MAX_FORWARD && (
                  <TextField id={fieldId(at)}
                    size="small"
                    fullWidth
                    label={t`Addresses`}
                    value={action.pending}
                    onChange={(event) => setAction(action.key, { pending: event.target.value })}
                    onKeyDown={(event) => {
                      if ((event.key === "Enter" && !event.ctrlKey && !event.metaKey) || event.key === ",") {
                        event.preventDefault();
                        addAddress();
                      }
                    }}
                    onBlur={addAddress}
                    error={invalid}
                    helperText={redirect === "local" ? t`Only addresses on this server` : undefined}
                    slotProps={{ htmlInput: { ...ltr, type: "email", spellCheck: false, autoCapitalize: "none", "aria-describedby": described } }}
                  />
                )}
                <FormControlLabel
                  control={<Checkbox checked={action.keepCopy} onChange={(event) => setAction(action.key, { keepCopy: event.target.checked })} />}
                  label={t`Keep a copy here`}
                />
              </>
            )}
            {action.type === "discard" && (
              <Typography variant="body2" color="warning.main" sx={{ pt: 1 }}>
                {t`Discarded messages cannot be recovered.`}
              </Typography>
            )}
          </Box>
          <IconButton aria-label={t`Remove action ${index + 1}`} onClick={() => setDraft((current) => ({ ...current, actions: current.actions.filter((item) => item.key !== action.key) }))} disabled={draft.actions.length === 1}>
            <DeleteOutlineIcon />
          </IconButton>
        </Box>
        {errorText(at)}
      </Box>
    );
  };

  const pickingAction = draft.actions.find((action) => action.key === picking);

  return (
    <>
      <Dialog open={open} onClose={close} aria-labelledby={titleId} fullScreen={narrow} fullWidth maxWidth="md" onKeyDown={onKeyDown}>
        <DialogTitle id={titleId} sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Box component="span" sx={{ flex: 1 }}>
            {isNew ? t`New rule` : t`Edit rule`}
          </Box>
          <IconButton aria-label={t`Close`} onClick={close} edge="end">
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers>
          {live.length > 0 && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {t`Some fields need attention.`}
            </Alert>
          )}
          <TextField id={fieldId("name")}
            fullWidth
            label={t`Name`}
            required
            value={shownName}
            onChange={(event) => update({ name: event.target.value, nameTouched: true })}
            error={problemsAt("name").length > 0}
            slotProps={{ htmlInput: { maxLength: 100, "aria-describedby": problemsAt("name").length > 0 ? errorId("name") : undefined } }}
            sx={{ mb: 0.5 }}
          />
          {errorText("name")}

          <Box component="section" aria-labelledby={`${base}-when`} sx={{ mt: 3 }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap", mb: 1.5 }}>
              <Typography id={`${base}-when`} component="h3" variant="subtitle1" sx={{ fontWeight: 700 }}>
                {t`When a message arrives that matches`}
              </Typography>
              <TextField
                select
                size="small"
                value={draft.match}
                onChange={(event) => update({ match: event.target.value as "all" | "any" })}
                slotProps={{ htmlInput: { "aria-label": t`Match all or any of the conditions` } }}
                sx={{ width: 110 }}
              >
                <MenuItem value="all">{t`all`}</MenuItem>
                <MenuItem value="any">{t`any`}</MenuItem>
              </TextField>
              <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                {t`of these conditions`}
              </Typography>
            </Box>
            <Box id={fieldId("conditions")} tabIndex={-1} sx={{ outline: "none" }}>
              {draft.conditions.map((condition, index) => conditionRow("conditions", condition, index))}
            </Box>
            {errorText("conditions")}
            <Button startIcon={<AddIcon />} onClick={() => update({ conditions: [...draft.conditions, emptyCondition()] })} disabled={draft.conditions.length >= MAX_CONDITIONS}>
              {t`Add condition`}
            </Button>
            {!hasSpam && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                {t`Messages the spam filter puts in Junk stay in Junk. Add a spam verdict condition to handle them yourself.`}
              </Typography>
            )}
          </Box>

          <Box component="section" aria-labelledby={`${base}-except`} sx={{ mt: 3 }}>
            {showExceptions ? (
              <>
                <Typography id={`${base}-except`} component="h3" variant="subtitle1" sx={{ fontWeight: 700, mb: 1.5 }}>
                  {t`Except if any of these`}
                </Typography>
                {draft.exceptions.map((condition, index) => conditionRow("exceptions", condition, index))}
                <Button startIcon={<AddIcon />} onClick={() => update({ exceptions: [...draft.exceptions, emptyCondition()] })} disabled={draft.exceptions.length >= MAX_CONDITIONS}>
                  {t`Add exception`}
                </Button>
              </>
            ) : (
              <Button
                id={`${base}-except`}
                startIcon={<AddIcon />}
                onClick={() => {
                  setShowExceptions(true);
                  update({ exceptions: [emptyCondition()] });
                }}
              >
                {t`Add exception`}
              </Button>
            )}
          </Box>

          <Box component="section" aria-labelledby={`${base}-do`} sx={{ mt: 3 }}>
            <Typography id={`${base}-do`} component="h3" variant="subtitle1" sx={{ fontWeight: 700, mb: 1.5 }}>
              {t`Do the following`}
            </Typography>
            <Box id={fieldId("actions")} tabIndex={-1} sx={{ outline: "none" }}>
              {draft.actions.map(actionRow)}
            </Box>
            {errorText("actions")}
            <Button startIcon={<AddIcon />} onClick={() => update({ actions: [...draft.actions, emptyAction("markRead")] })} disabled={draft.actions.length >= MAX_ACTIONS}>
              {t`Add action`}
            </Button>
          </Box>

          <FormControlLabel sx={{ mt: 2 }} control={<Checkbox checked={draft.stop} onChange={(event) => update({ stop: event.target.checked })} />} label={t`Stop processing more rules`} />
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2, flexDirection: narrow ? "column-reverse" : "row", gap: 1, "& > :not(style) ~ :not(style)": { marginInlineStart: narrow ? 0 : 1 } }}>
          <Button onClick={close} fullWidth={narrow}>
            {t`Cancel`}
          </Button>
          <Button variant="contained" onClick={save} disabled={saving} fullWidth={narrow}>
            {t`Save`}
          </Button>
        </DialogActions>
      </Dialog>
      <MoveDialog
        open={pickingAction !== undefined}
        title={t`Choose a folder`}
        mailboxes={mailboxes as Mailbox[]}
        folderName={folders.name}
        disabledIds={new Set()}
        confirmLabel={t`Choose`}
        onClose={() => setPicking(null)}
        onPick={(mailboxId) => {
          if (pickingAction && mailboxId) setAction(pickingAction.key, { mailboxId, path: folders.serverPath(mailboxId) });
          setPicking(null);
        }}
      />
      <ConfirmDialog
        open={confirmClose}
        title={t`Discard changes?`}
        confirmLabel={t`Discard`}
        cancelLabel={t`Keep editing`}
        danger
        onConfirm={() => {
          setConfirmClose(false);
          onClose();
        }}
        onClose={() => setConfirmClose(false)}
      >
        {t`Your changes to this rule have not been saved.`}
      </ConfirmDialog>
    </>
  );
}
