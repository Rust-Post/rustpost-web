import { useLingui } from "@lingui/react/macro";
import AdminPanelSettingsIcon from "@mui/icons-material/AdminPanelSettingsOutlined";
import EventBusyOutlinedIcon from "@mui/icons-material/EventBusyOutlined";
import LogoutIcon from "@mui/icons-material/Logout";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import Avatar from "@mui/material/Avatar";
import Box from "@mui/material/Box";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useId, useState } from "react";
import { useSession } from "../auth/session.tsx";
import { useCalendarPrefs } from "../calendar/locale.ts";
import { useOutOfOffice } from "../settings/out-of-office/hooks.ts";
import { vacationStatus } from "../settings/out-of-office/text.ts";
import { initials } from "../mail/format.ts";
import { ADMIN_URL } from "./admin.ts";
import { useShell } from "./ShellContext.tsx";
import { useSignOut } from "./useSignOut.tsx";

export function AccountMenu() {
  const { t, i18n } = useLingui();
  const { me } = useSession();
  const { signOut, question } = useSignOut();
  const { openSettings } = useShell();
  const outOfOffice = useOutOfOffice();
  const prefs = useCalendarPrefs();
  const c = useTheme().m3;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  const address = { name: me.displayName, email: me.username };
  const avatar = (size: number) => (
    <Avatar sx={{ width: size, height: size, fontSize: size * 0.4, fontWeight: 700, bgcolor: c.primary, color: c.onPrimary }}>
      {initials(address)}
    </Avatar>
  );
  return (
    <>
      <Tooltip title={t`Account: ${me.displayName}`}>
        <IconButton
          onClick={(event) => setAnchor(event.currentTarget)}
          aria-label={t`Account: ${me.displayName}`}
          aria-haspopup="menu"
          aria-controls={anchor ? menuId : undefined}
          sx={{ p: 0.5 }}
        >
          {avatar(32)}
        </IconButton>
      </Tooltip>
      <Menu
        id={menuId}
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, px: 2, py: 1.5, minWidth: 260 }}>
          {avatar(44)}
          <Box sx={{ minWidth: 0 }}>
            <Typography sx={{ fontWeight: 700 }} noWrap>
              {me.displayName}
            </Typography>
            <Typography variant="body2" color="text.secondary" noWrap dir="ltr">
              {me.username}
            </Typography>
          </Box>
        </Box>
        <Divider />
        {me.admin && (
          <MenuItem component="a" href={ADMIN_URL}>
            <ListItemIcon>
              <AdminPanelSettingsIcon fontSize="small" />
            </ListItemIcon>
            {t`Admin console`}
          </MenuItem>
        )}
        <MenuItem
          onClick={() => {
            setAnchor(null);
            openSettings();
          }}
        >
          <ListItemIcon>
            <SettingsOutlinedIcon fontSize="small" />
          </ListItemIcon>
          {t`Settings`}
        </MenuItem>
        {outOfOffice.enabled && (
          <MenuItem
            onClick={() => {
              setAnchor(null);
              openSettings("out-of-office");
            }}
          >
            <ListItemIcon>
              <EventBusyOutlinedIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText
              primary={t`Automatic replies`}
              secondary={outOfOffice.state.status === "ready" ? vacationStatus(i18n, outOfOffice.state.value, prefs.locale, prefs.zone) : " "}
            />
          </MenuItem>
        )}
        <Divider />
        <MenuItem
          onClick={() => {
            setAnchor(null);
            signOut();
          }}
        >
          <ListItemIcon>
            <LogoutIcon fontSize="small" />
          </ListItemIcon>
          {t`Sign out`}
        </MenuItem>
      </Menu>
      {question}
    </>
  );
}
