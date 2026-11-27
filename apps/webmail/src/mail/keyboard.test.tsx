import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../test/renderApp.tsx";
import { shortcutFor } from "./shortcuts.ts";

afterEach(() => vi.unstubAllGlobals());

const selected = () => screen.getAllByRole("option").find((option) => option.getAttribute("aria-selected") === "true");

describe("keyboard navigation", () => {
  it("moves with j/k, toggles read with u and flag with s", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const list = await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    const options = await within(list).findAllByRole("option");
    expect(options.length).toBeGreaterThan(10);
    await waitFor(() => expect(selected()).toBeUndefined());

    await user.keyboard("j");
    await waitFor(() => expect(selected()).toBe(screen.getAllByRole("option")[0]));
    await user.keyboard("j");
    await waitFor(() => expect(selected()).toBe(screen.getAllByRole("option")[1]));
    await user.keyboard("k");
    await waitFor(() => expect(selected()).toBe(screen.getAllByRole("option")[0]));

    // The first inbox message is unread: opening it in the reading pane marks it read.
    const first = server.emails.find((email) => email.mailboxIds.Mi1n8x)!;
    await screen.findByRole("heading", { name: first.subject! });
    await waitFor(() => expect(server.emails.find((email) => email.id === first.id)?.keywords.$seen).toBe(true));

    await user.keyboard("u");
    await waitFor(() => expect(server.emails.find((email) => email.id === first.id)?.keywords.$seen).toBeUndefined());
    await waitFor(() => expect(selected()).toHaveAccessibleName(/^Unread/));

    const flaggedBefore = Boolean(first.keywords.$flagged);
    await user.keyboard("s");
    await waitFor(() =>
      expect(Boolean(server.emails.find((email) => email.id === first.id)?.keywords.$flagged)).toBe(!flaggedBefore),
    );
  });

  it("supports arrow keys in the focused list and opens with Enter when the pane is off", async () => {
    const user = userEvent.setup();
    localStorage.setItem("rustmail.settings", JSON.stringify({ readingPane: "off" }));
    renderApp({ signedIn: true });
    const list = await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await within(list).findAllByRole("option");
    act(() => list.focus());
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(list.getAttribute("aria-activedescendant")).toBe(screen.getAllByRole("option")[1]!.id);
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("article")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("article")).not.toBeInTheDocument());
  });

  it("opens the help dialog with ? and focuses search with /", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.keyboard("?");
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.keyboard("/");
    expect(screen.getByRole("searchbox")).toHaveFocus();
  });

  it("ignores letters typed into inputs and modified keys", () => {
    const input = document.createElement("input");
    expect(shortcutFor({ key: "j", ctrlKey: false, metaKey: false, altKey: false, target: input })).toBeNull();
    expect(shortcutFor({ key: "j", ctrlKey: true, metaKey: false, altKey: false, target: document.body })).toBeNull();
    expect(shortcutFor({ key: "j", ctrlKey: false, metaKey: false, altKey: false, target: document.body })).toBe("next");
    const button = document.createElement("button");
    expect(shortcutFor({ key: "Enter", ctrlKey: false, metaKey: false, altKey: false, target: button })).toBeNull();
  });
});
