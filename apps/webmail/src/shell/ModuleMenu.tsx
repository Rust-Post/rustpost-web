import { useLingui } from "@lingui/react/macro";
import AppsIcon from "@mui/icons-material/Apps";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import { useId, useState } from "react";
import { MODULES } from "./modules.ts";
import { useShell } from "./ShellContext.tsx";

/** On phones, where the rail is gone: the same modules in a menu. */
export function ModuleMenu() {
  const { t, i18n } = useLingui();
  const { openModule, activeModule } = useShell();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  const available = MODULES.filter((module) => module.status === "available");
  if (available.length < 2) return null;
  return (
    <>
      <Tooltip title={t`Apps`}>
        <IconButton aria-label={t`Apps`} aria-haspopup="menu" aria-controls={anchor ? menuId : undefined} onClick={(event) => setAnchor(event.currentTarget)}>
          <AppsIcon />
        </IconButton>
      </Tooltip>
      <Menu id={menuId} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {available.map((module) => {
          const Icon = module.id === activeModule ? module.activeIcon : module.icon;
          return (
            <MenuItem
              key={module.id}
              selected={module.id === activeModule}
              aria-current={module.id === activeModule ? "page" : undefined}
              onClick={() => {
                setAnchor(null);
                openModule(module.id);
              }}
            >
              <ListItemIcon>
                <Icon fontSize="small" />
              </ListItemIcon>
              {i18n._(module.label)}
            </MenuItem>
          );
        })}
      </Menu>
    </>
  );
}
