import { alpha, createTheme, type Theme } from "@mui/material/styles";
import { avatarPalette, m3Colors, type M3Colors } from "./m3.ts";

export type ThemeMode = "light" | "dark" | "system";
export type Density = "comfortable" | "compact";

declare module "@mui/material/styles" {
  interface Theme {
    m3: M3Colors;
    density: Density;
    avatars: [string, string][];
  }
  interface ThemeOptions {
    m3?: M3Colors;
    density?: Density;
    avatars?: [string, string][];
  }
}

/** No platform UI fonts of any one vendor: open fonts first, then generic. */
export const FONT_STACK = [
  '"Inter"',
  '"Roboto Flex"',
  "Roboto",
  '"Noto Sans"',
  '"Noto Sans Arabic"',
  "-apple-system",
  "BlinkMacSystemFont",
  "Ubuntu",
  "Cantarell",
  '"Helvetica Neue"',
  "Arial",
  "sans-serif",
].join(", ");

export const MONO_STACK = 'ui-monospace, "JetBrains Mono", "Cascadia Mono", Menlo, Consolas, monospace';

export function createAppTheme(options: {
  seed: string;
  /** Seed of the secondary colours; derived from `seed` without one. */
  accent?: string | null;
  dark: boolean;
  density: Density;
  direction: "ltr" | "rtl";
}): Theme {
  const { seed, accent = null, dark, density, direction } = options;
  const c = m3Colors(seed, dark, accent);
  const compact = density === "compact";

  return createTheme({
    direction,
    m3: c,
    density,
    avatars: avatarPalette(dark),
    palette: {
      mode: dark ? "dark" : "light",
      primary: { main: c.primary, contrastText: c.onPrimary },
      secondary: { main: c.secondary, contrastText: c.onSecondary },
      error: { main: c.error, contrastText: c.onError },
      background: { default: c.surfaceContainer, paper: c.surfaceContainerLow },
      text: { primary: c.onSurface, secondary: c.onSurfaceVariant, disabled: alpha(c.onSurface, 0.38) },
      divider: c.outlineVariant,
      action: {
        hover: alpha(c.onSurface, 0.08),
        selected: c.secondaryContainer,
        focus: alpha(c.onSurface, 0.12),
        disabled: alpha(c.onSurface, 0.38),
        disabledBackground: alpha(c.onSurface, 0.12),
      },
    },
    shape: { borderRadius: 12 },
    typography: {
      fontFamily: FONT_STACK,
      fontSize: 14,
      button: { textTransform: "none", fontWeight: 600, letterSpacing: "0.01em" },
      h1: { fontSize: "2rem", fontWeight: 600, letterSpacing: "-0.01em" },
      h2: { fontSize: "1.5rem", fontWeight: 600 },
      h3: { fontSize: "1.25rem", fontWeight: 600, lineHeight: 1.35 },
      subtitle1: { fontWeight: 600 },
      subtitle2: { fontWeight: 600, fontSize: "0.8125rem" },
      body2: { fontSize: "0.8125rem" },
      caption: { fontSize: "0.75rem" },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          "html, body, #root": { height: "100%" },
          body: { backgroundColor: c.surfaceContainer, overflow: "hidden" },
          "::selection": { backgroundColor: alpha(c.primary, 0.28) },
          ":focus-visible": { outline: `2px solid ${c.primary}`, outlineOffset: 2 },
          kbd: {
            fontFamily: MONO_STACK,
            fontSize: "0.75rem",
            padding: "2px 6px",
            borderRadius: 6,
            border: `1px solid ${c.outlineVariant}`,
            borderBottomWidth: 2,
            backgroundColor: c.surfaceContainerHigh,
          },
        },
      },
      MuiButtonBase: { defaultProps: { disableRipple: false } },
      MuiButton: {
        defaultProps: { disableElevation: true, size: compact ? "small" : "medium" },
        styleOverrides: {
          root: { borderRadius: 999, paddingInline: compact ? 12 : 16 },
        },
      },
      MuiIconButton: {
        defaultProps: { size: compact ? "small" : "medium" },
        styleOverrides: {
          root: {
            color: c.onSurfaceVariant,
            "&.Mui-focusVisible": { outline: `2px solid ${c.primary}`, outlineOffset: 1 },
          },
        },
      },
      MuiTooltip: {
        defaultProps: { arrow: false, enterDelay: 400 },
        styleOverrides: {
          tooltip: {
            backgroundColor: c.inverseSurface,
            color: c.inverseOnSurface,
            fontSize: "0.75rem",
            borderRadius: 6,
            padding: "6px 10px",
          },
        },
      },
      MuiPaper: { styleOverrides: { root: { backgroundImage: "none" } } },
      MuiMenu: {
        styleOverrides: {
          paper: { backgroundColor: c.surfaceContainer, borderRadius: 8, minWidth: 200 },
        },
      },
      MuiMenuItem: {
        styleOverrides: {
          root: { minHeight: compact ? 36 : 44, "&.Mui-selected": { backgroundColor: c.secondaryContainer } },
        },
      },
      MuiDialog: {
        styleOverrides: { paper: { borderRadius: 28, backgroundColor: c.surfaceContainerHigh } },
      },
      MuiDialogTitle: { styleOverrides: { root: { fontSize: "1.375rem", fontWeight: 600, paddingTop: 24 } } },
      MuiDialogActions: { styleOverrides: { root: { padding: "8px 24px 20px", gap: 4 } } },
      MuiDrawer: {
        styleOverrides: { paper: { backgroundColor: c.surfaceContainerLow, borderInlineStart: "none" } },
      },
      MuiChip: { styleOverrides: { root: { borderRadius: 8 } } },
      MuiAlert: { styleOverrides: { root: { borderRadius: 12 } } },
      MuiSnackbarContent: {
        styleOverrides: {
          root: { backgroundColor: c.inverseSurface, color: c.inverseOnSurface, borderRadius: 8 },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: 8,
            "& .MuiOutlinedInput-notchedOutline": { borderColor: c.outline },
          },
        },
      },
      MuiToggleButton: {
        styleOverrides: {
          root: {
            textTransform: "none",
            fontWeight: 600,
            borderColor: c.outline,
            color: c.onSurface,
            "&.Mui-selected": {
              backgroundColor: c.secondaryContainer,
              color: c.onSecondaryContainer,
              "&:hover": { backgroundColor: alpha(c.secondaryContainer, 0.85) },
            },
          },
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: { borderBottomColor: c.outlineVariant, paddingBlock: compact ? 6 : 12 },
          head: {
            fontWeight: 600,
            fontSize: "0.75rem",
            letterSpacing: "0.02em",
            color: c.onSurfaceVariant,
            backgroundColor: c.surfaceContainerLow,
            whiteSpace: "nowrap",
          },
        },
      },
      MuiTableRow: {
        styleOverrides: {
          root: { "&.MuiTableRow-hover:hover": { backgroundColor: alpha(c.onSurface, 0.04) } },
        },
      },
      MuiLinearProgress: {
        styleOverrides: {
          root: { borderRadius: 999, height: 8, backgroundColor: c.surfaceContainerHighest },
          bar: { borderRadius: 999 },
        },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: {
            "&.Mui-selected": {
              backgroundColor: c.secondaryContainer,
              color: c.onSecondaryContainer,
              "&:hover": { backgroundColor: alpha(c.secondaryContainer, 0.85) },
            },
          },
        },
      },
      MuiSkeleton: { styleOverrides: { root: { backgroundColor: alpha(c.onSurface, 0.08) } } },
      MuiDivider: { styleOverrides: { root: { borderColor: c.outlineVariant } } },
    },
  });
}
