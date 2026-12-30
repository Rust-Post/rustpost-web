import { Trans, useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import { ThemeProvider, useTheme } from "@mui/material/styles";
import { BRAND_SEED, BrandLogo, BrandingPreview, NameMark, createAppTheme, type Branding } from "@rustpost/ui";
import { useMemo } from "react";

/** A drawing of the webmail in one theme: nothing in it can be used. */
function Sample({ dark, branding }: { dark: boolean; branding: Branding }) {
  const { t } = useLingui();
  const { direction, density } = useTheme();
  const { primaryColor, accentColor } = branding;
  const theme = useMemo(
    () => createAppTheme({ seed: primaryColor ?? BRAND_SEED, accent: accentColor, dark, density, direction }),
    [primaryColor, accentColor, dark, density, direction],
  );
  const c = theme.m3;
  const pill = { borderRadius: 999, px: 2, py: 0.75, fontSize: 13, fontWeight: 600 };
  return (
    <Box role="img" aria-label={dark ? t`Preview in the dark theme` : t`Preview in the light theme`}>
      <BrandingPreview value={branding}>
        <ThemeProvider theme={theme}>
          <Box
            aria-hidden
            sx={{ borderRadius: "16px", border: `1px solid ${c.outlineVariant}`, backgroundColor: c.surfaceContainer, color: c.onSurface, overflow: "hidden", userSelect: "none" }}
          >
            <Box sx={{ display: "flex", alignItems: "center", height: 56, px: 2 }}>
              <NameMark size={28} />
            </Box>
            <Box sx={{ display: "flex", gap: 2, p: 2, pt: 0 }}>
              <Box sx={{ width: 112, flexShrink: 0, display: "flex", flexDirection: "column", gap: 0.5 }}>
                <Box sx={{ ...pill, backgroundColor: c.secondaryContainer, color: c.onSecondaryContainer }}>
                  <Trans>Inbox</Trans>
                </Box>
                <Box sx={{ ...pill, color: c.onSurfaceVariant }}>
                  <Trans>Sent</Trans>
                </Box>
              </Box>
              <Box sx={{ flex: 1, minWidth: 0, borderRadius: "16px", p: 2.5, backgroundColor: c.surfaceContainerLowest, border: `1px solid ${c.outlineVariant}` }}>
                <BrandLogo width={200} />
                <Typography sx={{ mt: 2, mb: 1.5, fontSize: 14 }}>
                  <Trans>Welcome back</Trans>
                </Typography>
                <Box component="span" sx={{ ...pill, display: "inline-block", backgroundColor: c.primary, color: c.onPrimary }}>
                  <Trans>Sign in</Trans>
                </Box>
              </Box>
            </Box>
          </Box>
        </ThemeProvider>
      </BrandingPreview>
    </Box>
  );
}

export function BrandingPreviews({ branding }: { branding: Branding }) {
  return (
    <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "minmax(0, 1fr)", lg: "repeat(2, minmax(0, 1fr))" } }}>
      <Sample dark={false} branding={branding} />
      <Sample dark branding={branding} />
    </Box>
  );
}
