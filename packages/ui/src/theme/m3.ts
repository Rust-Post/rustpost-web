import { Hct, SchemeTonalSpot, argbFromHex, hexFromArgb } from "@material/material-color-utilities";

/** The Material 3 colour roles the interface uses. */
export interface M3Colors {
  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  secondary: string;
  onSecondary: string;
  secondaryContainer: string;
  onSecondaryContainer: string;
  tertiary: string;
  onTertiary: string;
  tertiaryContainer: string;
  onTertiaryContainer: string;
  error: string;
  onError: string;
  errorContainer: string;
  onErrorContainer: string;
  surface: string;
  surfaceDim: string;
  surfaceBright: string;
  surfaceContainerLowest: string;
  surfaceContainerLow: string;
  surfaceContainer: string;
  surfaceContainerHigh: string;
  surfaceContainerHighest: string;
  onSurface: string;
  onSurfaceVariant: string;
  outline: string;
  outlineVariant: string;
  inverseSurface: string;
  inverseOnSurface: string;
  inversePrimary: string;
  scrim: string;
}

const ROLES: (keyof M3Colors)[] = [
  "primary",
  "onPrimary",
  "primaryContainer",
  "onPrimaryContainer",
  "secondary",
  "onSecondary",
  "secondaryContainer",
  "onSecondaryContainer",
  "tertiary",
  "onTertiary",
  "tertiaryContainer",
  "onTertiaryContainer",
  "error",
  "onError",
  "errorContainer",
  "onErrorContainer",
  "surface",
  "surfaceDim",
  "surfaceBright",
  "surfaceContainerLowest",
  "surfaceContainerLow",
  "surfaceContainer",
  "surfaceContainerHigh",
  "surfaceContainerHighest",
  "onSurface",
  "onSurfaceVariant",
  "outline",
  "outlineVariant",
  "inverseSurface",
  "inverseOnSurface",
  "inversePrimary",
  "scrim",
];

const cache = new Map<string, M3Colors>();

/** Choosing a colour in the console asks for a scheme per step of the picker. */
const MAX_CACHED = 64;

/**
 * A tonal-spot scheme from one seed colour, as Material 3 builds it. With an
 * accent, the secondary roles are the primary ones of the accent's scheme:
 * each colour and the text on it still come from one scheme, so they keep
 * their contrast.
 */
export function m3Colors(seed: string, dark: boolean, accent: string | null = null): M3Colors {
  const key = `${seed}:${accent ?? ""}:${dark}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const scheme = new SchemeTonalSpot(Hct.fromInt(argbFromHex(seed)), dark, 0);
  const colors = Object.fromEntries(
    ROLES.map((role) => [role, hexFromArgb((scheme as unknown as Record<string, number>)[role] ?? 0)]),
  ) as unknown as M3Colors;
  if (accent) {
    const other = m3Colors(accent, dark);
    colors.secondary = other.primary;
    colors.onSecondary = other.onPrimary;
    colors.secondaryContainer = other.primaryContainer;
    colors.onSecondaryContainer = other.onPrimaryContainer;
  }
  if (cache.size >= MAX_CACHED) cache.clear();
  cache.set(key, colors);
  return colors;
}

/** Avatar colours: container/on-container pairs from a few hues around the seed. */
export function avatarPalette(dark: boolean): [string, string][] {
  const hues = [25, 70, 140, 200, 260, 320];
  return hues.map((hue) => {
    const base = Hct.from(hue, 36, 50);
    const scheme = new SchemeTonalSpot(base, dark, 0);
    return [hexFromArgb(scheme.primaryContainer), hexFromArgb(scheme.onPrimaryContainer)];
  });
}
