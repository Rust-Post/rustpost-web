import { useLingui } from "@lingui/react/macro";
import CheckIcon from "@mui/icons-material/Check";
import TranslateIcon from "@mui/icons-material/Translate";
import Button from "@mui/material/Button";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import { useId, useState } from "react";
import { AVAILABLE_LOCALES, PSEUDO_LOCALE, nativeLanguageName, useLocale } from "../i18n/i18n.tsx";

export function useLanguageName(): (locale: string) => string {
  const { t } = useLingui();
  return (locale) => (locale === PSEUDO_LOCALE ? t`Pseudo-locale (testing)` : nativeLanguageName(locale));
}

/** A button that shows the current language and opens the list of languages. */
export function LanguageMenu() {
  const { t } = useLingui();
  const { locale, setLocale } = useLocale();
  const languageName = useLanguageName();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();

  return (
    <>
      <Button
        color="inherit"
        startIcon={<TranslateIcon />}
        onClick={(event) => setAnchor(event.currentTarget)}
        aria-label={t`Language: ${languageName(locale)}`}
        aria-haspopup="menu"
        aria-controls={anchor ? menuId : undefined}
        sx={{ color: "text.secondary" }}
      >
        {languageName(locale)}
      </Button>
      <Menu id={menuId} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {AVAILABLE_LOCALES.map((candidate) => (
          <MenuItem
            key={candidate}
            selected={candidate === locale}
            lang={candidate === PSEUDO_LOCALE ? undefined : candidate}
            onClick={() => {
              setAnchor(null);
              void setLocale(candidate);
            }}
          >
            <ListItemIcon>{candidate === locale ? <CheckIcon fontSize="small" /> : null}</ListItemIcon>
            <ListItemText>{languageName(candidate)}</ListItemText>
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
