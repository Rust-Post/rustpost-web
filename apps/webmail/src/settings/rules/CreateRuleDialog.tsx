import { useLingui } from "@lingui/react/macro";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import FormControlLabel from "@mui/material/FormControlLabel";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { Email, Id, Mailbox } from "@rustpost/jmap-client";
import { useEffect, useId, useState } from "react";
import { useSession } from "../../auth/session.tsx";
import { MoveDialog } from "../../mail/MoveDialog.tsx";
import { useShell } from "../../shell/ShellContext.tsx";
import { useToast } from "../../shell/toasts.tsx";
import { useFolders, useIntlLocale, useScriptsStore } from "./hooks.ts";
import { defaultRuleName, saveFailureText } from "./labels.ts";
import { newRuleId, type Action, type Condition, type Rule } from "./sieve.ts";
import { SaveError, useScripts } from "./store.ts";

/** The id inside a List-Id field: `Name <id>` gives `id` (RFC 2919). */
export function listIdValue(header: string | null | undefined): string | null {
  if (!header) return null;
  const inner = /<([^>]+)>/.exec(header)?.[1] ?? header;
  return inner.trim() || null;
}

type Message = Pick<Email, "id" | "from" | "to" | "subject"> & { "header:List-Id:asText"?: string | null };

/**
 * "Create rule…" from one message (sieve.md 7.4): conditions prefilled from
 * it, a folder and "Mark as read"; More options opens the full editor.
 */
export function CreateRuleDialog({ emailId, mailboxId, onClose }: { emailId: Id; mailboxId: Id | null; onClose: () => void }) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const locale = useIntlLocale();
  const toast = useToast();
  const { me } = useSession();
  const { openSettings } = useShell();
  const store = useScriptsStore();
  const status = useScripts(store, (state) => state.status);
  const mailboxes = useScripts(store, (state) => state.mailboxes);
  const ruleSet = useScripts(store, (state) => state.ruleSet);
  const limits = useScripts(store, (state) => state.limits);
  const folders = useFolders(mailboxes);
  const titleId = useId();
  const [message, setMessage] = useState<Message | null>(null);
  const [failed, setFailed] = useState(false);
  const [useFrom, setUseFrom] = useState(true);
  const [useTo, setUseTo] = useState(false);
  const [useSubject, setUseSubject] = useState(false);
  const [subject, setSubject] = useState("");
  const [useList, setUseList] = useState(false);
  const [move, setMove] = useState(true);
  const [target, setTarget] = useState<{ id: Id; path: string } | null>(null);
  const [markRead, setMarkRead] = useState(false);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void store.load().catch(() => undefined);
    store.client
      .call("Email/get", { accountId: store.accountId, ids: [emailId], properties: ["id", "from", "to", "subject", "header:List-Id:asText"] })
      .then((response) => {
        if (cancelled) return;
        const found = response.list[0] as Message | undefined;
        if (!found) {
          setFailed(true);
          return;
        }
        setMessage(found);
        setSubject(found.subject ?? "");
        const list = listIdValue(found["header:List-Id:asText"]);
        // A mailing list says more than the sender, who often changes.
        setUseList(Boolean(list));
        setUseFrom(!list);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [store, emailId]);

  const sender = message?.from?.[0]?.email ?? "";
  const own = me.username.toLowerCase();
  const firstTo = message?.to?.find((address) => address.email.toLowerCase() !== own)?.email ?? null;
  const list = listIdValue(message?.["header:List-Id:asText"]);

  const build = (): Rule => {
    const conditions: Condition[] = [];
    if (useList && list) conditions.push({ field: "listId", op: "contains", value: list });
    if (useFrom && sender) conditions.push({ field: "from", op: "is", value: sender });
    if (useTo && firstTo) conditions.push({ field: "toCc", op: "contains", value: firstTo });
    if (useSubject && subject.trim()) conditions.push({ field: "subject", op: "contains", value: subject.trim() });
    const actions: Action[] = [];
    if (markRead) actions.push({ type: "markRead" });
    if (move && target) actions.push({ type: "move", mailboxId: target.id, path: target.path });
    return {
      id: newRuleId(ruleSet?.rules.map((rule) => rule.id) ?? []),
      name: defaultRuleName(i18n, conditions[0], locale),
      enabled: true,
      match: "all",
      conditions,
      exceptions: [],
      actions,
      stop: true,
    };
  };

  const save = async () => {
    const rule = build();
    if (rule.conditions.length === 0) return setError(t`Choose at least one condition.`);
    if (rule.actions.length === 0) return setError(move && !target ? t`Choose a folder.` : t`Choose at least one action.`);
    if (!ruleSet) return setError(t`Your rules were changed outside the webmail. Open Settings → Rules to see them.`);
    setSaving(true);
    setError(null);
    try {
      await store.saveRules({ rules: [...ruleSet.rules, rule] }, [rule.id]);
      onClose();
      const name = rule.name;
      toast(t`Rule “${name}” created`, {
        action: mailboxId
          ? {
              label: t`Run on this folder now`,
              onClick: () => {
                store.startRun(rule, mailboxId).then(
                  () => toast(t`Rule “${name}” is running on this folder.`),
                  (failure: unknown) => toast(failure instanceof SaveError ? saveFailureText(i18n, failure.failure, locale, limits.maxSizeScript) : t`The rule could not be started.`),
                );
              },
            }
          : undefined,
      });
    } catch (failure) {
      setError(failure instanceof SaveError ? saveFailureText(i18n, failure.failure, locale, limits.maxSizeScript) : t`Your rules could not be saved. Try again.`);
    } finally {
      setSaving(false);
    }
  };

  const moreOptions = () => {
    const rule = build();
    onClose();
    openSettings("rules", { draft: rule });
  };

  const loading = !message && !failed;

  return (
    <>
      <Dialog open onClose={onClose} aria-labelledby={titleId} fullWidth maxWidth="sm" fullScreen={narrow}>
        <DialogTitle id={titleId}>{t`Create rule`}</DialogTitle>
        <DialogContent>
          {loading && <CircularProgress size={24} aria-label={t`Loading`} />}
          {failed && <Alert severity="error">{t`The message could not be loaded.`}</Alert>}
          {message && (
            <>
              <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                {t`When a message arrives that matches all of these`}
              </Typography>
              <Box sx={{ display: "flex", flexDirection: "column" }}>
                {list && (
                  <FormControlLabel
                    control={<Checkbox checked={useList} onChange={(event) => setUseList(event.target.checked)} />}
                    label={
                      <>
                        {t`Mailing list`} <bdi dir="ltr">{list}</bdi>
                      </>
                    }
                  />
                )}
                {sender && (
                  <FormControlLabel
                    control={<Checkbox checked={useFrom} onChange={(event) => setUseFrom(event.target.checked)} />}
                    label={
                      <>
                        {t({ message: "From", context: "rule condition" })} <bdi dir="ltr">{sender}</bdi>
                      </>
                    }
                  />
                )}
                {firstTo && (
                  <FormControlLabel
                    control={<Checkbox checked={useTo} onChange={(event) => setUseTo(event.target.checked)} />}
                    label={
                      <>
                        {t`Sent to`} <bdi dir="ltr">{firstTo}</bdi>
                      </>
                    }
                  />
                )}
                <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                  <FormControlLabel control={<Checkbox checked={useSubject} onChange={(event) => setUseSubject(event.target.checked)} />} label={t`Subject contains`} sx={{ flexShrink: 0 }} />
                  <TextField
                    size="small"
                    fullWidth
                    value={subject}
                    onChange={(event) => {
                      setSubject(event.target.value);
                      setUseSubject(true);
                    }}
                    slotProps={{ htmlInput: { "aria-label": t`Subject contains`, dir: "auto" } }}
                  />
                </Box>
              </Box>
              <Typography variant="subtitle2" sx={{ mt: 2, mb: 0.5 }}>
                {t`Do the following`}
              </Typography>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                <FormControlLabel control={<Checkbox checked={move} onChange={(event) => setMove(event.target.checked)} />} label={t`Move to folder`} />
                <Button variant="outlined" color="inherit" startIcon={<FolderOutlinedIcon />} onClick={() => setPicking(true)} disabled={!move || status !== "ready"} sx={{ textTransform: "none" }}>
                  {target ? <span dir="auto">{folders.display(target.id, target.path)}</span> : t`Choose a folder…`}
                </Button>
              </Box>
              <FormControlLabel control={<Checkbox checked={markRead} onChange={(event) => setMarkRead(event.target.checked)} />} label={t`Mark as read`} />
              {error && (
                <Alert severity="error" role="alert" sx={{ mt: 1 }}>
                  {error}
                </Alert>
              )}
            </>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2, flexDirection: narrow ? "column-reverse" : "row", gap: 1, "& > :not(style) ~ :not(style)": { marginInlineStart: narrow ? 0 : 1 } }}>
          <Button onClick={moreOptions} disabled={!message} sx={{ marginInlineEnd: narrow ? 0 : "auto" }} fullWidth={narrow}>
            {t`More options`}
          </Button>
          <Button onClick={onClose} fullWidth={narrow}>
            {t`Cancel`}
          </Button>
          <Button variant="contained" onClick={() => void save()} disabled={!message || saving || status !== "ready"} fullWidth={narrow}>
            {t`Save`}
          </Button>
        </DialogActions>
      </Dialog>
      <MoveDialog
        open={picking}
        title={t`Choose a folder`}
        mailboxes={mailboxes as Mailbox[]}
        folderName={folders.name}
        disabledIds={new Set()}
        confirmLabel={t`Choose`}
        onClose={() => setPicking(false)}
        onPick={(id) => {
          if (id) setTarget({ id, path: folders.serverPath(id) });
          setPicking(false);
        }}
      />
    </>
  );
}
