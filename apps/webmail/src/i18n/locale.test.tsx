import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../test/renderApp.tsx";
import { initialLocale } from "./i18n.tsx";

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

    await user.click(screen.getByRole("button", { name: /Idioma/ }));
    await user.click(await screen.findByRole("menuitem", { name: "العربية" }));
    await waitFor(() => expect(document.documentElement.dir).toBe("rtl"));
    expect(document.documentElement.lang).toBe("ar");
    expect(await screen.findByRole("heading", { name: "تسجيل الدخول" })).toBeInTheDocument();
  });

  it("resolves the user choice first, then the browser languages", () => {
    localStorage.setItem("rustpost.settings", JSON.stringify({ locale: "ar" }));
    vi.stubGlobal("navigator", { languages: ["es-MX", "en"] });
    return import("../settings/store.ts").then(({ reloadSettings }) => {
      reloadSettings();
      expect(initialLocale()).toBe("ar");
      localStorage.clear();
      reloadSettings();
      expect(initialLocale()).toBe("es");
    });
  });
});
