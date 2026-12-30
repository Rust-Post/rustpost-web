import { useLingui } from "@lingui/react/macro";
import MenuIcon from "@mui/icons-material/Menu";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { NameMark, useProductName } from "@rustpost/ui";
import { useLinkProps } from "../router.tsx";
import { AccountMenu } from "./AccountMenu.tsx";
import { DisplayMenu } from "./DisplayMenu.tsx";
import { LanguageMenu } from "./LanguageMenu.tsx";

export function TopBar({ onOpenNav }: { onOpenNav?: () => void }) {
  const { t } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const link = useLinkProps();
  const product = useProductName();

  return (
    <Box component="header" sx={{ display: "flex", alignItems: "center", gap: 1, height: 64, px: { xs: 1, md: 2 }, flexShrink: 0 }}>
      {onOpenNav && (
        <IconButton aria-label={t`Open navigation`} onClick={onOpenNav}>
          <MenuIcon />
        </IconButton>
      )}
      <Box
        component="a"
        {...link({ page: "overview" })}
        aria-label={t`${product} Admin: overview`}
        sx={{ textDecoration: "none", color: "inherit", borderRadius: 2, px: 1, py: 0.5, minWidth: 0 }}
      >
        <NameMark size={30} suffix={t`Admin`} />
      </Box>
      <Box sx={{ flex: 1 }} />
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
        <DisplayMenu />
        <LanguageMenu iconOnly={narrow} />
        <AccountMenu />
      </Box>
    </Box>
  );
}
