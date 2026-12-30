import { useLingui } from "@lingui/react/macro";
import AlternateEmailIcon from "@mui/icons-material/AlternateEmail";
import DashboardOutlinedIcon from "@mui/icons-material/DashboardOutlined";
import DnsOutlinedIcon from "@mui/icons-material/DnsOutlined";
import FilterAltOutlinedIcon from "@mui/icons-material/FilterAltOutlined";
import ManageSearchIcon from "@mui/icons-material/ManageSearchOutlined";
import MailOutlineIcon from "@mui/icons-material/MailOutlined";
import PaletteOutlinedIcon from "@mui/icons-material/PaletteOutlined";
import PeopleOutlineIcon from "@mui/icons-material/PeopleOutlined";
import ReceiptLongIcon from "@mui/icons-material/ReceiptLongOutlined";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import ShieldOutlinedIcon from "@mui/icons-material/ShieldOutlined";
import GppMaybeOutlinedIcon from "@mui/icons-material/GppMaybeOutlined";
import VerifiedUserOutlinedIcon from "@mui/icons-material/VerifiedUserOutlined";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import Divider from "@mui/material/Divider";
import List from "@mui/material/List";
import ListItemButton from "@mui/material/ListItemButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import type { SvgIconComponent } from "@mui/icons-material";
import type { MouseEvent, ReactNode } from "react";
import { useSession } from "../auth/session.tsx";
import { WEBMAIL_URL } from "../links.ts";
import { useLinkProps, type Route } from "../router.tsx";

interface Item {
  route: Route;
  /** Pages that highlight this item (detail pages highlight their list). */
  pages: Route["page"][];
  label: string;
  icon: SvgIconComponent;
}

export const NAV_WIDTH = 264;

/** The console's sections. Detail pages highlight their section. */
export function NavList({ current, onNavigate }: { current: Route; onNavigate?: () => void }) {
  const { t } = useLingui();
  const link = useLinkProps();
  const { can } = useSession();
  const items: Item[] = [
    { route: { page: "overview" }, pages: ["overview"], label: t`Overview`, icon: DashboardOutlinedIcon },
    { route: { page: "domains" }, pages: ["domains", "domain"], label: t`Domains`, icon: DnsOutlinedIcon },
    { route: { page: "users" }, pages: ["users", "user"], label: t`Users`, icon: PeopleOutlineIcon },
    { route: { page: "aliases" }, pages: ["aliases"], label: t`Aliases`, icon: AlternateEmailIcon },
    { route: { page: "tracking" }, pages: ["tracking"], label: t`Tracking`, icon: ManageSearchIcon },
    // The log is the server's, so only server admins get it.
    ...(can.serverAdmin ? [{ route: { page: "logs" }, pages: ["logs"], label: t`Logs`, icon: ReceiptLongIcon } satisfies Item] : []),
  ];
  // The inbound filter is the server's, so only server admins see it.
  if (can.serverAdmin) items.push({ route: { page: "antispam" }, pages: ["antispam"], label: t`Antispam`, icon: ShieldOutlinedIcon });
  // Server defaults for users' filters, next to the inbound filter.
  if (can.serverAdmin) items.push({ route: { page: "mail-filters" }, pages: ["mail-filters"], label: t`Mail filters`, icon: FilterAltOutlinedIcon });
  // Held messages: server admins see all, domain admins their domains'.
  items.push({ route: { page: "quarantine" }, pages: ["quarantine"], label: t`Quarantine`, icon: GppMaybeOutlinedIcon });
  const pill = { borderRadius: 999, minHeight: 48, mb: 0.5, px: 2 };

  const entry = (item: Item, extra?: ReactNode) => {
    const selected = item.pages.includes(current.page);
    const { href, onClick } = link(item.route);
    return (
      <ListItemButton
        key={item.route.page}
        component="a"
        href={href}
        onClick={(event: MouseEvent) => {
          onClick(event);
          onNavigate?.();
        }}
        selected={selected}
        aria-current={selected ? "page" : undefined}
        sx={pill}
      >
        <ListItemIcon sx={{ minWidth: 40, color: "inherit" }}>
          <item.icon />
        </ListItemIcon>
        <ListItemText primary={item.label} slotProps={{ primary: { sx: { fontWeight: selected ? 700 : 500 } } }} />
        {extra}
      </ListItemButton>
    );
  };

  return (
    <Box component="nav" aria-label={t`Admin sections`} sx={{ display: "flex", flexDirection: "column", height: "100%", px: 1.5, py: 1 }}>
      <List disablePadding>{items.map((item) => entry(item))}</List>
      <Divider sx={{ my: 1.5, mx: 2 }} />
      <List disablePadding>
        {/* Server settings: the certificate is the server's, so only server admins see it. */}
        {can.serverAdmin &&
          entry({ route: { page: "certificates" }, pages: ["certificates"], label: t`Certificates`, icon: VerifiedUserOutlinedIcon })}
        {can.serverAdmin && entry({ route: { page: "branding" }, pages: ["branding"], label: t`Branding`, icon: PaletteOutlinedIcon })}
        {entry(
          { route: { page: "settings" }, pages: ["settings"], label: t`Settings`, icon: SettingsOutlinedIcon },
          <Chip size="small" label={t`Soon`} sx={{ height: 22, fontSize: 11 }} />,
        )}
        <ListItemButton component="a" href={WEBMAIL_URL} sx={pill}>
          <ListItemIcon sx={{ minWidth: 40, color: "inherit" }}>
            <MailOutlineIcon />
          </ListItemIcon>
          <ListItemText primary={t`Webmail`} />
        </ListItemButton>
      </List>
    </Box>
  );
}
