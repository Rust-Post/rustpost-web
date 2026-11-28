import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../test/renderApp.tsx";
import { m3Colors } from "../theme/m3.ts";
import { BRAND_SEED, PRODUCT_NAME } from "./brand.ts";

afterEach(() => vi.unstubAllGlobals());

const wordmark = () => document.querySelector<HTMLElement>('[data-brand="wordmark"]');

describe("brand", () => {
  it("shows the logo on the light sign-in card", async () => {
    renderApp();
    const logo = await screen.findByRole("img", { name: PRODUCT_NAME });
    expect(logo.getAttribute("src")).toMatch(/logo-480/);
    expect(logo.getAttribute("srcset")).toMatch(/logo-960[^,]* 960w/);
  });

  it("shows the symbol and the wordmark instead in the dark theme", async () => {
    localStorage.setItem("rustpost.settings", JSON.stringify({ theme: "dark" }));
    renderApp();
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: PRODUCT_NAME })).toBeNull();
    expect(wordmark()).toHaveTextContent(PRODUCT_NAME);
  });

  it("shows the name mark in the top bar", async () => {
    renderApp({ signedIn: true });
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    const header = document.querySelector("header")!;
    expect(header).toContainElement(wordmark());
    expect(header.querySelector("img")).toHaveAttribute("alt", "");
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

  it("scopes the manifest to the site root and names existing icons", () => {
    const manifest = JSON.parse(readFileSync(app("public/site.webmanifest"), "utf8")) as {
      name: string;
      start_url: string;
      scope: string;
      icons: { src: string; purpose: string }[];
    };
    expect(manifest).toMatchObject({ name: "RustPost", start_url: "/", scope: "/" });
    expect(manifest.icons.map((icon) => icon.purpose)).toEqual(["any", "any", "maskable", "maskable"]);
    for (const icon of manifest.icons) expect(existsSync(app(`public/${icon.src}`))).toBe(true);
  });
});
