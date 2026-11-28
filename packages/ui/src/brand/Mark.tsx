import Box from "@mui/material/Box";
import { useTheme } from "@mui/material/styles";
import type { ReactNode } from "react";
import {
  BRAND_NAVY,
  BRAND_NAVY_ON_DARK,
  BRAND_ORANGE,
  BRAND_ORANGE_ON_DARK,
  PRODUCT_NAME,
  PRODUCT_NAME_PARTS,
} from "./brand.ts";
// The owner's crab icon with its transparent padding cropped (not redrawn),
// and the logo trimmed and resized for the web (README, "Brand").
import crab64 from "./crab-64.png";
import crab128 from "./crab-128.png";
import logo480 from "./logo-480.png";
import logo960 from "./logo-960.png";

/** Width / height of logo-*.png. */
const LOGO_RATIO = 960 / 300;

/**
 * The crab symbol, `size` pixels square, from a 2x image on high-density
 * screens. Decorative unless given `alt`: it usually sits next to the name.
 * The artwork is never mirrored, also in right-to-left layouts.
 */
export function Mark({ size = 28, alt = "" }: { size?: number; alt?: string }) {
  return (
    <Box
      component="img"
      src={crab64}
      srcSet={`${crab64} 64w, ${crab128} 128w`}
      sizes={`${size}px`}
      alt={alt}
      width={size}
      height={size}
      draggable={false}
      sx={{ display: "block", flexShrink: 0 }}
    />
  );
}

/**
 * The product name as the logo sets it: "Rust" in navy and "Post" in orange,
 * in lighter tones of both on dark surfaces. Always left to right.
 */
export function Wordmark({ fontSize }: { fontSize: number }) {
  const dark = useTheme().palette.mode === "dark";
  const [first, second] = PRODUCT_NAME_PARTS;
  return (
    <Box
      component="span"
      dir="ltr"
      data-brand="wordmark"
      sx={{ fontWeight: 700, fontSize, letterSpacing: "-0.02em", lineHeight: 1.2, whiteSpace: "nowrap" }}
    >
      <Box component="span" sx={{ color: dark ? BRAND_NAVY_ON_DARK : BRAND_NAVY }}>
        {first}
      </Box>
      <Box component="span" sx={{ color: dark ? BRAND_ORANGE_ON_DARK : BRAND_ORANGE }}>
        {second}
      </Box>
    </Box>
  );
}

/**
 * The name mark: the symbol and the wordmark, with an optional product area
 * after it ("Admin"), which the caller translates. The symbol comes first in
 * reading order, so it is on the left in LTR and on the right in RTL.
 */
export function NameMark({ size = 28, hideText = false, suffix }: { size?: number; hideText?: boolean; suffix?: ReactNode }) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
      <Mark size={size} alt={hideText ? PRODUCT_NAME : ""} />
      {!hideText && <Wordmark fontSize={size * 0.68} />}
      {!hideText && suffix && (
        <Box
          component="span"
          sx={{ fontWeight: 500, fontSize: size * 0.68, lineHeight: 1.2, color: "text.secondary", whiteSpace: "nowrap" }}
        >
          {suffix}
        </Box>
      )}
    </Box>
  );
}

/**
 * The sign-in header. The full logo has an opaque white background, so it
 * only shows in the light theme (on a white card); the dark theme gets the
 * name mark instead.
 */
export function BrandLogo({ width = 300 }: { width?: number }) {
  const dark = useTheme().palette.mode === "dark";
  if (dark) return <NameMark size={40} />;
  return (
    <Box
      component="img"
      src={logo480}
      srcSet={`${logo480} 480w, ${logo960} 960w`}
      sizes={`${width}px`}
      alt={PRODUCT_NAME}
      width={width}
      height={Math.round(width / LOGO_RATIO)}
      draggable={false}
      sx={{ display: "block", maxWidth: "100%", height: "auto" }}
    />
  );
}
