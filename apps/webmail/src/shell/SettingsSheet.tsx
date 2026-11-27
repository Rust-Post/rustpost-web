import { Trans, useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import DarkModeOutlinedIcon from "@mui/icons-material/DarkModeOutlined";
import LightModeOutlinedIcon from "@mui/icons-material/LightModeOutlined";
import SettingsBrightnessOutlinedIcon from "@mui/icons-material/SettingsBrightnessOutlined";
import Box from "@mui/material/Box";
import Drawer from "@mui/material/Drawer";
import FormControl from "@mui/material/FormControl";
import IconButton from "@mui/material/IconButton";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import Typography from "@mui/material/Typography";
import { useId, type ReactNode } from "react";
import { AVAILABLE_LOCALES, PSEUDO_LOCALE, useLocale } from "../i18n/i18n.tsx";
import { updateSettings, useSettings, type Density, type ReadingPane, type ThemeMode } from "../settings.ts";
import { useLanguageName } from "./LanguageMenu.tsx";

function Section({ title, id, children }: { title: ReactNode; id: string; children: ReactNode }) {
  return (
    <Box component="section" aria-labelledby={id} sx={{ mb: 3.5 }}>
      <Typography id={id} variant="subtitle2" component="h3" sx={{ mb: 1.25, color: "text.secondary" }}>
        {title}
      </Typography>
      {children}
    </Box>
  );
}

export function SettingsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const settings = useSettings();
  const { locale, setLocale } = useLocale();
  const languageName = useLanguageName();
  const ids = { title: useId(), theme: useId(), density: useId(), pane: useId(), language: useId() };

  return (
    <Drawer anchor="right" open={open} onClose={onClose} slotProps={{ paper: { sx: { width: { xs: "100%", sm: 380 }, p: 3 } } }}>
      <Box role="region" aria-labelledby={ids.title}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 3 }}>
          <Typography id={ids.title} variant="h2" component="h2" sx={{ fontSize: 22 }}>
            <Trans>Settings</Trans>
          </Typography>
          <IconButton onClick={onClose} aria-label={t`Close settings`} edge="end">
            <CloseIcon />
          </IconButton>
        </Box>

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

        <Section title={t`Language`} id={ids.language}>
          <FormControl fullWidth>
            <Select
              value={locale}
              onChange={(event) => void setLocale(event.target.value)}
              inputProps={{ "aria-labelledby": ids.language }}
            >
              {AVAILABLE_LOCALES.map((candidate) => (
                <MenuItem key={candidate} value={candidate} lang={candidate === PSEUDO_LOCALE ? undefined : candidate}>
                  {languageName(candidate)}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        </Section>
      </Box>
    </Drawer>
  );
}
