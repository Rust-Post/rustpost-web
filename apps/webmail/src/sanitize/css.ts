/**
 * CSS from email, for `style` attributes and `<style>` elements. Removes
 * everything that can make the browser fetch something (remote `url()`,
 * `image-set()` strings, `@import`), rewrites `cid:` references, and strips
 * `<` so the text can never close its `<style>` element when serialized.
 */

export interface CssOptions {
  /** Maps a Content-ID (without angle brackets) to a safe URL, or undefined. */
  resolveCid: (cid: string) => string | undefined;
  /** Called once for every remote reference removed. */
  onBlocked?: () => void;
}

/** Undo CSS escapes (`\75 rl(` is `url(`), so filters see what the browser sees. */
function unescapeCss(css: string): string {
  return css.replace(/\\(?:([0-9a-fA-F]{1,6})[ \t\n\r\f]?|([\s\S]))/g, (_match, hex: string | undefined, char: string | undefined) => {
    if (hex) {
      const code = Number.parseInt(hex, 16);
      return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? "\ufffd" : String.fromCodePoint(code);
    }
    return char === "\n" ? "" : (char ?? "");
  });
}

const URL_FUNCTION = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]*))\s*\)/gi;
const SAFE_DATA_IMAGE = /^data:image\/(?:png|gif|jpe?g|webp|bmp|avif);/i;

export function stripCid(value: string): string {
  return value.replace(/^cid:/i, "").trim().replace(/^<|>$/g, "");
}

export function sanitizeCss(input: string, options: CssOptions): string {
  let css = unescapeCss(input)
    // Comments can hide tokens from the filters below.
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "")
    // Never valid in CSS, and the only way to end a <style> element.
    .replace(/</g, "")
    // Legacy script hooks (old IE, old Gecko).
    .replace(/expression\s*\(/gi, "invalid(")
    .replace(/-moz-binding|behavior\s*:/gi, "invalid:");

  css = css.replace(/@import[^;]*;?/gi, () => {
    options.onBlocked?.();
    return "";
  });
  // image-set() accepts bare strings as URLs.
  css = css.replace(/(?:-webkit-)?image-set\([^)]*\)?/gi, () => {
    options.onBlocked?.();
    return "none";
  });
  css = css.replace(URL_FUNCTION, (_match, double?: string, single?: string, bare?: string) => {
    const value = (double ?? single ?? bare ?? "").trim();
    if (/^cid:/i.test(value)) {
      const resolved = options.resolveCid(stripCid(value));
      if (resolved) return `url("${resolved}")`;
      return "none";
    }
    if (SAFE_DATA_IMAGE.test(value) && !/["'\\()\s]/.test(value)) return `url("${value}")`;
    options.onBlocked?.();
    return "none";
  });
  // Anything that still looks like a fetch is malformed on purpose: drop it all.
  if (/url\s*\((?!"(?:data:image\/|data:))|@import|image-set/i.test(css)) {
    options.onBlocked?.();
    return "";
  }
  return css;
}
