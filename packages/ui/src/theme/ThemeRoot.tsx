import createCache, { type EmotionCache } from "@emotion/cache";
import { CacheProvider } from "@emotion/react";
import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import rtlPlugin from "@mui/stylis-plugin-rtl";
import { useEffect, useMemo, type ReactNode } from "react";
import { prefixer } from "stylis";
import { BRAND_SEED } from "../brand/brand.ts";
import { useBranding } from "../brand/branding.ts";
import { cspNonce } from "./csp.ts";
import { createAppTheme, type Density, type ThemeMode } from "./theme.ts";

const caches = new Map<string, { ltr: EmotionCache; rtl: EmotionCache }>();

/**
 * One Emotion cache per direction, both carrying the page's CSP nonce, so the
 * style elements Emotion inserts pass `style-src 'nonce-…'`.
 */
export function emotionCaches(key = "rm"): { ltr: EmotionCache; rtl: EmotionCache } {
  let pair = caches.get(key);
  if (!pair) {
    const nonce = cspNonce();
    pair = {
      ltr: createCache({ key, nonce, prepend: true }),
      rtl: createCache({ key: `${key}rtl`, nonce, prepend: true, stylisPlugins: [prefixer, rtlPlugin] }),
    };
    caches.set(key, pair);
  }
  return pair;
}

/** Resolves the `system` mode against the browser preference. */
export function useDarkMode(mode: ThemeMode): boolean {
  const prefersDark = useMediaQuery("(prefers-color-scheme: dark)", { noSsr: true });
  return mode === "dark" || (mode === "system" && prefersDark);
}

/** Theme, Emotion cache (nonce + RTL) and baseline styles for an app. */
export function ThemeRoot({
  children,
  dir,
  mode,
  density,
  cacheKey = "rm",
}: {
  children: ReactNode;
  dir: "ltr" | "rtl";
  mode: ThemeMode;
  density: Density;
  cacheKey?: string;
}) {
  const dark = useDarkMode(mode);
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
    <CacheProvider value={emotionCaches(cacheKey)[dir]}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        {children}
      </ThemeProvider>
    </CacheProvider>
  );
}
