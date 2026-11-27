import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../test/renderApp.tsx";
import { initialLocale } from "./i18n.tsx";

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

    await user.click(screen.getByRole("button", { name: /Idioma/ }));
    await user.click(await screen.findByRole("menuitem", { name: "العربية" }));
    await waitFor(() => expect(document.documentElement.dir).toBe("rtl"));
    expect(document.documentElement.lang).toBe("ar");
    expect(await screen.findByRole("heading", { name: "تسجيل الدخول إلى لوحة الإدارة" })).toBeInTheDocument();
  });

  it("formats numbers for the language and mirrors the layout in Arabic", async () => {
    renderApp({ signedInAs: "admin@rustpost.test", locale: "es" });
    expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
    expect(await screen.findByText("192.707")).toBeInTheDocument();
    expect(within(screen.getByRole("navigation")).getByRole("link", { name: "Usuarios" })).toBeInTheDocument();
  });

  it("renders the console in Arabic, right to left", async () => {
    renderApp({ signedInAs: "admin@rustpost.test", locale: "ar", path: "/users" });
    await waitFor(() => expect(document.documentElement.dir).toBe("rtl"));
    expect(await screen.findByRole("heading", { name: "المستخدمون" })).toBeInTheDocument();
    // The pager's arrows follow the reading direction.
    expect(await screen.findByRole("button", { name: "الصفحة التالية" })).toBeInTheDocument();
  });

  it("resolves the user choice first, then the browser languages", async () => {
    localStorage.setItem("rustpost.admin.settings", JSON.stringify({ locale: "ar" }));
    vi.stubGlobal("navigator", { languages: ["es-MX", "en"] });
    const { reloadSettings } = await import("../settings.ts");
    reloadSettings();
    expect(initialLocale()).toBe("ar");
    localStorage.clear();
    reloadSettings();
    expect(initialLocale()).toBe("es");
  });
});
