import { useLingui } from "@lingui/react/macro";
import DarkModeOutlinedIcon from "@mui/icons-material/DarkModeOutlined";
import LightModeOutlinedIcon from "@mui/icons-material/LightModeOutlined";
import SettingsBrightnessOutlinedIcon from "@mui/icons-material/SettingsBrightnessOutlined";
import FormControl from "@mui/material/FormControl";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import { useId } from "react";
import { AVAILABLE_LOCALES, PSEUDO_LOCALE, useLocale } from "../../i18n/i18n.tsx";
import { useLanguageName } from "../../shell/LanguageMenu.tsx";
import { Section } from "../Section.tsx";
import { updateSettings, useSettings, type Density, type ThemeMode } from "../store.ts";

export default function GeneralPage() {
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
