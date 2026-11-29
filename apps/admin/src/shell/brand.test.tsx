import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { ThemeProvider } from "@mui/material/styles";
import {
  BRAND_NAVY,
  BRAND_NAVY_ON_DARK,
  BRAND_ORANGE,
  BRAND_ORANGE_ON_DARK,
  BRAND_SEED,
  BrandLogo,
  NameMark,
  PRODUCT_NAME,
  createAppTheme,
  m3Colors,
} from "@rustpost/ui";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEY } from "../settings.ts";
import { renderApp } from "../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

function withTheme(children: ReactNode, { dark = false, direction = "ltr" as "ltr" | "rtl" } = {}) {
  return render(
    <ThemeProvider theme={createAppTheme({ seed: BRAND_SEED, dark, density: "comfortable", direction })}>
      <div dir={direction}>{children}</div>
    </ThemeProvider>,
  );
}

function rgb(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

const wordmark = () => document.querySelector<HTMLElement>('[data-brand="wordmark"]')!;

describe("brand", () => {
  it("sets the wordmark in the logo's navy and orange in the light theme", () => {
    withTheme(<NameMark />);
    expect(wordmark()).toHaveTextContent(PRODUCT_NAME);
    const [rust, post] = [...wordmark().children] as HTMLElement[];
    expect(rust).toHaveTextContent("Rust");
    expect(rust).toHaveStyle({ color: rgb(BRAND_NAVY) });
    expect(post).toHaveTextContent("Post");
    expect(post).toHaveStyle({ color: rgb(BRAND_ORANGE) });
    // The symbol is decorative next to the visible name.
    expect(document.querySelector("img")).toHaveAttribute("alt", "");
  });

  it("uses lighter tones of both colours in the dark theme", () => {
    withTheme(<NameMark />, { dark: true });
    const [rust, post] = [...wordmark().children] as HTMLElement[];
    expect(rust).toHaveStyle({ color: rgb(BRAND_NAVY_ON_DARK) });
    expect(post).toHaveStyle({ color: rgb(BRAND_ORANGE_ON_DARK) });
  });

  it("names the symbol when the text is hidden", () => {
    withTheme(<NameMark hideText />);
    expect(screen.getByRole("img", { name: PRODUCT_NAME })).toBeInTheDocument();
    expect(wordmark()).toBeNull();
  });

  it("keeps the symbol first and the wordmark left to right in RTL", () => {
    withTheme(<NameMark suffix="Admin" />, { direction: "rtl" });
    const row = wordmark().parentElement!;
    expect(row.firstElementChild?.tagName).toBe("IMG");
    expect(wordmark()).toHaveAttribute("dir", "ltr");
    expect(row.lastElementChild).toHaveTextContent("Admin");
  });

  it("shows the full logo only in the light theme", () => {
    const { unmount } = withTheme(<BrandLogo />);
    const logo = screen.getByRole("img", { name: PRODUCT_NAME });
    expect(logo.getAttribute("src")).toMatch(/logo-480/);
    expect(logo.getAttribute("srcset")).toMatch(/logo-960[^,]* 960w/);
    unmount();

    withTheme(<BrandLogo />, { dark: true });
    expect(screen.queryByRole("img", { name: PRODUCT_NAME })).toBeNull();
    expect(wordmark()).toHaveTextContent(PRODUCT_NAME);
  });

  it("keeps the wordmark and the primary buttons readable (4.5:1)", () => {
    const light = m3Colors(BRAND_SEED, false);
    const dark = m3Colors(BRAND_SEED, true);
    const lightSurfaces = [light.surface, light.surfaceContainerLowest, light.surfaceContainerLow, light.surfaceContainer];
    const darkSurfaces = [
      dark.surface,
      dark.surfaceContainerLowest,
      dark.surfaceContainerLow,
      dark.surfaceContainer,
      dark.surfaceContainerHigh,
      dark.surfaceContainerHighest,
    ];
    for (const surface of lightSurfaces) {
      expect(contrast(BRAND_NAVY, surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(BRAND_ORANGE, surface)).toBeGreaterThanOrEqual(4.5);
    }
    for (const surface of darkSurfaces) {
      expect(contrast(BRAND_NAVY_ON_DARK, surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(BRAND_ORANGE_ON_DARK, surface)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(light.onPrimary, light.primary)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark.onPrimary, dark.primary)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("login and shell branding", () => {
  it("shows the logo on the light sign-in card and the name mark in the dark theme", async () => {
    const { unmount } = renderApp();
    const logo = await screen.findByRole("img", { name: PRODUCT_NAME });
    expect(logo.getAttribute("src")).toMatch(/logo-480/);
    unmount();

    localStorage.setItem(STORAGE_KEY, JSON.stringify({ theme: "dark" }));
    renderApp();
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: PRODUCT_NAME })).toBeNull();
    expect(wordmark()).toHaveTextContent(PRODUCT_NAME);
  });

  it("shows the name mark in the top bar", async () => {
    renderApp({ signedInAs: "admin@rustpost.test" });
    expect(await screen.findByRole("link", { name: "RustPost Admin: overview" })).toContainElement(wordmark());
  });
});

describe("index.html and the web manifest", () => {
  const app = (file: string) => path.join(import.meta.dirname, "..", "..", file);
  const html = readFileSync(app("index.html"), "utf8");

  it("links the icons and the manifest from public/", () => {
    for (const [rel, file] of [
      ["icon", "favicon.ico"],
      ["icon", "icon-32.png"],
      ["apple-touch-icon", "apple-touch-icon.png"],
      ["manifest", "site.webmanifest"],
    ] as const) {
      expect(html).toMatch(new RegExp(`<link rel="${rel}"[^>]* href="/${file.replace(".", "\\.")}"`));
      expect(existsSync(app(`public/${file}`))).toBe(true);
    }
  });

  it("sets the theme colour of each scheme to its page background", () => {
    expect(html).toContain(
      `<meta name="theme-color" media="(prefers-color-scheme: light)" content="${m3Colors(BRAND_SEED, false).surfaceContainer}" />`,
    );
    expect(html).toContain(
      `<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${m3Colors(BRAND_SEED, true).surfaceContainer}" />`,
    );
  });

  it("scopes the manifest to /admin/ and names existing icons", () => {
    const manifest = JSON.parse(readFileSync(app("public/site.webmanifest"), "utf8")) as {
      name: string;
      start_url: string;
      scope: string;
      icons: { src: string; purpose: string }[];
    };
    expect(manifest).toMatchObject({ name: "RustPost Admin", start_url: "/admin/", scope: "/admin/" });
    expect(manifest.icons.map((icon) => icon.purpose)).toEqual(["any", "any", "maskable", "maskable"]);
    for (const icon of manifest.icons) expect(existsSync(app(`public/${icon.src}`))).toBe(true);
  });
});
