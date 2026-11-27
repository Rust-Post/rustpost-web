import DOMPurify, { type Config, type UponSanitizeAttributeHookEvent, type UponSanitizeElementHookEvent } from "dompurify";
import { sanitizeCss, stripCid } from "./css.ts";

export interface SanitizeOptions {
  /** The page's CSP nonce, given to `<style>` elements so email CSS applies. */
  nonce?: string;
  /** Maps a Content-ID (no angle brackets) to the URL of that inline part. */
  resolveCid?: (cid: string) => string | undefined;
}

export interface SanitizedHtml {
  html: string;
  /** Remote images and CSS fetches that were removed. */
  blockedRemote: number;
  /** Content-IDs the HTML actually displays, so they are not listed as attachments. */
  usedCids: Set<string>;
}

/**
 * Shown instead of a remote image: a light frame with a small picture glyph.
 * The SVG has no size of its own, so it fills whatever box the email gives
 * the image without scaling the glyph.
 */
export const BLOCKED_IMAGE_PLACEHOLDER =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">' +
      '<rect width="100%" height="100%" fill="#f3f1f0"/>' +
      '<svg x="50%" y="50%" overflow="visible"><g transform="translate(-12 -10)">' +
      '<rect x="0.75" y="0.75" width="22.5" height="18.5" rx="3" fill="none" stroke="#b3aba7" stroke-width="1.5"/>' +
      '<path d="M4 16l5-6 4 4.5 2.5-2.5 4.5 4z" fill="#b3aba7"/><circle cx="16" cy="6" r="2" fill="#b3aba7"/>' +
      "</g></svg></svg>",
  );

/** Size for blocked images that do not say how big they are. */
const PLACEHOLDER_SIZE = { width: "48", height: "36" };

function isRemoteImageSource(value: string | null): boolean {
  const trimmed = (value ?? "").trim();
  return trimmed !== "" && !/^cid:/i.test(trimmed) && !/^data:image\/(?:png|gif|jpe?g|webp|bmp|avif);/i.test(trimmed);
}

const FORBID_TAGS = [
  // Scripts and plugins.
  "script", "noscript", "object", "embed", "applet", "template",
  // Other documents and navigation.
  "iframe", "frame", "frameset", "portal", "base", "meta", "link", "title",
  // Forms: phishing and form submission.
  "form", "input", "button", "select", "option", "optgroup", "textarea", "datalist", "output", "fieldset", "legend",
  // Foreign content is where most mutation XSS lives.
  "svg", "math",
  // Media that fetches by itself.
  "audio", "video", "source", "track", "picture",
  "dialog",
];

const FORBID_ATTR = [
  "srcset", "ping", "formaction", "action", "srcdoc", "poster", "background", "lowsrc", "dynsrc",
  "xlink:href", "autofocus", "contenteditable", "popover", "is",
];

const CONFIG: Config = {
  USE_PROFILES: { html: true },
  FORBID_TAGS,
  FORBID_ATTR,
  ADD_ATTR: ["target"],
  // Email often starts with <style> in <head>: parse everything as body.
  FORCE_BODY: true,
  WHOLE_DOCUMENT: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
  // DOMPurify's default minus rarely used schemes. The last two branches
  // accept values without a scheme, which DOMPurify also checks this way.
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|cid):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
};

/**
 * Sanitizes the HTML of an email. All rewrites happen inside DOMPurify hooks,
 * on the parsed tree, so nothing is changed after sanitizing:
 * - links open in a new browsing context without opener or referrer;
 * - `cid:` images point at the matching inline part;
 * - remote images become a placeholder (counted in `blockedRemote`);
 * - remote URLs in CSS are removed; `<style>` gets the CSP nonce.
 */
export function sanitizeEmailHtml(dirty: string, options: SanitizeOptions = {}): SanitizedHtml {
  const purify = DOMPurify(window);
  let blockedRemote = 0;
  const usedCids = new Set<string>();
  const resolveCid = (cid: string) => {
    const url = options.resolveCid?.(cid);
    if (url) usedCids.add(cid.toLowerCase());
    return url;
  };
  const cssOptions = { resolveCid, onBlocked: () => void blockedRemote++ };

  purify.addHook("uponSanitizeElement", (node: Node, data: UponSanitizeElementHookEvent) => {
    if (!(node instanceof Element)) return;
    if (data.tagName === "style") {
      node.textContent = sanitizeCss(node.textContent ?? "", cssOptions);
      if (options.nonce) node.setAttribute("nonce", options.nonce);
    } else if (data.tagName === "img" && isRemoteImageSource(node.getAttribute("src"))) {
      if (!node.hasAttribute("width") && !node.hasAttribute("height")) {
        node.setAttribute("width", PLACEHOLDER_SIZE.width);
        node.setAttribute("height", PLACEHOLDER_SIZE.height);
      }
    } else if (data.tagName === "a" || data.tagName === "area") {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
    }
  });

  purify.addHook("uponSanitizeAttribute", (node: Element, data: UponSanitizeAttributeHookEvent) => {
    const tag = node.nodeName.toLowerCase();
    const value = data.attrValue;
    switch (data.attrName) {
      case "nonce":
        if (tag === "style" && options.nonce && value === options.nonce) {
          data.forceKeepAttr = true;
        } else {
          data.keepAttr = false;
        }
        return;
      case "style":
        data.attrValue = sanitizeCss(value, cssOptions);
        if (!data.attrValue.trim()) data.keepAttr = false;
        return;
      case "target":
        if (tag === "a" || tag === "area") data.attrValue = "_blank";
        else data.keepAttr = false;
        return;
      case "rel":
        if (tag === "a" || tag === "area") data.attrValue = "noopener noreferrer";
        return;
      case "href":
        if (/^\s*cid:/i.test(value)) data.keepAttr = false;
        return;
      case "background":
        if (!/^\s*cid:/i.test(value) && value.trim()) blockedRemote++;
        data.keepAttr = false;
        return;
      case "src": {
        if (tag !== "img") {
          data.keepAttr = false;
          return;
        }
        const trimmed = value.trim();
        if (/^cid:/i.test(trimmed)) {
          data.attrValue = resolveCid(stripCid(trimmed)) ?? BLOCKED_IMAGE_PLACEHOLDER;
        } else if (/^data:image\/(?:png|gif|jpe?g|webp|bmp|avif);/i.test(trimmed)) {
          data.attrValue = trimmed;
        } else {
          // Remote (or relative) images would tell the sender that, when and
          // where the message was read.
          if (trimmed) blockedRemote++;
          data.attrValue = BLOCKED_IMAGE_PLACEHOLDER;
        }
        return;
      }
    }
  });

  const html = purify.sanitize(dirty, { ...CONFIG, RETURN_DOM: false, RETURN_DOM_FRAGMENT: false }) as string;
  purify.removeAllHooks();
  return { html, blockedRemote, usedCids };
}

/** Plain text as HTML-safe text (for the few places that need a string). */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * The document for the sandboxed iframe: our own head (a meta CSP that only
 * allows inline data images and our nonce'd styles, on top of the inherited
 * page policy) around the already-sanitized body.
 */
export function emailDocument(sanitizedBody: string, options: { nonce?: string; dir?: "ltr" | "rtl" } = {}): string {
  const nonceAttr = options.nonce ? ` nonce="${escapeHtml(options.nonce)}"` : "";
  const styleSource = options.nonce ? `'nonce-${options.nonce}'` : "'unsafe-inline'";
  const policy = [
    "default-src 'none'",
    "img-src data:",
    `style-src ${styleSource}`,
    "style-src-attr 'unsafe-inline'",
    "font-src data:",
  ].join("; ");
  return (
    "<!doctype html><html><head><meta charset=\"utf-8\">" +
    `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(policy)}">` +
    '<meta name="color-scheme" content="light">' +
    `<style${nonceAttr}>${BASE_CSS}</style>` +
    `</head><body dir="auto">${sanitizedBody}</body></html>`
  );
}

const BASE_CSS =
  "html{background:#fff;color:#1b1c1d}" +
  "body{margin:0;padding:20px 24px;font:14px/1.55 Inter,Roboto,'Noto Sans','Noto Sans Arabic',-apple-system,'Helvetica Neue',Arial,sans-serif;overflow-wrap:anywhere}" +
  "img{max-width:100%;height:auto}" +
  "table{max-width:100%}" +
  "pre{white-space:pre-wrap}" +
  "a{color:#8f3a1e}" +
  "blockquote{margin:0 0 0 .5em;padding-inline-start:.75em;border-inline-start:3px solid #d9c2b8;color:#53433d}";
