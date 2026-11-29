import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../test/renderApp.tsx";
import { PSEUDO_RTL_LOCALE, initialLocale } from "./i18n.tsx";

afterEach(() => vi.unstubAllGlobals());

describe("locale", () => {
  it("switches language from the login page, persists it and sets lang/dir", async () => {
    const user = userEvent.setup();
    renderApp();
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("en");
    expect(document.documentElement.dir).toBe("ltr");

    await user.click(screen.getByRole("button", { name: /Language/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Español" }));
    expect(await screen.findByRole("heading", { name: "Iniciar sesión" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("es");
    expect(JSON.parse(localStorage.getItem("rustpost.settings") ?? "{}").locale).toBe("es");

    // The right-to-left pseudo-locale is for tests only: the menu never offers it.
    await user.click(screen.getByRole("button", { name: /Idioma/ }));
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    expect(items).toEqual(["English", "Español", "Pseudoidioma (pruebas)"]);
  });

  it("lays the page out right to left in the right-to-left pseudo-locale, in English", async () => {
    renderApp({ locale: PSEUDO_RTL_LOCALE });
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(document.documentElement.dir).toBe("rtl");
    expect(document.documentElement.lang).toBe("en-XB");
  });

  it("resolves the user choice first, then the browser languages, then English", () => {
    localStorage.setItem("rustpost.settings", JSON.stringify({ locale: PSEUDO_RTL_LOCALE }));
    vi.stubGlobal("navigator", { languages: ["es-MX", "en"] });
    return import("../settings/store.ts").then(({ reloadSettings }) => {
      reloadSettings();
      expect(initialLocale()).toBe(PSEUDO_RTL_LOCALE);
      localStorage.clear();
      reloadSettings();
      expect(initialLocale()).toBe("es");
      // A language without a catalog falls back to English, right-to-left or not.
      vi.stubGlobal("navigator", { languages: ["he-IL", "fa", "de"] });
      expect(initialLocale()).toBe("en");
    });
  });
});
