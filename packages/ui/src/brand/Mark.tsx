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
import { useBranding, useProductName, type BrandingImage } from "./branding.ts";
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
  const { icon, logo, logoDark } = useBranding();
  if (icon) {
    return (
      <Box
        component="img"
        src={icon.url}
        alt={alt}
        width={size}
        height={size}
        draggable={false}
        sx={{ display: "block", flexShrink: 0, objectFit: "contain" }}
      />
    );
  }
  // No RustPost symbol next to someone else's logo.
  if (!alt && (logo || logoDark)) return null;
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
  const { name } = useBranding();
  const [first, second] = PRODUCT_NAME_PARTS;
  if (name) {
    return (
      <Box
        component="span"
        dir="auto"
        data-brand="wordmark"
        sx={{
          fontWeight: 700,
          fontSize,
          letterSpacing: "-0.02em",
          lineHeight: 1.2,
          color: "text.primary",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {name}
      </Box>
    );
  }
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

/** The server's own logo for the current theme, and whether it needs a white plate to be seen. */
function useOwnLogo(): { image: BrandingImage; plate: boolean } | null {
  const dark = useTheme().palette.mode === "dark";
  const { logo, logoDark } = useBranding();
  const image = dark ? (logoDark ?? logo) : logo;
  return image && { image, plate: dark && !logoDark };
}

/**
 * The server's own logo, whole, in at most this box and never enlarged. In
 * the dark theme, a logo that is only for light backgrounds gets a white plate.
 */
function OwnLogo({ maxWidth, maxHeight }: { maxWidth: number; maxHeight: number }) {
  const own = useOwnLogo();
  const name = useProductName();
  if (!own) return null;
  const { image, plate } = own;
  const scale = Math.min(maxWidth / image.width, maxHeight / image.height, 1);
  return (
    <Box
      component="img"
      src={image.url}
      alt={name}
      width={Math.max(1, Math.round(image.width * scale))}
      height={Math.max(1, Math.round(image.height * scale))}
      draggable={false}
      sx={{
        display: "block",
        minWidth: 0,
        maxWidth: "100%",
        objectFit: "contain",
        ...(plate && { boxSizing: "content-box", backgroundColor: "#fff", borderRadius: 1, p: 0.5 }),
      }}
    />
  );
}

/**
 * The name mark: the symbol and the wordmark, with an optional product area
 * after it ("Admin"), which the caller translates. The symbol comes first in
 * reading order, so it is on the left in LTR and on the right in RTL.
 */
export function NameMark({ size = 28, hideText = false, suffix }: { size?: number; hideText?: boolean; suffix?: ReactNode }) {
  const own = useOwnLogo();
  const { icon } = useBranding();
  const name = useProductName();
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0, maxWidth: "100%" }}>
      {own && (!hideText || !icon) ? (
        <OwnLogo maxWidth={hideText ? 96 : 180} maxHeight={size * 1.2} />
      ) : (
        <>
          <Mark size={size} alt={hideText ? name : ""} />
          {!hideText && <Wordmark fontSize={size * 0.68} />}
        </>
      )}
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
  const { name, icon } = useBranding();
  const own = useOwnLogo();
  if (own) return <OwnLogo maxWidth={width} maxHeight={96} />;
  if (dark || name || icon) return <NameMark size={40} />;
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
