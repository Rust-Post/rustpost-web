import { Hct, argbFromHex, hexFromArgb } from "@material/material-color-utilities";

/**
 * Calendar colours. The stored colour is the calendar's identity; what the
 * grid paints is derived from it through the tonal palette, so text on an
 * event keeps 4.5:1 contrast in both themes (section 8.5).
 */

/** Twelve presets; each meets 4.5:1 against the light surface (see colors.test.ts). */
export const PRESET_COLORS = [
  "#B3261E",
  "#C2410C",
  "#8D6E00",
  "#5B7F12",
  "#2E7D32",
  "#00796B",
  "#00788A",
  "#1A6BB8",
  "#3949AB",
  "#7B4FA3",
  "#AD1457",
  "#6D4C41",
] as const;

export const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

/** A stable colour for a calendar without one. */
export function fallbackColor(seed: string): string {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PRESET_COLORS[hash % PRESET_COLORS.length]!;
}

export interface EventTones {
  /** Event background. */
  fill: string;
  /** Text and icons on the fill. */
  onFill: string;
  /** The calendar's mark: stripe, dot, checkbox. */
  accent: string;
  /** Hatching for tentative events, a step from the fill. */
  hatch: string;
}

const cache = new Map<string, EventTones>();

function tone(hct: Hct, value: number, chroma?: number): string {
  return hexFromArgb(Hct.from(hct.hue, chroma ?? Math.min(hct.chroma, 48), value).toInt());
}

export function eventTones(color: string, dark: boolean): EventTones {
  const key = `${color}:${dark}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const hct = Hct.fromInt(argbFromHex(HEX_COLOR.test(color) ? color : "#1A6BB8"));
  const tones: EventTones = dark
    ? { fill: tone(hct, 30), onFill: tone(hct, 92, 16), accent: tone(hct, 80), hatch: tone(hct, 36) }
    : { fill: tone(hct, 90, Math.min(hct.chroma, 36)), onFill: tone(hct, 10, 24), accent: tone(hct, 40), hatch: tone(hct, 84, Math.min(hct.chroma, 36)) };
  cache.set(key, tones);
  return tones;
}

/** Diagonal stripes of a colour over the fill: tentative, not answered, no information. */
export function hatchPattern(color: string, step: number, under = "transparent"): string {
  return `repeating-linear-gradient(135deg, ${color} 0 ${step}px, ${under} ${step}px ${step * 2}px)`;
}

function luminance(hex: string): number {
  const channel = (index: number) => {
    const value = parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

/** WCAG contrast ratio of two `#RRGGBB` colours. */
export function contrast(a: string, b: string): number {
  const [light, darkest] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (darkest + 0.05);
}
