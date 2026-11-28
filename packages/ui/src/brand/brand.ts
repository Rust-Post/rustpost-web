// Product name: a proper noun, never translated. The wordmark sets its two
// halves in different colours, so the name is built from them.
const NAME_FIRST = "Rust";
const NAME_SECOND = "Post";
export const PRODUCT_NAME_PARTS = [NAME_FIRST, NAME_SECOND] as const;
export const PRODUCT_NAME = PRODUCT_NAME_PARTS.join("");

/** The logo's orange ("Post" in the wordmark), sampled from the artwork. */
export const BRAND_ORANGE = "#ba4403";
/** The logo's navy ("Rust" in the wordmark). */
export const BRAND_NAVY = "#111d30";
/**
 * Wordmark colours on dark surfaces: the same hues at HCT tone 65 (orange)
 * and 85 (navy), at least 5.3:1 and 9.7:1 against every dark surface role.
 */
export const BRAND_ORANGE_ON_DARK = "#fe7538";
export const BRAND_NAVY_ON_DARK = "#c9d5ef";

/** Seed of the tonal palette: the logo's orange. */
export const BRAND_SEED = BRAND_ORANGE;
