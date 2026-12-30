import { Trans } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Link from "@mui/material/Link";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { ReactNode } from "react";
import { BrandLogo } from "../brand/Mark.tsx";
import { LanguageMenu } from "../shell/LanguageMenu.tsx";

/** The full-page layout outside the shell: language menu, a centered card with the brand, the footer. */
export function CardPage({ children, maxWidth = 420 }: { children: ReactNode; maxWidth?: number }) {
  const theme = useTheme();
  const c = theme.m3;
  return (
    <Box
      component="main"
      sx={{
        // A height, not a minimum: the body does not scroll, so a card taller
        // than the window is reached only by scrolling this box.
        height: "100%",
        overflow: "auto",
        display: "flex",
        flexDirection: "column",
        backgroundColor: c.surfaceContainerLow,
        backgroundImage: `radial-gradient(1200px 600px at 85% -10%, ${c.primaryContainer} 0%, transparent 60%), radial-gradient(900px 500px at -10% 110%, ${c.tertiaryContainer} 0%, transparent 55%)`,
      }}
    >
      <Box sx={{ display: "flex", justifyContent: "flex-end", p: 2 }}>
        <LanguageMenu />
      </Box>
      <Box sx={{ flex: 1, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", placeItems: "center", px: 2, pb: 6 }}>
        <Paper
          elevation={0}
          sx={{
            width: "100%",
            maxWidth,
            p: { xs: 3, sm: 5 },
            borderRadius: 7,
            backgroundColor: c.surfaceContainerLowest,
            border: `1px solid ${c.outlineVariant}`,
            boxShadow: `0 24px 60px -24px ${theme.palette.mode === "dark" ? "#000" : c.primary}40`,
          }}
        >
          <Box sx={{ mb: 4 }}>
            <BrandLogo />
          </Box>
          {children}
        </Paper>
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ textAlign: "center", pb: 3 }}>
        <Trans>
          <Link href="https://www.rustpost.org/" target="_blank" rel="noopener noreferrer" color="inherit">
            RustPost
          </Link>{" "}
          is free software under the GNU AGPL.
        </Trans>
      </Typography>
    </Box>
  );
}
