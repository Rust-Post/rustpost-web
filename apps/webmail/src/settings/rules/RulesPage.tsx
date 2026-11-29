import { useLingui } from "@lingui/react/macro";
import AddIcon from "@mui/icons-material/Add";
import CodeIcon from "@mui/icons-material/Code";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import RuleOutlinedIcon from "@mui/icons-material/RuleOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { EmptyState } from "@rustpost/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSession } from "../../auth/session.tsx";
import { dateTimeFormat } from "../../calendar/format.ts";
import { ConfirmDialog } from "../../mail/Dialogs.tsx";
import { useToast } from "../../shell/toasts.tsx";
import type { SettingsPageProps } from "../pages.ts";
import { emptyAction, emptyCondition, newRuleDraft, ruleDraft, type RuleDraft } from "./draft.ts";
import { useFolders, useIntlLocale, useScriptsStore } from "./hooks.ts";
import { formatNumber, ruleSummary, saveFailureText } from "./labels.ts";
import { RuleEditor } from "./RuleEditor.tsx";
import { RuleList } from "./RuleList.tsx";
import { RunDialog } from "./RunDialog.tsx";
import { ScriptEditor } from "./ScriptEditor.tsx";
import { ScriptsDialog } from "./ScriptsDialog.tsx";
import { MAX_RULES, newRuleId, type Rule } from "./sieve.ts";
import { activeScriptOf, rulesView, SaveError, useScripts } from "./store.ts";

const HIDDEN = { position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" } as const;

/** Settings → Rules (sieve.md 7.2). */
export default function RulesPage({ params, setDirty }: SettingsPageProps) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const locale = useIntlLocale();
  const toast = useToast();
  const { me } = useSession();
  const store = useScriptsStore();
  const status = useScripts(store, (state) => state.status);
  const scripts = useScripts(store, (state) => state.scripts);
  const ruleSet = useScripts(store, (state) => state.ruleSet);
  const mailboxes = useScripts(store, (state) => state.mailboxes);
  const ownAddresses = useScripts(store, (state) => state.ownAddresses);
  const limits = useScripts(store, (state) => state.limits);
  const saving = useScripts(store, (state) => state.saving);
  const folders = useFolders(mailboxes);
  const [editor, setEditor] = useState<{ draft: RuleDraft; isNew: boolean; key: number } | null>(() => {
    const draft = params?.draft as Rule | undefined;
    if (!draft) return null;
    const form = ruleDraft(draft);
    return {
      draft: {
        ...form,
        nameTouched: false,
        conditions: form.conditions.length > 0 ? form.conditions : [emptyCondition()],
        actions: form.actions.length > 0 ? form.actions : [emptyAction()],
      },
      isNew: true,
      key: 0,
    };
  });
  const [running, setRunning] = useState<Rule | null>(null);
  const [deleting, setDeleting] = useState<Rule | null>(null);
  const [scriptsOpen, setScriptsOpen] = useState(false);
  const [startOver, setStartOver] = useState(false);
  const [asScript, setAsScript] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [showDetails, setShowDetails] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(() => {
    store.load().then(
      () => setLoadFailed(false),
      () => setLoadFailed(true),
    );
  }, [store]);

  useEffect(() => {
    load();
    const onFocus = () => void store.checkState().catch(() => undefined);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [store, load]);

  const view = rulesView({ scripts, ruleSet });
  const rules = useMemo(() => ruleSet?.rules ?? [], [ruleSet]);
  const readOnly = limits.suspended;
  const active = activeScriptOf({ scripts });
  const summary = useCallback((rule: Rule) => ruleSummary(i18n, rule, locale, folders.display), [i18n, locale, folders]);

  const say = (text: string) => setAnnouncement(text);

  const commit = async (next: Rule[], changed: string[], done?: string) => {
    try {
      await store.saveRules({ rules: next }, changed);
      if (done) say(done);
    } catch (error) {
      const text = error instanceof SaveError ? saveFailureText(i18n, error.failure, locale, limits.maxSizeScript) : t`Your rules could not be saved. Try again.`;
      toast(text);
      say(text);
    }
  };

  const toggle = (rule: Rule) => {
    const name = rule.name;
    void commit(
      rules.map((candidate) => (candidate.id === rule.id ? { ...candidate, enabled: !candidate.enabled } : candidate)),
      [rule.id],
      rule.enabled ? t`${name} turned off` : t`${name} turned on`,
    );
  };

  const move = (rule: Rule, to: number) => {
    const from = rules.findIndex((candidate) => candidate.id === rule.id);
    if (from < 0 || to < 0 || to >= rules.length || to === from) return;
    const next = [...rules];
    next.splice(from, 1);
    next.splice(to, 0, rule);
    const name = rule.name;
    const position = formatNumber(to + 1, locale);
    const total = formatNumber(rules.length, locale);
    void commit(next, [rule.id], t`${name} moved to position ${position} of ${total}`);
  };

  const remove = (rule: Rule) => {
    const name = rule.name;
    void commit(
      rules.filter((candidate) => candidate.id !== rule.id),
      [],
      t`${name} deleted`,
    );
  };

  const duplicate = (rule: Rule) => {
    const index = rules.findIndex((candidate) => candidate.id === rule.id);
    const original = rule.name;
    const copy: Rule = { ...structuredClone(rule), id: newRuleId(rules.map((candidate) => candidate.id)), name: t`${original} (copy)`.slice(0, 100) };
    const next = [...rules];
    next.splice(index + 1, 0, copy);
    void commit(next, [copy.id], t`${original} duplicated`);
  };

  const saveEdited = (rule: Rule, isNew: boolean) => {
    setEditor(null);
    const name = rule.name;
    const next = isNew ? [...rules, rule] : rules.map((candidate) => (candidate.id === rule.id ? rule : candidate));
    void commit(next, [rule.id], isNew ? t`Rule ${name} created` : t`Rule ${name} saved`);
  };

  const newRule = () => setEditor({ draft: newRuleDraft(newRuleId(rules.map((rule) => rule.id))), isNew: true, key: Date.now() });

  const doStartOver = async () => {
    setStartOver(false);
    try {
      await store.startOver();
      setAsScript(false);
      setDirty(false);
      toast(t`Your rules start empty now. The previous script was kept.`);
    } catch (error) {
      toast(error instanceof SaveError ? saveFailureText(i18n, error.failure, locale, limits.maxSizeScript) : t`Your rules could not be saved. Try again.`);
    }
  };

  const activateRules = async () => {
    try {
      await store.useRules();
      say(t`Your rules are running again.`);
    } catch (error) {
      toast(error instanceof SaveError ? saveFailureText(i18n, error.failure, locale, limits.maxSizeScript) : t`Your rules could not be saved. Try again.`);
    }
  };

  if (status === "idle" || (status === "loading" && scripts.length === 0 && !loadFailed)) {
    return <CircularProgress size={24} aria-label={t`Loading`} />;
  }
  if (status === "error" || loadFailed) {
    return (
      <Alert severity="error" action={<Button color="inherit" size="small" onClick={load}>{t`Try again`}</Button>}>
        {t`Your rules could not be loaded.`}
      </Alert>
    );
  }

  const raw = asScript || view.kind === "raw";
  const rawScript = view.kind === "raw" ? view.script : active ?? scripts.find((script) => script.name === "rustpost-rules") ?? null;
  const errorScript = active && (active.errorCount ?? 0) > 0 ? active : null;
  const errorCount = errorScript ? formatNumber(errorScript.errorCount ?? 0, locale) : "";
  const errorDate = errorScript?.lastErrorAt ? dateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(errorScript.lastErrorAt)) : "";

  return (
    <Box sx={{ position: "relative" }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 2, flexWrap: "wrap" }}>
        <Typography color="text.secondary" sx={{ flex: 1, minWidth: 200, flexBasis: { xs: "100%", md: 0 } }}>
          {t`Rules run on the server when mail arrives, also when the webmail is closed.`}
        </Typography>
        {!raw && (
          <Button variant="contained" startIcon={<AddIcon />} onClick={newRule} disabled={readOnly || rules.length >= MAX_RULES}>
            {t`New rule`}
          </Button>
        )}
        <IconButton aria-label={t`More rule options`} aria-haspopup="menu" onClick={(event) => setMenuAnchor(event.currentTarget)}>
          <MoreVertIcon />
        </IconButton>
        <Menu open={menuAnchor !== null} anchorEl={menuAnchor} onClose={() => setMenuAnchor(null)}>
          {!raw ? (
            <MenuItem
              onClick={() => {
                setMenuAnchor(null);
                setAsScript(true);
              }}
            >
              <ListItemIcon>
                <CodeIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>{t`Edit as script`}</ListItemText>
            </MenuItem>
          ) : (
            view.kind === "rules" && (
              <MenuItem
                onClick={() => {
                  setMenuAnchor(null);
                  setAsScript(false);
                }}
              >
                <ListItemIcon>
                  <RuleOutlinedIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText>{t`Back to rules`}</ListItemText>
              </MenuItem>
            )
          )}
          <MenuItem
            onClick={() => {
              setMenuAnchor(null);
              setScriptsOpen(true);
            }}
          >
            <ListItemIcon>
              <DescriptionOutlinedIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t`Scripts`}</ListItemText>
          </MenuItem>
        </Menu>
      </Box>

      {limits.suspended && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          {limits.suspendReason
            ? t`An administrator paused your filters and automatic replies: ${limits.suspendReason}`
            : t`An administrator paused your filters and automatic replies.`}
        </Alert>
      )}
      {errorScript && (
        <Alert
          severity="error"
          sx={{ mb: 2 }}
          action={
            <Button color="inherit" size="small" onClick={() => setShowDetails((value) => !value)} aria-expanded={showDetails}>
              {showDetails ? t`Hide details` : t`Show details`}
            </Button>
          }
        >
          {t`Your rules failed on ${errorCount} messages, last on ${errorDate}. Those messages were kept in the Inbox.`}
          {showDetails && errorScript.lastError && (
            <Box component="code" dir="ltr" sx={{ display: "block", mt: 1, whiteSpace: "pre-wrap", fontSize: 13 }}>
              {errorScript.lastError}
            </Box>
          )}
        </Alert>
      )}
      {!raw && view.kind === "rules" && view.banner && (
        <Alert
          severity="warning"
          sx={{ mb: 2 }}
          action={
            !readOnly && (
              <Button color="inherit" size="small" onClick={() => void activateRules()} sx={{ whiteSpace: "nowrap" }}>
                {t`Use my rules`}
              </Button>
            )
          }
        >
          {view.banner === "otherActive" ? t`Rules are not running because another script is active.` : t`Rules are not running because no script is active.`}
        </Alert>
      )}

      {raw ? (
        <ScriptEditor
          key={rawScript?.id ?? "new"}
          store={store}
          script={rawScript}
          reason={view.kind === "raw" ? view.reason : "chosen"}
          readOnly={readOnly}
          maxSize={limits.maxSizeScript}
          onStartOver={() => setStartOver(true)}
          onBackToRules={view.kind === "rules" ? () => setAsScript(false) : undefined}
          setDirty={setDirty}
        />
      ) : rules.length === 0 ? (
        <EmptyState
          icon={<RuleOutlinedIcon />}
          title={t`No rules yet`}
          description={t`Rules sort, flag or forward mail as it arrives.`}
          action={
            <Button variant="contained" startIcon={<AddIcon />} onClick={newRule} disabled={readOnly}>
              {t`New rule`}
            </Button>
          }
        />
      ) : (
        <RuleList
          rules={rules}
          summary={summary}
          saving={saving}
          readOnly={readOnly}
          narrow={narrow}
          onToggle={toggle}
          onEdit={(rule) => setEditor({ draft: ruleDraft(rule), isNew: false, key: Date.now() })}
          onDuplicate={duplicate}
          onRun={setRunning}
          onMove={move}
          onDelete={setDeleting}
        />
      )}

      <Box role="status" aria-live="polite" sx={HIDDEN}>
        {announcement}
      </Box>

      {editor && (
        <RuleEditor
          key={editor.key}
          open
          initial={editor.draft}
          isNew={editor.isNew}
          mailboxes={mailboxes}
          ownAddresses={[...ownAddresses, me.username]}
          redirect={limits.redirect}
          onSave={(rule) => saveEdited(rule, editor.isNew)}
          onClose={() => setEditor(null)}
        />
      )}
      {running && <RunDialog store={store} rule={running} mailboxes={mailboxes} onClose={() => setRunning(null)} />}
      {scriptsOpen && <ScriptsDialog store={store} readOnly={readOnly} onClose={() => setScriptsOpen(false)} />}
      <ConfirmDialog
        open={deleting !== null}
        title={deleting ? t`Delete the rule “${deleting.name}”?` : ""}
        confirmLabel={t`Delete`}
        danger
        onConfirm={() => {
          const rule = deleting;
          setDeleting(null);
          if (rule) remove(rule);
        }}
        onClose={() => setDeleting(null)}
      />
      <ConfirmDialog open={startOver} title={t`Start over with rules?`} confirmLabel={t`Start over`} onConfirm={() => void doStartOver()} onClose={() => setStartOver(false)}>
        {t`Your rules start empty and become active. The current script stays on the server as a backup, so you can go back to it under Scripts.`}
      </ConfirmDialog>
    </Box>
  );
}
