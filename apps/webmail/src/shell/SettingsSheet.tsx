import { Trans, useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import CalendarMonthOutlinedIcon from "@mui/icons-material/CalendarMonthOutlined";
import DarkModeOutlinedIcon from "@mui/icons-material/DarkModeOutlined";
import DrawOutlinedIcon from "@mui/icons-material/DrawOutlined";
import LightModeOutlinedIcon from "@mui/icons-material/LightModeOutlined";
import MailOutlineIcon from "@mui/icons-material/MailOutlined";
import PaletteOutlinedIcon from "@mui/icons-material/PaletteOutlined";
import PeopleOutlineIcon from "@mui/icons-material/PeopleOutlined";
import SettingsBrightnessOutlinedIcon from "@mui/icons-material/SettingsBrightnessOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import MenuItem from "@mui/material/MenuItem";
import Paper from "@mui/material/Paper";
import Select from "@mui/material/Select";
import Switch from "@mui/material/Switch";
import Tab from "@mui/material/Tab";
import Tabs from "@mui/material/Tabs";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { Identity } from "@rustpost/jmap-client";
import type { Editor } from "@tiptap/core";
import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";
import { jmap } from "../api.ts";
import { useSession } from "../auth/session.tsx";
import { CalendarSettingsPage } from "../calendar/CalendarSettings.tsx";
import { PeopleSettingsPage } from "../people/PeopleSettings.tsx";
import { RichEditor } from "../compose/Editor.tsx";
import { htmlToText, isBlankHtml } from "../compose/html.ts";
import { signatureHtml } from "../compose/signature.ts";
import { AVAILABLE_LOCALES, PSEUDO_LOCALE, useLocale } from "../i18n/i18n.tsx";
import { updateSettings, useSettings, type Density, type ReadingPane, type ThemeMode } from "../settings.ts";
import { announceIdentity } from "./identityEvents.ts";
import { useLanguageName } from "./LanguageMenu.tsx";

function Section({ title, id, children, description }: { title: ReactNode; id: string; children: ReactNode; description?: ReactNode }) {
  return (
    <Box component="section" aria-labelledby={id} sx={{ mb: 3.5 }}>
      <Typography id={id} variant="subtitle2" component="h3" sx={{ mb: description ? 0.5 : 1.25, color: "text.secondary" }}>
        {title}
      </Typography>
      {description && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.25 }}>
          {description}
        </Typography>
      )}
      {children}
    </Box>
  );
}

type Page = "general" | "mail" | "signatures" | "calendar" | "people";

function GeneralPage() {
  const { t } = useLingui();
  const settings = useSettings();
  const { locale, setLocale } = useLocale();
  const languageName = useLanguageName();
  const ids = { theme: useId(), density: useId(), language: useId() };
  return (
    <>
      <Section title={t`Theme`} id={ids.theme}>
        <ToggleButtonGroup
          exclusive
          fullWidth
          value={settings.theme}
          onChange={(_event, value: ThemeMode | null) => value && updateSettings({ theme: value })}
          aria-labelledby={ids.theme}
        >
          <ToggleButton value="light" sx={{ gap: 1 }}>
            <LightModeOutlinedIcon fontSize="small" />
            {t`Light`}
          </ToggleButton>
          <ToggleButton value="dark" sx={{ gap: 1 }}>
            <DarkModeOutlinedIcon fontSize="small" />
            {t`Dark`}
          </ToggleButton>
          <ToggleButton value="system" sx={{ gap: 1 }}>
            <SettingsBrightnessOutlinedIcon fontSize="small" />
            {t`System`}
          </ToggleButton>
        </ToggleButtonGroup>
      </Section>

      <Section title={t`Density`} id={ids.density}>
        <ToggleButtonGroup
          exclusive
          fullWidth
          value={settings.density}
          onChange={(_event, value: Density | null) => value && updateSettings({ density: value })}
          aria-labelledby={ids.density}
        >
          <ToggleButton value="comfortable">{t`Comfortable`}</ToggleButton>
          <ToggleButton value="compact">{t`Compact`}</ToggleButton>
        </ToggleButtonGroup>
      </Section>

      <Section title={t`Language`} id={ids.language}>
        <FormControl fullWidth>
          <Select value={locale} onChange={(event) => void setLocale(event.target.value)} inputProps={{ "aria-labelledby": ids.language }}>
            {AVAILABLE_LOCALES.map((candidate) => (
              <MenuItem key={candidate} value={candidate} lang={candidate === PSEUDO_LOCALE ? undefined : candidate}>
                {languageName(candidate)}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
      </Section>
    </>
  );
}

function MailPage() {
  const { t } = useLingui();
  const settings = useSettings();
  const ids = { pane: useId(), conversation: useId() };
  return (
    <>
      <Section title={t`Reading pane`} id={ids.pane}>
        <ToggleButtonGroup
          exclusive
          fullWidth
          value={settings.readingPane}
          onChange={(_event, value: ReadingPane | null) => value && updateSettings({ readingPane: value })}
          aria-labelledby={ids.pane}
        >
          <ToggleButton value="right">{t`Right`}</ToggleButton>
          <ToggleButton value="bottom">{t`Bottom`}</ToggleButton>
          <ToggleButton value="off">{t`Off`}</ToggleButton>
        </ToggleButtonGroup>
      </Section>
      <Section
        title={t`Conversations`}
        id={ids.conversation}
        description={t`Group messages that belong to the same conversation into one row, and show them together when you open it.`}
      >
        <FormControlLabel
          control={<Switch checked={settings.conversationView} onChange={(event) => updateSettings({ conversationView: event.target.checked })} />}
          label={t`Conversation view`}
        />
      </Section>
    </>
  );
}

/** One signature per sending address, saved on the server (`Identity/set`). */
function SignaturesPage() {
  const { t } = useLingui();
  const { me } = useSession();
  const [identities, setIdentities] = useState<Identity[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [identityId, setIdentityId] = useState<string | null>(null);
  const [html, setHtml] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const editorRef = useRef<Editor | null>(null);
  const labelId = useId();
  const signatureId = useId();

  useEffect(() => {
    let cancelled = false;
    jmap
      .call("Identity/get", { accountId: me.accountId, ids: null })
      .then((response) => {
        if (cancelled) return;
        setIdentities(response.list);
        const first = response.list[0];
        if (first) {
          setIdentityId(first.id);
          setHtml(signatureHtml(first));
        }
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [me.accountId]);

  if (failed) return <Alert severity="error">{t`Your addresses could not be loaded. Try again later.`}</Alert>;
  if (!identities) return <CircularProgress size={24} aria-label={t`Loading`} />;
  if (identities.length === 0) return <Typography color="text.secondary">{t`Your account has no sending addresses.`}</Typography>;
  const identity = identities.find((candidate) => candidate.id === identityId) ?? identities[0]!;

  const pick = (id: string) => {
    const next = identities.find((candidate) => candidate.id === id);
    if (!next) return;
    setIdentityId(id);
    setHtml(signatureHtml(next));
    setStatus("idle");
  };

  const save = async () => {
    const value = editorRef.current?.getHTML() ?? html;
    const blank = isBlankHtml(value);
    const patch = { htmlSignature: blank ? "" : value, textSignature: blank ? "" : htmlToText(value) };
    setStatus("saving");
    try {
      const response = await jmap.call("Identity/set", { accountId: me.accountId, update: { [identity.id]: patch } });
      if (response.notUpdated?.[identity.id]) {
        setStatus("error");
        return;
      }
      const updated = { ...identity, ...patch };
      setIdentities(identities.map((candidate) => (candidate.id === identity.id ? updated : candidate)));
      announceIdentity(updated);
      setStatus("saved");
    } catch {
      setStatus("error");
    }
  };

  return (
    <>
      {identities.length > 1 && (
        <Section title={t`Address`} id={labelId}>
          <FormControl fullWidth>
            <Select value={identity.id} onChange={(event) => pick(event.target.value)} inputProps={{ "aria-labelledby": labelId }}>
              {identities.map((candidate) => (
                <MenuItem key={candidate.id} value={candidate.id}>
                  {candidate.name ? `${candidate.name} <${candidate.email}>` : candidate.email}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        </Section>
      )}
      <Section
        title={t`Signature`}
        id={signatureId}
        description={t`Added to new messages, replies and forwards sent from ${identity.email}.`}
      >
        <Paper variant="outlined" sx={{ borderRadius: 2, overflow: "hidden", display: "flex", flexDirection: "column", height: 260 }}>
          <RichEditor
            key={identity.id}
            initialHtml={html}
            label={t`Signature for ${identity.email}`}
            placeholder={t`Write a signature`}
            editorRef={editorRef}
            minHeight={120}
            onChange={(value) => {
              setHtml(value);
              setStatus("idle");
            }}
          />
        </Paper>
        <Box sx={{ display: "flex", alignItems: "center", gap: 2, mt: 2 }}>
          <Button variant="contained" onClick={() => void save()} disabled={status === "saving"}>
            {t`Save signature`}
          </Button>
          <Typography role="status" variant="body2" color={status === "error" ? "error" : "text.secondary"}>
            {status === "saved" ? t`Signature saved` : status === "error" ? t`The signature could not be saved.` : status === "saving" ? t`Saving…` : ""}
          </Typography>
        </Box>
      </Section>
    </>
  );
}

export function SettingsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("sm"));
  const [page, setPage] = useState<Page>("general");
  const titleId = useId();
  const pages: [Page, string, ReactElement][] = [
    ["general", t`General`, <PaletteOutlinedIcon key="general" fontSize="small" />],
    ["mail", t`Mail`, <MailOutlineIcon key="mail" fontSize="small" />],
    ["signatures", t`Signatures`, <DrawOutlinedIcon key="signatures" fontSize="small" />],
    ["calendar", t`Calendar`, <CalendarMonthOutlinedIcon key="calendar" fontSize="small" />],
    ["people", t`People`, <PeopleOutlineIcon key="people" fontSize="small" />],
  ];

  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId} fullScreen={narrow} fullWidth maxWidth="md" slotProps={{ paper: { sx: { height: narrow ? undefined : "min(640px, 90dvh)" } } }}>
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", px: 3, pt: 2.5, pb: 1 }}>
        <Typography id={titleId} variant="h2" component="h2" sx={{ fontSize: 22 }}>
          <Trans>Settings</Trans>
        </Typography>
        <IconButton onClick={onClose} aria-label={t`Close settings`} edge="end">
          <CloseIcon />
        </IconButton>
      </Box>
      <Box sx={{ display: "flex", flexDirection: narrow ? "column" : "row", flex: 1, minHeight: 0 }}>
        <Tabs
          orientation={narrow ? "horizontal" : "vertical"}
          variant={narrow ? "fullWidth" : "standard"}
          value={page}
          onChange={(_event, value: Page) => setPage(value)}
          aria-label={t`Settings sections`}
          sx={{ flexShrink: 0, width: narrow ? "auto" : 200, px: narrow ? 0 : 1.5, "& .MuiTab-root": { justifyContent: "flex-start", minHeight: 44, borderRadius: 999, textTransform: "none" } }}
        >
          {pages.map(([value, label, icon]) => (
            <Tab key={value} value={value} label={label} icon={icon} iconPosition="start" id={`settings-tab-${value}`} aria-controls={`settings-panel-${value}`} />
          ))}
        </Tabs>
        <Box role="tabpanel" id={`settings-panel-${page}`} aria-labelledby={`settings-tab-${page}`} sx={{ flex: 1, minWidth: 0, overflowY: "auto", px: 3, pt: narrow ? 2 : 1, pb: 3 }}>
          {page === "general" && <GeneralPage />}
          {page === "mail" && <MailPage />}
          {page === "signatures" && <SignaturesPage />}
          {page === "calendar" && <CalendarSettingsPage />}
          {page === "people" && <PeopleSettingsPage />}
        </Box>
      </Box>
    </Dialog>
  );
}
