import { useLingui } from "@lingui/react/macro";
import AddIcon from "@mui/icons-material/Add";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import DevicesOutlinedIcon from "@mui/icons-material/DevicesOutlined";
import DriveFileRenameOutlineIcon from "@mui/icons-material/DriveFileRenameOutline";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import PaletteOutlinedIcon from "@mui/icons-material/PaletteOutlined";
import PersonAddOutlinedIcon from "@mui/icons-material/PersonAddOutlined";
import RemoveCircleOutlineIcon from "@mui/icons-material/RemoveCircleOutlined";
import StarOutlinedIcon from "@mui/icons-material/StarOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Skeleton from "@mui/material/Skeleton";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import { useId, useState, type ReactNode } from "react";
import { eventTones } from "./colors.ts";
import type { CalendarRef } from "./model.ts";

export type CalendarAction = "rename" | "color" | "share" | "default" | "delete" | "unsubscribe";

/** "My calendars" and one group per sharer, with visibility, colour and a menu per calendar. */
export function CalendarList({
  calendars,
  loading,
  canCreate,
  onToggle,
  onAction,
  onAdd,
  onConnect,
}: {
  calendars: CalendarRef[];
  loading: boolean;
  canCreate: boolean;
  onToggle: (calendar: CalendarRef) => void;
  onAction: (calendar: CalendarRef, action: CalendarAction) => void;
  onAdd: () => void;
  onConnect: () => void;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const dark = theme.palette.mode === "dark";
  const [menu, setMenu] = useState<{ calendar: CalendarRef; anchor: HTMLElement } | null>(null);
  const menuId = useId();

  const subscribed = calendars.filter((calendar) => calendar.calendar.isSubscribed);
  const groups: { key: string; title: string; items: CalendarRef[] }[] = [];
  for (const calendar of subscribed) {
    const key = calendar.isOwn ? "own" : calendar.accountId;
    let group = groups.find((candidate) => candidate.key === key);
    if (!group) {
      group = { key, title: calendar.isOwn ? t`My calendars` : calendar.ownerName, items: [] };
      if (calendar.isOwn) groups.unshift(group);
      else groups.push(group);
    }
    group.items.push(calendar);
  }

  const items = (calendar: CalendarRef): { key: CalendarAction; label: string; icon: ReactNode; divider?: boolean }[] =>
    calendar.isOwn
      ? [
          { key: "rename", label: t`Rename`, icon: <DriveFileRenameOutlineIcon fontSize="small" /> },
          { key: "color", label: t`Colour`, icon: <PaletteOutlinedIcon fontSize="small" /> },
          ...(calendar.calendar.myRights.mayShare ? [{ key: "share" as const, label: t`Share…`, icon: <PersonAddOutlinedIcon fontSize="small" /> }] : []),
          ...(!calendar.calendar.isDefault ? [{ key: "default" as const, label: t`Make default`, icon: <StarOutlinedIcon fontSize="small" /> }] : []),
          ...(calendar.calendar.myRights.mayDelete ? [{ key: "delete" as const, label: t`Delete calendar`, icon: <DeleteOutlineIcon fontSize="small" />, divider: true }] : []),
        ]
      : [
          { key: "rename", label: t`Rename`, icon: <DriveFileRenameOutlineIcon fontSize="small" /> },
          { key: "color", label: t`Colour`, icon: <PaletteOutlinedIcon fontSize="small" /> },
          { key: "unsubscribe", label: t`Remove from list`, icon: <RemoveCircleOutlineIcon fontSize="small" />, divider: true },
        ];

  return (
    <Box component="nav" aria-label={t`Calendars`} sx={{ px: 1.5, pb: 2 }}>
      {loading ? (
        <Box role="status" aria-label={t`Loading calendars`}>
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} variant="rounded" height={32} sx={{ borderRadius: 999, mb: 0.5 }} />
          ))}
        </Box>
      ) : (
        groups.map((group) => (
          <Box key={group.key} component="section" aria-labelledby={`${menuId}-${group.key}`} sx={{ mb: 1.5 }}>
            <Box sx={{ display: "flex", alignItems: "center", px: 1, minHeight: 32 }}>
              <Typography id={`${menuId}-${group.key}`} component="h3" variant="caption" sx={{ flex: 1, fontWeight: 700, color: c.onSurfaceVariant }} noWrap>
                {group.title}
              </Typography>
              {group.key === "own" && canCreate && (
                <Tooltip title={t`Add calendar`}>
                  <IconButton size="small" aria-label={t`Add calendar`} onClick={onAdd}>
                    <AddIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
            </Box>
            <Box component="ul" sx={{ listStyle: "none", m: 0, p: 0 }}>
              {group.items.map((calendar) => {
                const accent = eventTones(calendar.color, dark).accent;
                const name = calendar.calendar.name;
                const readOnly = !calendar.writable;
                return (
                  <Box
                    component="li"
                    key={calendar.key}
                    sx={{ display: "flex", alignItems: "center", gap: 0.5, minHeight: 36, borderRadius: 999, paddingInlineStart: 0.25, "&:hover": { backgroundColor: alpha(c.onSurface, 0.06) }, "&:hover .calendar-menu, &:focus-within .calendar-menu": { opacity: 1 } }}
                  >
                    <Checkbox
                      size="small"
                      checked={calendar.calendar.isVisible}
                      onChange={() => onToggle(calendar)}
                      slotProps={{ input: { "aria-label": t`Show ${name}`, "aria-description": [calendar.calendar.isDefault ? t`Default calendar` : "", readOnly ? t`Read-only` : ""].filter(Boolean).join(", ") || undefined } as object }}
                      sx={{ color: accent, "&.Mui-checked": { color: accent }, p: 0.75 }}
                    />
                    <Typography noWrap dir="auto" sx={{ flex: 1, fontSize: 14, color: c.onSurface }}>
                      {name}
                    </Typography>
                    {calendar.calendar.isDefault && (
                      <Typography variant="caption" sx={{ color: c.onSurfaceVariant, flexShrink: 0 }}>
                        {t`Default`}
                      </Typography>
                    )}
                    {readOnly && (
                      <Typography variant="caption" sx={{ color: c.onSurfaceVariant, flexShrink: 0 }}>
                        {t`View only`}
                      </Typography>
                    )}
                    <IconButton
                      className="calendar-menu"
                      size="small"
                      aria-label={t`Options for ${name}`}
                      aria-haspopup="menu"
                      aria-controls={menu?.calendar.key === calendar.key ? menuId : undefined}
                      onClick={(event) => setMenu({ calendar, anchor: event.currentTarget })}
                      sx={{ opacity: { xs: 1, md: 0.6 } }}
                    >
                      <MoreVertIcon fontSize="small" />
                    </IconButton>
                  </Box>
                );
              })}
            </Box>
          </Box>
        ))
      )}
      <Divider sx={{ my: 1 }} />
      <Button size="small" startIcon={<DevicesOutlinedIcon />} onClick={onConnect} sx={{ px: 1.5 }}>
        {t`Connect a device`}
      </Button>
      <Menu id={menuId} anchorEl={menu?.anchor} open={Boolean(menu)} onClose={() => setMenu(null)} slotProps={{ list: { dense: true, "aria-label": menu ? t`Options for ${menu.calendar.calendar.name}` : undefined } }}>
        {menu &&
          items(menu.calendar).flatMap((item) => [
            ...(item.divider ? [<Divider key={`${item.key}-divider`} />] : []),
            <MenuItem
              key={item.key}
              onClick={() => {
                const target = menu.calendar;
                setMenu(null);
                onAction(target, item.key);
              }}
            >
              <ListItemIcon>{item.icon}</ListItemIcon>
              <ListItemText>{item.label}</ListItemText>
            </MenuItem>,
          ])}
      </Menu>
    </Box>
  );
}
