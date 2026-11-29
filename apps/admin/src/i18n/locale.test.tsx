import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../test/renderApp.tsx";
import { PSEUDO_RTL_LOCALE, initialLocale } from "./i18n.tsx";

afterEach(() => vi.unstubAllGlobals());

describe("locale", () => {
  it("switches language from the login page, persists it and sets lang and dir", async () => {
    const { user } = renderApp();
    expect(await screen.findByRole("heading", { name: "Sign in to the admin console" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("en");
    expect(document.documentElement.dir).toBe("ltr");

    await user.click(screen.getByRole("button", { name: /Language/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Español" }));
    expect(await screen.findByRole("heading", { name: "Inicia sesión en la consola de administración" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("es");
    expect(JSON.parse(localStorage.getItem("rustpost.admin.settings") ?? "{}").locale).toBe("es");

    // The right-to-left pseudo-locale is for tests only: the menu never offers it.
    await user.click(screen.getByRole("button", { name: /Idioma/ }));
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    expect(items).toEqual(["English", "Español", "Pseudoidioma (pruebas)"]);
  });

  it("formats numbers for the language", async () => {
    renderApp({ signedInAs: "admin@rustpost.test", locale: "es" });
    expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
    expect(await screen.findByText("192.707")).toBeInTheDocument();
    expect(within(screen.getByRole("navigation")).getByRole("link", { name: "Usuarios" })).toBeInTheDocument();
  });

  it("lays the console out right to left in the right-to-left pseudo-locale", async () => {
    renderApp({ signedInAs: "admin@rustpost.test", locale: PSEUDO_RTL_LOCALE, path: "/users" });
    await waitFor(() => expect(document.documentElement.dir).toBe("rtl"));
    expect(document.documentElement.lang).toBe("en-XB");
    // English text, with numbers formatted as in English.
    expect(await screen.findByRole("heading", { name: "Users" })).toBeInTheDocument();
    expect(await screen.findByText("1–25 of 40")).toBeInTheDocument();
    // The pager's arrows follow the reading direction.
    const next = await screen.findByRole("button", { name: "Next page" });
    expect(next.querySelector('[data-testid="ChevronLeftIcon"], [data-testid="KeyboardArrowLeftIcon"], [data-testid="NavigateBeforeIcon"]')).not.toBeNull();
  });

  it("resolves the user choice first, then the browser languages, then English", async () => {
    localStorage.setItem("rustpost.admin.settings", JSON.stringify({ locale: PSEUDO_RTL_LOCALE }));
    vi.stubGlobal("navigator", { languages: ["es-MX", "en"] });
    const { reloadSettings } = await import("../settings.ts");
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
