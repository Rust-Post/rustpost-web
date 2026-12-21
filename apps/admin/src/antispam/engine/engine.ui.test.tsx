import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

const ADMIN = "admin@rustpost.test";
const saveBar = () => screen.findByRole("region", { name: "Unsaved content filter settings" });

describe("content filter: UI state follows the controller (review findings)", () => {
  it("UI-1: a number field shows the saved value again after Discard changes", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/antispam/content" });
    const links = await screen.findByRole("textbox", { name: "Links" });
    const before = (links as HTMLInputElement).value;
    await user.clear(links);
    await user.type(links, "abc");
    await user.click(within(await saveBar()).getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Unsaved content filter settings" })).not.toBeInTheDocument());
    // The controller holds no edit and nothing invalid: the field must show the saved value.
    expect(screen.getByRole("textbox", { name: "Links" })).toHaveValue(before);
  });

  it("UI-2: an analyzer multiplier keeps its typed text after switching sections", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/antispam/content" });
    const multiplier = (await screen.findAllByRole("textbox", { name: /^Multiplier of / }))[0]!;
    const name = multiplier.getAttribute("aria-label")!;
    await user.clear(multiplier);
    await user.type(multiplier, "1x");
    expect(multiplier).toHaveValue("1x");
    await user.click(screen.getByRole("tab", { name: "Rules" }));
    await user.click(await screen.findByRole("tab", { name: "Content filter" }));
    const again = await screen.findByRole("textbox", { name });
    // The controller still holds "1x" as invalid and blocks saving.
    expect(within(await saveBar()).getByText("Some fields don't hold a number yet. Fix them to save.")).toBeInTheDocument();
    expect(again).toHaveValue("1x");
  });

  it("saves the multiplier of the downloaded lists' analyzer", async () => {
    const { user, server } = renderApp({ signedInAs: ADMIN, path: "/antispam/content" });
    const multiplier = await screen.findByRole("textbox", { name: "Multiplier of Downloaded link lists" });
    await user.clear(multiplier);
    await user.paste("2");
    await user.click(within(await saveBar()).getByRole("button", { name: "Save changes" }));
    await screen.findByText(/Content filter settings saved/);
    expect(server.engine.document.analyzers["url-feeds"]?.multiplier).toBe(2);
  });

  it("UI-3: a failed reload after a conflict tells the administrator", async () => {
    let offline = false;
    const { user, server, requests } = renderApp({
      signedInAs: ADMIN,
      path: "/antispam/content",
      intercept: (url, init) => {
        if (offline && url.includes("/engine/settings") && (init.method ?? "GET") === "GET") throw new TypeError("Failed to fetch");
        return null;
      },
    });
    await user.click(await screen.findByRole("switch", { name: "Observe only" }));
    server.engine.saveAsSomeoneElse((document) => ({ ...document, quarantineDays: 7 }));
    await user.click(within(await saveBar()).getByRole("button", { name: "Save changes" }));
    const conflict = await screen.findByText("Someone else saved these settings meanwhile");
    offline = true;
    await user.click(within(conflict.closest<HTMLElement>("[role=alert]")!).getByRole("button", { name: "Reload and keep my changes" }));
    await waitFor(() => expect(requests().filter((r) => r === "GET /api/admin/antispam/engine/settings").length).toBe(2));
    expect(within(await saveBar()).getByText(/The settings could not be loaded again/)).toHaveTextContent("Can't reach the server");
  });

  it("UI-4: leaving the Antispam page inside the console keeps unsaved settings", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/antispam/content" });
    const links = await screen.findByRole("textbox", { name: "Links" });
    await user.clear(links);
    await user.type(links, "321");
    await saveBar();
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    await user.click(within(nav).getByRole("link", { name: "Domains" }));
    await screen.findByRole("heading", { name: "Domains", level: 1 });
    await user.click(within(nav).getByRole("link", { name: "Antispam" }));
    await user.click(await screen.findByRole("tab", { name: "Content filter" }));
    expect(await screen.findByRole("textbox", { name: "Links" })).toHaveValue("321");
    expect(within(await saveBar()).getByText("1 unsaved change in the content filter")).toBeInTheDocument();
  });

  it("UI-5: resetting a reputation does not leave the old counters on screen", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/antispam/reputation" });
    await user.type(await screen.findByRole("textbox", { name: "Sender" }), "bo@partner.test");
    await user.click(screen.getByRole("button", { name: "Look up" }));
    const result = await screen.findByRole("region", { name: "Reputation of bo@partner.test" });
    expect(within(result).getByRole("table", { name: "Reputation by organization" })).toHaveTextContent("Bad");
    // The administrator clears the field (to look up someone else next), then resets the shown sender.
    await user.clear(screen.getByRole("textbox", { name: "Sender" }));
    await user.click(within(result).getByRole("button", { name: "Reset reputation" }));
    const dialog = await screen.findByRole("dialog", { name: "Reset this sender's reputation?" });
    await user.click(within(dialog).getByRole("button", { name: "Reset" }));
    expect(await screen.findByText("Reputation of bo@partner.test reset (2 counters removed).")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // The counters were removed on the server; the "Bad" verdict must not stay on screen.
    expect(screen.queryByRole("table", { name: "Reputation by organization" })).not.toBeInTheDocument();
  });

  it("UI-6: the file chooser of Training is reachable with the keyboard", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/antispam/training" });
    const choose = await screen.findByRole("button", { name: "Choose a file" });
    const input = document.getElementById(choose.getAttribute("for")!)!;
    const clicked = vi.fn();
    input.addEventListener("click", clicked);
    choose.focus();
    expect(choose).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(clicked).toHaveBeenCalled();
  });

  it("switching an analyzer off and on again is no change", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/antispam/content" });
    const bayes = await screen.findByRole("switch", { name: "Run Bayesian classifier" });
    await user.click(bayes);
    await saveBar();
    await user.click(bayes);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Unsaved content filter settings" })).not.toBeInTheDocument());
  });
});
