import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../test/renderApp.tsx";
import { settingsHref, settingsLinkFromHash } from "./link.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("links to a settings page", () => {
  it("opens the mailbox with the page open, once", async () => {
    window.history.replaceState(null, "", settingsHref("connected-apps"));
    renderApp({ signedIn: true });
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(await within(dialog).findByRole("heading", { name: "Connected apps" })).toBeInTheDocument();
    expect(await within(dialog).findByRole("list", { name: "Apps with access to your mail" })).toBeInTheDocument();
    // Read once: a reload opens the mailbox alone.
    expect(window.location.hash).toBe("");
    expect(window.location.pathname).toBe("/");
  });

  it("reads only the links it makes", () => {
    expect(settingsHref("connected-apps")).toBe("/#settings/connected-apps");
    expect(settingsLinkFromHash("#settings/connected-apps")).toEqual({ page: "connected-apps", params: {} });
    for (const hash of ["", "#settings/", "#settings/../x", "#settings/a%2Fb", "#Settings/rules", "#other", "#settings/?account=A", "#settings/rules?a=1&a=2"]) {
      expect(settingsLinkFromHash(hash)).toBeNull();
    }
  });

  it("carries parameters to the page as strings", () => {
    const href = settingsHref("connected-apps", { account: "A7c2f9d1", address: "demo+x@rustpost.test" });
    expect(href).toBe("/#settings/connected-apps?account=A7c2f9d1&address=demo%2Bx%40rustpost.test");
    expect(settingsLinkFromHash(href.slice(1))).toEqual({ page: "connected-apps", params: { account: "A7c2f9d1", address: "demo+x@rustpost.test" } });
    const odd = settingsLinkFromHash("#settings/rules?__proto__=x");
    expect(Object.keys(odd?.params ?? {})).toEqual(["__proto__"]);
  });
});
