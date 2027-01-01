import { useLingui } from "@lingui/react/macro";
import LogoutIcon from "@mui/icons-material/Logout";
import MailOutlineIcon from "@mui/icons-material/MailOutlined";
import Avatar from "@mui/material/Avatar";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useId, useState } from "react";
import { ConfirmDialog } from "@rustpost/ui";
import { useOptionalEngine } from "../antispam/engine/EngineContext.tsx";
import { isDirty } from "../antispam/engine/settingsController.ts";
import { useSession } from "../auth/session.tsx";
import { useBrandingController } from "../branding/BrandingHost.tsx";
import { hasUnsaved } from "../branding/controller.ts";
import { hasUnsaved as hasUnsavedSettings } from "../server-settings/controller.ts";
import { useServerSettingsController } from "../server-settings/ServerSettingsHost.tsx";
import { initials } from "../format.ts";
import { WEBMAIL_URL } from "../links.ts";
import { useRoleLabel } from "../users/grants.tsx";

export function AccountMenu() {
  const { t } = useLingui();
  const { me, can, signOut } = useSession();
  const roleLabel = useRoleLabel();
  const c = useTheme().m3;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  /** What the question is about. It stays as it was while the dialog closes. */
  const [unsaved, setUnsaved] = useState({ engine: false, branding: false, server: false });
  const engineController = useOptionalEngine();
  const brandingController = useBrandingController();
  const serverSettings = useServerSettingsController();
  const menuId = useId();
  const avatar = (size: number) => (
    <Avatar sx={{ width: size, height: size, fontSize: size * 0.4, fontWeight: 700, bgcolor: c.primary, color: c.onPrimary }}>
      {initials(me.displayName, me.username)}
    </Avatar>
  );
  const name = me.displayName || me.username;
  return (
    <>
      <Tooltip title={t`Account: ${name}`}>
        <IconButton
          onClick={(event) => setAnchor(event.currentTarget)}
          aria-label={t`Account: ${name}`}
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
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, px: 2, py: 1.5, minWidth: 280, maxWidth: 360 }}>
          {avatar(44)}
          <Box sx={{ minWidth: 0 }}>
            <Typography sx={{ fontWeight: 700 }} noWrap>
              {name}
            </Typography>
            <Typography variant="body2" color="text.secondary" noWrap dir="ltr">
              {me.username}
            </Typography>
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5, mt: 0.75 }}>
              {me.grants.map((grant) => (
                <Chip key={`${grant.role}:${grant.scope}`} size="small" label={roleLabel(grant)} />
              ))}
            </Box>
          </Box>
        </Box>
        <Divider />
        <MenuItem component="a" href={WEBMAIL_URL} onClick={() => setAnchor(null)}>
          <ListItemIcon>
            <MailOutlineIcon fontSize="small" />
          </ListItemIcon>
          {t`Open webmail`}
        </MenuItem>
        <MenuItem
          onClick={() => {
            setAnchor(null);
            // Unsaved changes are lost with the session: ask first.
            const settings = engineController?.getState();
            const engine = settings !== undefined && isDirty(settings);
            const branding = hasUnsaved(brandingController.getState());
            const server = can.serverAdmin && hasUnsavedSettings(serverSettings.getState());
            setUnsaved({ engine, branding, server });
            if (engine || branding || server) setConfirmSignOut(true);
            else void signOut();
          }}
        >
          <ListItemIcon>
            <LogoutIcon fontSize="small" />
          </ListItemIcon>
          {t`Sign out`}
        </MenuItem>
      </Menu>
      <ConfirmDialog
        open={confirmSignOut}
        title={t`Sign out and lose your unsaved changes?`}
        confirmLabel={t`Sign out`}
        cancelLabel={t`Stay`}
        destructive
        onClose={() => setConfirmSignOut(false)}
        onConfirm={() => {
          setConfirmSignOut(false);
          void signOut();
        }}
      >
        {unsaved.engine && <Typography>{t`The content filter settings you changed in Antispam are not saved yet.`}</Typography>}
        {unsaved.branding && <Typography>{t`What you changed in Branding is not saved yet.`}</Typography>}
        {unsaved.server && <Typography>{t`What you changed in Settings is not saved yet.`}</Typography>}
      </ConfirmDialog>
    </>
  );
}
