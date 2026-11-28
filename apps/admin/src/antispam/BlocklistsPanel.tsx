import { Trans, useLingui } from "@lingui/react/macro";
import AddIcon from "@mui/icons-material/Add";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import NetworkCheckIcon from "@mui/icons-material/NetworkCheck";
import PauseCircleOutlineIcon from "@mui/icons-material/PauseCircleOutlined";
import ShieldOutlinedIcon from "@mui/icons-material/ShieldOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Divider from "@mui/material/Divider";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Skeleton from "@mui/material/Skeleton";
import Switch from "@mui/material/Switch";
import Typography from "@mui/material/Typography";
import { ConfirmDialog, EmptyState, MONO_STACK } from "@rustpost/ui";
import { useState } from "react";
import { antispamApi, type Blocklist, type BlocklistPreset, type BlocklistTest } from "../api/antispam.ts";
import { problemMessage } from "../api/problems.ts";
import { useAuthLost } from "../auth/session.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { Surface } from "../components/Surface.tsx";
import { useLoad } from "../components/useLoad.ts";
import { Badge, useToneColor } from "../domains/dnsStatus.tsx";
import { formatRelative } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { useToast } from "../shell/toasts.tsx";
import { BlocklistDialog } from "./BlocklistDialog.tsx";
import { LookupTool } from "./LookupTool.tsx";
import { healthExplanation, healthInfo, numberText, outcomeInfo } from "./text.tsx";

/** Marks the dialog as adding a blocklist by hand. */
const NEW = "new" as const;

function Effect({ list }: { list: Blocklist }) {
  const weight = numberText(list.weight);
  if (list.kind === "domain") {
    if (list.action === "reject") return <Trans>Refuses mail whose sender domain or server name is listed.</Trans>;
    if (list.action === "junk") return <Trans>Delivers mail whose sender domain or server name is listed to Junk.</Trans>;
    return <Trans>Adds {weight} to the score of mail whose sender domain or server name is listed.</Trans>;
  }
  if (list.action === "reject") return <Trans>Refuses mail from listed servers.</Trans>;
  if (list.action === "junk") return <Trans>Delivers mail from listed servers to Junk.</Trans>;
  return <Trans>Adds {weight} to the score of mail from listed servers.</Trans>;
}

function TestResult({ test, name }: { test: BlocklistTest; name: string }) {
  const { t, i18n } = useLingui();
  const color = useToneColor();
  const info = healthInfo(test.status);
  const label = i18n._(info.label);
  return (
    <Box role="status" aria-label={t`Test result of ${name}`} sx={{ mt: 1.5, p: 2, border: 1, borderColor: "divider", borderRadius: "12px" }}>
      <Typography sx={{ fontWeight: 700 }}>
        <Trans>Test result: {label}</Trans>
      </Typography>
      <Typography variant="body2" sx={{ mt: 0.5 }}>
        {i18n._(healthExplanation(test))}
      </Typography>
      <Box component="ul" aria-label={t`What the test asked`} sx={{ listStyle: "none", m: 0, mt: 1.5, p: 0 }}>
        {test.probes.map((probe) => {
          const outcome = outcomeInfo(probe.outcome);
          const Icon = outcome.icon;
          const expected = probe.expect === probe.outcome;
          const answers = probe.answers.join(", ");
          return (
            <Box component="li" key={probe.query} sx={{ py: 0.75, display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" }}>
              <Typography component="span" dir="ltr" sx={{ fontFamily: MONO_STACK, fontSize: 13, overflowWrap: "anywhere" }}>
                {probe.subject}
              </Typography>
              <Badge icon={<Icon aria-hidden sx={{ fontSize: 16, color: color(expected ? "success" : outcome.tone === "success" ? "error" : outcome.tone) }} />}>
                {i18n._(outcome.label)}
              </Badge>
              <Typography component="span" variant="body2" color="text.secondary">
                {probe.expect === "listed" ? <Trans>A working blocklist lists this entry.</Trans> : <Trans>No blocklist may list this entry.</Trans>}
                {answers ? (
                  <>
                    {" "}
                    <Trans>Answer: {answers}</Trans>
                  </>
                ) : null}
              </Typography>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}

/** The blocklists with their state, the test, and the lookup tool. */
export function BlocklistsPanel() {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const color = useToneColor();
  const toast = useToast();
  const authLost = useAuthLost();
  const loaded = useLoad(
    async (signal) => {
      const [lists, presets] = await Promise.all([antispamApi.blocklists(signal), antispamApi.presets(signal)]);
      return { lists, presets };
    },
    "antispam-blocklists",
  );
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [editing, setEditing] = useState<Blocklist | typeof NEW | null>(null);
  const [deleting, setDeleting] = useState<Blocklist | null>(null);
  const [risky, setRisky] = useState<Blocklist | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, BlocklistTest>>({});
  const [error, setError] = useState<unknown>(null);
  const [dialogError, setDialogError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const lists = loaded.data?.lists ?? [];
  const presets = loaded.data?.presets ?? [];
  const presetOf = (list: Blocklist): BlocklistPreset | null => presets.find((preset) => preset.id === list.preset) ?? null;
  const unused = presets.filter((preset) => !lists.some((list) => list.preset === preset.id || list.zone === preset.zone));
  const replace = (list: Blocklist) => {
    if (loaded.data) loaded.setData({ ...loaded.data, lists: lists.map((candidate) => (candidate.id === list.id ? list : candidate)) });
  };

  /** Runs one request for a blocklist, showing failures above the list. */
  const run = async (key: string, action: () => Promise<void>) => {
    setError(null);
    setWorking(key);
    try {
      await action();
    } catch (failure) {
      if (!authLost(failure)) setError(failure);
    } finally {
      setWorking(null);
    }
  };

  const addPreset = (preset: BlocklistPreset) => {
    const workKey = `add:${preset.id}`;
    return run(workKey, async () => {
      const list = await antispamApi.createBlocklist({ preset: preset.id });
      if (loaded.data) loaded.setData({ ...loaded.data, lists: [...lists, list] });
      toast(t`${preset.name} added. It is off: test it, then enable it.`);
    });
  };

  const setEnabled = (list: Blocklist, enabled: boolean) => {
    const workKey = `toggle:${list.id}`;
    return run(workKey, async () => {
      replace(await antispamApi.updateBlocklist(list.id, { enabled }));
      toast(enabled ? t`${list.name} is on. It is used from now on.` : t`${list.name} is off.`);
    });
  };

  const test = (list: Blocklist) => {
    const workKey = `test:${list.id}`;
    return run(workKey, async () => {
      const result = await antispamApi.testBlocklist(list.id);
      setTests((previous) => ({ ...previous, [list.id]: result }));
      replace(result.blocklist);
    });
  };

  const remove = async (list: Blocklist) => {
    setBusy(true);
    setDialogError(null);
    try {
      await antispamApi.deleteBlocklist(list.id);
      setDeleting(null);
      if (loaded.data) loaded.setData({ ...loaded.data, lists: lists.filter((candidate) => candidate.id !== list.id) });
      toast(t`${list.name} removed.`);
    } catch (failure) {
      if (!authLost(failure)) setDialogError(failure);
    } finally {
      setBusy(false);
    }
  };

  const deletingName = deleting?.name ?? "";
  const riskyName = risky?.name ?? "";
  return (
    <>
      <Surface
        title={t`Blocklists`}
        description={
          <Trans>
            A DNS blocklist (RBL or DNSBL) is a list of servers or domains known for sending spam, kept by a third
            party. When another server delivers mail, this server asks each enabled blocklist about it. A blocklist
            that doesn't answer, or refuses the question, never blocks mail. Read a blocklist's terms of use before you
            enable it: most are free only for small volumes.
          </Trans>
        }
        actions={
          <>
            <Button
              variant="contained"
              startIcon={working?.startsWith("add:") ? <CircularProgress size={16} color="inherit" /> : <AddIcon />}
              aria-haspopup="menu"
              aria-expanded={menu ? "true" : undefined}
              disabled={!loaded.data || working !== null}
              onClick={(event) => setMenu(event.currentTarget)}
            >
              <Trans>Add blocklist</Trans>
            </Button>
            <Menu anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}>
              {unused.map((preset) => (
                <MenuItem
                  key={preset.id}
                  onClick={() => {
                    setMenu(null);
                    void addPreset(preset);
                  }}
                >
                  {preset.name}
                </MenuItem>
              ))}
              {unused.length > 0 && <Divider />}
              <MenuItem
                onClick={() => {
                  setMenu(null);
                  setEditing(NEW);
                }}
              >
                <Trans>Custom blocklist…</Trans>
              </MenuItem>
            </Menu>
          </>
        }
      >
        {loaded.error ? (
          <Box sx={{ px: { xs: 2, sm: 3 } }}>
            <LoadError error={loaded.error} onRetry={loaded.reload} />
          </Box>
        ) : null}
        {error ? (
          <Box sx={{ px: { xs: 2, sm: 3 }, pb: 2 }}>
            <Alert severity="error" role="alert" onClose={() => setError(null)} slotProps={{ closeButton: { "aria-label": t`Dismiss` } }}>
              {i18n._(problemMessage(error))}
            </Alert>
          </Box>
        ) : null}
        {loaded.loading && !loaded.data ? (
          <Box sx={{ px: 3, pb: 2 }}>
            <Skeleton height={44} />
            <Skeleton height={44} />
          </Box>
        ) : lists.length === 0 && !loaded.error ? (
          <EmptyState
            icon={<ShieldOutlinedIcon />}
            title={<Trans>No blocklists yet</Trans>}
            description={<Trans>Add one from the list of well-known blocklists, or enter the zone of another one. A new blocklist is off until you enable it.</Trans>}
          />
        ) : (
          <Box component="ul" aria-label={t`Blocklists`} sx={{ listStyle: "none", m: 0, p: 0 }}>
            {lists.map((list) => {
              const health = healthInfo(list.health.status);
              const HealthIcon = health.icon;
              const StateIcon = list.enabled ? CheckCircleOutlineIcon : PauseCircleOutlineIcon;
              const checked = list.health.checkedAt ? formatRelative(list.health.checkedAt, intl) : "";
              const result = tests[list.id];
              const showNote = !result && list.health.status !== "ok";
              return (
                <Box component="li" key={list.id} sx={{ px: { xs: 2, sm: 3 }, py: 2, borderTop: 1, borderColor: "divider" }}>
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                    <Typography component="h3" sx={{ fontWeight: 700, fontSize: 16 }}>
                      {list.name}
                    </Typography>
                    <Badge icon={<StateIcon aria-hidden sx={{ fontSize: 16, color: color(list.enabled ? "success" : "neutral") }} />}>
                      {list.enabled ? <Trans>Enabled</Trans> : <Trans>Disabled</Trans>}
                    </Badge>
                    <Badge icon={<HealthIcon aria-hidden sx={{ fontSize: 16, color: color(health.tone) }} />}>{i18n._(health.label)}</Badge>
                    <Box sx={{ flex: "1 1 auto" }} />
                    <Switch
                      checked={list.enabled}
                      disabled={working !== null}
                      onChange={(_event, enabled) => {
                        if (enabled && list.health.status === "lists_everything") setRisky(list);
                        else void setEnabled(list, enabled);
                      }}
                      slotProps={{ input: { "aria-label": t`Enable ${list.name}` } }}
                    />
                  </Box>
                  <Typography dir="ltr" sx={{ fontFamily: MONO_STACK, fontSize: 13, overflowWrap: "anywhere", textAlign: "start", mt: 0.5 }}>
                    {list.zone}
                  </Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                    <Effect list={list} /> {list.dqsKey ? <Trans>Uses a Data Query Service key.</Trans> : null}{" "}
                    {checked && list.health.source === "traffic" ? <Trans>Last seen {checked}, while filtering mail.</Trans> : null}
                    {checked && list.health.source !== "traffic" ? <Trans>Last tested {checked}.</Trans> : null}
                  </Typography>
                  {showNote && (
                    <Alert role="note" severity={health.tone === "neutral" ? "info" : health.tone} variant="outlined" sx={{ mt: 1.5 }}>
                      {i18n._(healthExplanation(list.health))}
                    </Alert>
                  )}
                  {result && <TestResult test={result} name={list.name} />}
                  <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", mt: 1.5 }}>
                    <Button
                      size="small"
                      variant="outlined"
                      disabled={working !== null}
                      startIcon={working === `test:${list.id}` ? <CircularProgress size={14} color="inherit" /> : <NetworkCheckIcon />}
                      aria-label={t`Test ${list.name}`}
                      onClick={() => void test(list)}
                    >
                      <Trans>Test</Trans>
                    </Button>
                    <Button size="small" startIcon={<EditOutlinedIcon />} disabled={working !== null} aria-label={t`Edit ${list.name}`} onClick={() => setEditing(list)}>
                      <Trans>Edit</Trans>
                    </Button>
                    <Button
                      size="small"
                      color="error"
                      startIcon={<DeleteOutlineIcon />}
                      disabled={working !== null}
                      aria-label={t`Remove ${list.name}`}
                      onClick={() => {
                        setDialogError(null);
                        setDeleting(list);
                      }}
                    >
                      <Trans>Remove</Trans>
                    </Button>
                  </Box>
                </Box>
              );
            })}
          </Box>
        )}
      </Surface>
      <LookupTool />
      {editing && (
        <BlocklistDialog
          open
          key={editing === NEW ? NEW : editing.id}
          blocklist={editing === NEW ? null : editing}
          preset={editing === NEW ? null : presetOf(editing)}
          onClose={() => setEditing(null)}
          onSaved={(saved, created) => {
            setEditing(null);
            if (loaded.data) {
              loaded.setData({ ...loaded.data, lists: created ? [...lists, saved] : lists.map((candidate) => (candidate.id === saved.id ? saved : candidate)) });
            }
            // A result for the zone as it was says nothing about the new one.
            setTests((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== saved.id)));
            toast(created ? t`${saved.name} added. It is off: test it, then enable it.` : t`${saved.name} saved.`);
          }}
        />
      )}
      <ConfirmDialog
        open={Boolean(deleting)}
        title={t`Remove ${deletingName}?`}
        confirmLabel={t`Remove blocklist`}
        destructive
        busy={busy}
        error={
          dialogError ? (
            <Alert severity="error" role="alert">
              {i18n._(problemMessage(dialogError))}
            </Alert>
          ) : null
        }
        onConfirm={() => deleting && void remove(deleting)}
        onClose={() => setDeleting(null)}
      >
        <Trans>The server stops asking this blocklist at once. You can add it again later.</Trans>
      </ConfirmDialog>
      <ConfirmDialog
        open={Boolean(risky)}
        title={t`Enable ${riskyName} anyway?`}
        confirmLabel={t`Enable anyway`}
        destructive
        onConfirm={() => {
          if (risky) void setEnabled(risky, true);
          setRisky(null);
        }}
        onClose={() => setRisky(null)}
      >
        <Trans>
          Its last test found that this zone lists every address, which a real blocklist never does. Enabled, it would
          treat all mail as coming from a listed server.
        </Trans>
      </ConfirmDialog>
    </>
  );
}
