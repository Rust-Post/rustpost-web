import { useLingui } from "@lingui/react/macro";
import CheckIcon from "@mui/icons-material/Check";
import TranslateIcon from "@mui/icons-material/Translate";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import { useId, useState } from "react";
import { AVAILABLE_LOCALES, PSEUDO_LOCALE, nativeLanguageName, useLocale } from "../i18n/i18n.tsx";

export function useLanguageName(): (locale: string) => string {
  const { t } = useLingui();
  return (locale) => (locale === PSEUDO_LOCALE ? t`Pseudo-locale (testing)` : nativeLanguageName(locale));
}

/** Shows the current language and opens the list of languages. */
export function LanguageMenu({ iconOnly = false }: { iconOnly?: boolean }) {
  const { t } = useLingui();
  const { locale, setLocale } = useLocale();
  const languageName = useLanguageName();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  const label = t`Language: ${languageName(locale)}`;
  const common = {
    onClick: (event: { currentTarget: HTMLElement }) => setAnchor(event.currentTarget),
    "aria-label": label,
    "aria-haspopup": "menu" as const,
    "aria-controls": anchor ? menuId : undefined,
  };

  return (
    <>
      {iconOnly ? (
        <Tooltip title={label}>
          <IconButton {...common}>
            <TranslateIcon />
          </IconButton>
        </Tooltip>
      ) : (
        <Button color="inherit" startIcon={<TranslateIcon />} sx={{ color: "text.secondary" }} {...common}>
          {languageName(locale)}
        </Button>
      )}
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
