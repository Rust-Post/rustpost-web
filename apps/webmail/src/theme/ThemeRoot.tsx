import createCache, { type EmotionCache } from "@emotion/cache";
import { CacheProvider } from "@emotion/react";
import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import rtlPlugin from "@mui/stylis-plugin-rtl";
import { useEffect, useMemo, type ReactNode } from "react";
import { prefixer } from "stylis";
import { BRAND_SEED, useBranding } from "../brand/brand.ts";
import { cspNonce } from "../csp.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { useSettings } from "../settings/store.ts";
import { createAppTheme } from "./theme.ts";

let caches: { ltr: EmotionCache; rtl: EmotionCache } | null = null;

/** One Emotion cache per direction, both carrying the page's CSP nonce. */
function emotionCaches() {
  if (!caches) {
    const nonce = cspNonce();
    caches = {
      ltr: createCache({ key: "rm", nonce, prepend: true }),
      rtl: createCache({ key: "rmrtl", nonce, prepend: true, stylisPlugins: [prefixer, rtlPlugin] }),
    };
  }
  return caches;
}

export function useDarkMode(): boolean {
  const { theme } = useSettings();
  const prefersDark = useMediaQuery("(prefers-color-scheme: dark)", { noSsr: true });
  return theme === "dark" || (theme === "system" && prefersDark);
}

export function ThemeRoot({ children }: { children: ReactNode }) {
  const { dir } = useLocale();
  const { density } = useSettings();
  const dark = useDarkMode();
  const { primaryColor, accentColor: accent } = useBranding();
  const seed = primaryColor ?? BRAND_SEED;
  const theme = useMemo(
    () => createAppTheme({ seed, accent, dark, density, direction: dir }),
    [seed, accent, dark, density, dir],
  );

  useEffect(() => {
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  }, [dark]);

  return (
    <CacheProvider value={emotionCaches()[dir]}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        {children}
      </ThemeProvider>
    </CacheProvider>
  );
}
