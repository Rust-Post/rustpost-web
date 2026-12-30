import { createContext, use, useSyncExternalStore } from "react";
import { m3Colors } from "../theme/m3.ts";
import { BRAND_SEED, PRODUCT_NAME } from "./brand.ts";

/**
 * The look an administrator gave this server (server docs/branding.md).
 * The server writes it into `index.html`, so the first paint already has it.
 * What is null is RustPost's own.
 */
export interface BrandingImage {
  url: string;
  width: number;
  height: number;
}

export interface Branding {
  name: string | null;
  /** `#rrggbb`: the palette's seed. */
  primaryColor: string | null;
  /** `#rrggbb`: the seed of the secondary colours. */
  accentColor: string | null;
  logo: BrandingImage | null;
  logoDark: BrandingImage | null;
  icon: BrandingImage | null;
}

export const DEFAULT_BRANDING: Branding = {
  name: null,
  primaryColor: null,
  accentColor: null,
  logo: null,
  logoDark: null,
  icon: null,
};

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const META = 'meta[name="rustpost-branding"]';

const color = (value: unknown) => (typeof value === "string" && HEX_COLOR.test(value) ? value.toLowerCase() : null);

function image(value: unknown): BrandingImage | null {
  if (!value || typeof value !== "object") return null;
  const { url, width, height } = value as Record<string, unknown>;
  // Only this server's own images: the sign-in page must not load others.
  if (typeof url !== "string" || !url.startsWith("/api/branding/")) return null;
  if (typeof width !== "number" || typeof height !== "number" || !(width > 0) || !(height > 0)) return null;
  return { url, width, height };
}

/** Takes what is valid of a branding document and leaves the rest at RustPost's own. */
export function parseBranding(value: unknown): Branding {
  if (!value || typeof value !== "object") return DEFAULT_BRANDING;
  const raw = value as Record<string, unknown>;
  return {
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : null,
    primaryColor: color(raw.primaryColor),
    accentColor: color(raw.accentColor),
    logo: image(raw.logo),
    logoDark: image(raw.logoDark),
    icon: image(raw.icon),
  };
}

function readPage(): Branding {
  if (typeof document === "undefined") return DEFAULT_BRANDING;
  const content = document.querySelector(META)?.getAttribute("content");
  if (!content) return DEFAULT_BRANDING;
  try {
    return parseBranding(JSON.parse(content));
  } catch {
    return DEFAULT_BRANDING;
  }
}

/** The page's own title, icons and theme colours, to go back to. */
const originals = new WeakMap<Element, string>();

function original(element: Element, attribute: string): string {
  const known = originals.get(element) ?? element.getAttribute(attribute) ?? "";
  originals.set(element, known);
  return known;
}

let pageTitle: string | null = null;

/** The parts of the look outside React: the tab's title and icon, and the browser's own colour. */
function paintPage(branding: Branding): void {
  if (typeof document === "undefined") return;
  pageTitle ??= document.title;
  document.title = branding.name ? pageTitle.replace(PRODUCT_NAME, () => branding.name!) : pageTitle;
  for (const link of document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')) {
    // Recorded even when it is not used now: it is gone once overwritten.
    const own = original(link, "href");
    link.setAttribute("href", branding.icon?.url ?? own);
  }
  const seed = branding.primaryColor ?? BRAND_SEED;
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    const dark = (meta.getAttribute("media") ?? "").includes("dark");
    meta.setAttribute("content", m3Colors(seed, dark, branding.accentColor).surfaceContainer);
  }
}

let current: Branding | null = null;
const listeners = new Set<() => void>();

/** The branding in force, read from the page the first time. */
export function getBranding(): Branding {
  if (current === null) {
    current = readPage();
    paintPage(current);
  }
  return current;
}

/** Changes the look of the open page, after the server stored a new one. */
export function setBranding(branding: Branding): void {
  current = branding;
  paintPage(branding);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Shows a part of the page with another branding: the console's preview. */
export const BrandingPreview = createContext<Branding | null>(null);

export function useBranding(): Branding {
  const stored = useSyncExternalStore(subscribe, getBranding, getBranding);
  return use(BrandingPreview) ?? stored;
}

/** The name to call the product by. */
export function useProductName(): string {
  return useBranding().name ?? PRODUCT_NAME;
}
