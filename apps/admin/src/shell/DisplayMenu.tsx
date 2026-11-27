import { useLingui } from "@lingui/react/macro";
import CheckIcon from "@mui/icons-material/Check";
import DarkModeOutlinedIcon from "@mui/icons-material/DarkModeOutlined";
import LightModeOutlinedIcon from "@mui/icons-material/LightModeOutlined";
import SettingsBrightnessOutlinedIcon from "@mui/icons-material/SettingsBrightnessOutlined";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import ListSubheader from "@mui/material/ListSubheader";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import type { Density, ThemeMode } from "@rustmail/ui";
import { useId, useState } from "react";
import { updateSettings, useSettings } from "../settings.ts";

/** Theme (light, dark, system) and density. */
export function DisplayMenu() {
  const { t } = useLingui();
  const settings = useSettings();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  const themes: { value: ThemeMode; label: string; icon: typeof LightModeOutlinedIcon }[] = [
    { value: "light", label: t`Light`, icon: LightModeOutlinedIcon },
    { value: "dark", label: t`Dark`, icon: DarkModeOutlinedIcon },
    { value: "system", label: t`Same as the system`, icon: SettingsBrightnessOutlinedIcon },
  ];
  const densities: { value: Density; label: string }[] = [
    { value: "comfortable", label: t`Comfortable` },
    { value: "compact", label: t`Compact` },
  ];
  const Current = themes.find((theme) => theme.value === settings.theme)?.icon ?? SettingsBrightnessOutlinedIcon;

  return (
    <>
      <Tooltip title={t`Theme and density`}>
        <IconButton
          onClick={(event) => setAnchor(event.currentTarget)}
          aria-label={t`Theme and density`}
          aria-haspopup="menu"
          aria-controls={anchor ? menuId : undefined}
        >
          <Current />
        </IconButton>
      </Tooltip>
      <Menu id={menuId} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        <ListSubheader sx={{ lineHeight: "32px", backgroundColor: "transparent", fontWeight: 600 }}>{t`Theme`}</ListSubheader>
        {themes.map(({ value, label, icon: Icon }) => (
          <MenuItem
            key={value}
            selected={settings.theme === value}
            onClick={() => {
              updateSettings({ theme: value });
              setAnchor(null);
            }}
          >
            <ListItemIcon>
              <Icon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{label}</ListItemText>
            {settings.theme === value && <CheckIcon fontSize="small" sx={{ marginInlineStart: 2 }} />}
          </MenuItem>
        ))}
        <Divider />
        <ListSubheader sx={{ lineHeight: "32px", backgroundColor: "transparent", fontWeight: 600 }}>{t`Density`}</ListSubheader>
        {densities.map(({ value, label }) => (
          <MenuItem
            key={value}
            selected={settings.density === value}
            onClick={() => {
              updateSettings({ density: value });
              setAnchor(null);
            }}
          >
            <ListItemText inset>{label}</ListItemText>
            {settings.density === value && <CheckIcon fontSize="small" sx={{ marginInlineStart: 2 }} />}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
