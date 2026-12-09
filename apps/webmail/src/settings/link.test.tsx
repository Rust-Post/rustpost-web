import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../test/renderApp.tsx";
import { settingsHref, settingsLinkFromHash } from "./link.ts";
import { linkedParams } from "./pages.ts";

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

  it("gives a page only the params its fromLink accepts, and none to a page without one", () => {
    expect(linkedParams("connected-apps", { account: "A7c2f9d1", address: "demo@rustpost.test", draft: "1" })).toEqual({
      account: "A7c2f9d1",
      address: "demo@rustpost.test",
    });
    expect(linkedParams("connected-apps", { draft: "1" })).toBeUndefined();
    // The rules page reads `draft` as a rule object, and the encryption page `section` as one of its own.
    expect(linkedParams("rules", { draft: "1" })).toBeUndefined();
    expect(linkedParams("encryption", { section: "anything" })).toBeUndefined();
    expect(linkedParams("no-such-page", { a: "1" })).toBeUndefined();
  });

  it.each([
    ["#settings/rules?draft=1", "Rules run on the server when mail arrives, also when the webmail is closed."],
    ["#settings/rules?draft=%7B%22conditions%22%3A1%7D", "Rules run on the server when mail arrives, also when the webmail is closed."],
    ["#settings/encryption?section=nonsense", "My OpenPGP keys"],
  ])("opens the page as from the menu when a link gives it params it does not accept (%s)", async (hash, content) => {
    window.history.replaceState(null, "", `/${hash}`);
    renderApp({ signedIn: true });
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    // The page itself rendered: a param it read as its own would have thrown and emptied the app.
    expect(await within(dialog).findByText(content)).toBeInTheDocument();
    // The rules page opens no editor for a draft it was not given.
    expect(screen.queryByLabelText("Field")).not.toBeInTheDocument();
  });
});
