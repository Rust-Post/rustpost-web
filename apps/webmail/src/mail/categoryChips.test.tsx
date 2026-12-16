import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jmapCalls, renderApp } from "../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

type View = ReturnType<typeof renderApp>;

async function inbox() {
  const list = await screen.findByRole("listbox", { name: /Messages in Inbox/ });
  await within(list).findAllByRole("option");
  return list;
}

const Q3 = "Q3 report: numbers for the board";
const emailOf = (view: View, subject: string) => view.server.emails.find((email) => email.subject === subject)!;

/** Opens a message in the reading pane and waits until opening it marked it read. */
async function open(view: View, list: HTMLElement, subject: string) {
  const user = userEvent.setup();
  await user.click(within(list).getByRole("option", { name: new RegExp(subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }));
  const article = await screen.findByRole("article", { name: subject });
  await waitFor(() => expect(emailOf(view, subject).keywords.$seen).toBe(true));
  return { user, article };
}

describe("category chips", () => {
  it("shows a row's categories as chips and says them in its label", async () => {
    renderApp({ signedIn: true });
    const list = await inbox();
    const row = within(list).getByRole("option", { name: /Q3 report/ });
    expect(row).toHaveAccessibleName(expect.stringContaining(`${Q3}, Categories: Work, Finance,`));
    expect(within(row).getByText("Work")).toBeInTheDocument();
    expect(within(row).getByText("Finance")).toBeInTheDocument();
    const one = within(list).getByRole("option", { name: /Su extracto de noviembre/ });
    expect(one).toHaveAccessibleName(expect.stringContaining("Category: Finance"));
    const none = within(list).getByRole("option", { name: /Lunch & learn/ });
    expect(none).not.toHaveAccessibleName(expect.stringContaining("Categor"));
  });

  it("matches the keywords whatever their case, and leaves other keywords alone", async () => {
    const view = renderApp({ signedIn: true });
    view.server.mutateEmails((emails) =>
      emails.map((email) => (email.subject?.startsWith("Lunch & learn") ? { ...email, keywords: { ...email.keywords, "RP-Travel": true, "rp-DEVELOPMENT": true, "rp-travelling": true } } : email)),
    );
    const list = await inbox();
    const row = within(list).getByRole("option", { name: /Lunch & learn/ });
    expect(row).toHaveAccessibleName(expect.stringContaining("Categories: Travel, Development"));
    expect(row.querySelectorAll("[data-category]")).toHaveLength(2);
  });

  it("removes a category from the reader with Email/set on the exact keyword", async () => {
    const view = renderApp({ signedIn: true });
    const list = await inbox();
    const { user, article } = await open(view, list, Q3);
    const categories = within(article).getByRole("list", { name: "Categories" });
    expect(within(categories).getAllByRole("listitem")).toHaveLength(2);
    await user.click(within(categories).getByRole("button", { name: "Remove category Finance" }));
    await waitFor(() => expect(emailOf(view, Q3).keywords["rp-finance"]).toBeUndefined());
    expect(emailOf(view, Q3).keywords["rp-work"]).toBe(true);
    const set = jmapCalls(view.server).filter(([name, args]) => name === "Email/set" && args.update).at(-1)!;
    expect(set[1].update).toEqual({ [emailOf(view, Q3).id]: { "keywords/rp-finance": null } });
    expect(within(categories).queryByRole("button", { name: "Remove category Finance" })).toBeNull();
    expect(within(list).getByRole("option", { name: /Q3 report/ })).toHaveAccessibleName(expect.stringContaining("Category: Work,"));
    // The focus stays in the message, not lost with the button.
    expect(article).toHaveFocus();
  });

  it("puts the chip back when the server refuses the change", async () => {
    const view = renderApp({ signedIn: true });
    const list = await inbox();
    const { user, article } = await open(view, list, Q3);
    const real = view.fetchMock.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let refused = false;
    view.fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === "/jmap/api" && String(init?.body).includes("Email/set")) {
        await held;
        refused = true;
        return new Response(JSON.stringify({ status: 503, code: "server.unavailable" }), { status: 503, headers: { "Content-Type": "application/problem+json" } });
      }
      // After the refusal nothing answers: the chip must come back from the store's own revert, not from a reread.
      if (refused && String(input) === "/jmap/api") return new Promise<Response>(() => {});
      return real(input, init);
    });
    const categories = within(article).getByRole("list", { name: "Categories" });
    await user.click(within(categories).getByRole("button", { name: "Remove category Work" }));
    // Gone at once, before the server answers.
    await waitFor(() => expect(within(categories).queryByRole("button", { name: "Remove category Work" })).toBeNull());
    release();
    expect(await within(categories).findByRole("button", { name: "Remove category Work" })).toBeInTheDocument();
    expect(within(list).getByRole("option", { name: /Q3 report/ })).toHaveAccessibleName(expect.stringContaining("Categories: Work, Finance"));
    expect(emailOf(view, Q3).keywords["rp-work"]).toBe(true);
  });

  it("removes every case of the category the message has, in one change", async () => {
    const view = renderApp({ signedIn: true });
    view.server.mutateEmails((emails) => emails.map((email) => (email.subject === Q3 ? { ...email, keywords: { ...email.keywords, "RP-Work": true } } : email)));
    const list = await inbox();
    const { user, article } = await open(view, list, Q3);
    const categories = within(article).getByRole("list", { name: "Categories" });
    await user.click(within(categories).getByRole("button", { name: "Remove category Work" }));
    await waitFor(() => expect(within(categories).queryByRole("button", { name: "Remove category Work" })).toBeNull());
    const set = jmapCalls(view.server).filter(([name, args]) => name === "Email/set" && args.update).at(-1)!;
    expect(Object.values(set[1].update as Record<string, unknown>)[0]).toEqual({ "keywords/rp-work": null, "keywords/RP-Work": null });
  });
});
