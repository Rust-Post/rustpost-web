import { useLingui } from "@lingui/react/macro";
import AdminPanelSettingsIcon from "@mui/icons-material/AdminPanelSettingsOutlined";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useSession } from "../auth/session.tsx";
import { ADMIN_URL } from "./admin.ts";
import { MODULES } from "./modules.ts";

/** The navigation rail, built from the module registry. */
export function Rail({ active, onSelect }: { active: string; onSelect: (id: string) => void }) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const { me } = useSession();
  return (
    <Box component="nav" aria-label={t`Apps`} sx={{ width: 80, flexShrink: 0, display: "flex", flexDirection: "column", alignItems: "center", gap: 1.5, pt: 1 }}>
      {MODULES.map((module) => {
        const selected = module.id === active;
        const comingSoon = module.status === "coming-soon";
        const Icon = selected ? module.activeIcon : module.icon;
        const label = i18n._(module.label);
        const button = (
          <ButtonBase
            onClick={() => !comingSoon && onSelect(module.id)}
            aria-current={selected ? "page" : undefined}
            aria-disabled={comingSoon || undefined}
            aria-description={comingSoon ? t`Coming soon` : undefined}
            sx={{
              flexDirection: "column",
              gap: 0.5,
              width: 72,
              borderRadius: 3,
              py: 0.5,
              color: comingSoon ? "text.disabled" : selected ? c.onSurface : c.onSurfaceVariant,
              cursor: comingSoon ? "default" : "pointer",
              "&.Mui-focusVisible": { outline: `2px solid ${c.primary}` },
              "&:hover .rail-indicator": comingSoon ? {} : { backgroundColor: selected ? c.secondaryContainer : c.surfaceContainerHighest },
            }}
          >
            <Box
              className="rail-indicator"
              sx={{
                width: 56,
                height: 32,
                borderRadius: 999,
                display: "grid",
                placeItems: "center",
                backgroundColor: selected ? c.secondaryContainer : "transparent",
                color: selected ? c.onSecondaryContainer : "inherit",
                transition: "background-color 150ms",
              }}
            >
              <Icon fontSize="small" />
            </Box>
            <Typography component="span" sx={{ fontSize: 12, fontWeight: selected ? 700 : 500, lineHeight: 1.2 }}>
              {label}
            </Typography>
          </ButtonBase>
        );
        return comingSoon ? (
          <Tooltip key={module.id} title={t`${label}: coming soon`} placement={theme.direction === "rtl" ? "left" : "right"}>
            {button}
          </Tooltip>
        ) : (
          <Box key={module.id}>{button}</Box>
        );
      })}
      {me.admin && (
        <ButtonBase
          component="a"
          href={ADMIN_URL}
          sx={{
            mt: "auto",
            mb: 1.5,
            flexDirection: "column",
            gap: 0.5,
            width: 72,
            borderRadius: 3,
            py: 0.5,
            color: c.onSurfaceVariant,
            "&.Mui-focusVisible": { outline: `2px solid ${c.primary}` },
            "&:hover .rail-indicator": { backgroundColor: c.surfaceContainerHighest },
          }}
        >
          <Box className="rail-indicator" sx={{ width: 56, height: 32, borderRadius: 999, display: "grid", placeItems: "center", transition: "background-color 150ms" }}>
            <AdminPanelSettingsIcon fontSize="small" />
          </Box>
          <Typography component="span" sx={{ fontSize: 12, fontWeight: 500, lineHeight: 1.2 }}>
            {t`Admin`}
          </Typography>
        </ButtonBase>
      )}
    </Box>
  );
}
