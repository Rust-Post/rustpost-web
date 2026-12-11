import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAILBOX } from "../test/mockClient.ts";
import { renderApp } from "../test/renderApp.tsx";

/** Commands act on the message on screen, however it got there. */

afterEach(() => vi.unstubAllGlobals());

const FIRST = "Revisión del contrato de hosting 2027";
const SECOND = "Lunch & learn";

async function inbox() {
  const list = await screen.findByRole("listbox", { name: /Messages in Inbox/ });
  await within(list).findAllByRole("option");
  return list;
}

describe("the open message", () => {
  it("is the one on screen after another was opened with a double click", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const list = await inbox();
    await user.dblClick(within(list).getByRole("option", { name: new RegExp(FIRST) }));
    await screen.findByRole("article", { name: FIRST });
    await user.click(within(list).getByRole("option", { name: new RegExp(SECOND) }));
    await screen.findByRole("article", { name: new RegExp(SECOND) });
    await user.keyboard("{Delete}");
    await screen.findByText("Message deleted");
    const trashed = server.emails.filter((email) => email.mailboxIds[MAILBOX.trash]).map((email) => email.subject);
    expect(trashed).toContainEqual(expect.stringContaining(SECOND));
    expect(trashed).not.toContain(FIRST);
  });

  it("follows the keyboard in a view of its own, and a click in the list does not open another", async () => {
    const user = userEvent.setup();
    localStorage.setItem("rustpost.settings", JSON.stringify({ readingPane: "off" }));
    const { server } = renderApp({ signedIn: true });
    const list = await inbox();
    act(() => list.focus());
    await user.keyboard("{ArrowDown}{Enter}");
    await screen.findByRole("article");
    const [, second] = server.emails.filter((email) => email.mailboxIds[MAILBOX.inbox]);
    await user.keyboard("j");
    await screen.findByRole("article", { name: second!.subject! });
    await user.keyboard("{Delete}");
    await screen.findByText("Message deleted");
    expect(server.emails.find((email) => email.id === second!.id)!.mailboxIds).toEqual({ [MAILBOX.trash]: true });

    // The next one took its place; after going back, a click only selects.
    await screen.findByRole("article");
    await user.keyboard("{Escape}");
    const again = await inbox();
    await user.click(within(again).getByRole("option", { name: new RegExp(SECOND) }));
    await waitFor(() => expect(within(again).getByRole("option", { name: new RegExp(SECOND) })).toHaveAttribute("aria-selected", "true"));
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("closes when its message is no longer selected, and a later click does not open it again", async () => {
    const user = userEvent.setup();
    localStorage.setItem("rustpost.settings", JSON.stringify({ readingPane: "off" }));
    renderApp({ signedIn: true });
    const list = await inbox();
    await user.dblClick(within(list).getByRole("option", { name: new RegExp(FIRST) }));
    await screen.findByRole("article", { name: FIRST });
    await user.type(screen.getByRole("searchbox"), "lunch");
    const results = await screen.findByRole("listbox", { name: /Messages in Inbox/ }, { timeout: 3000 });
    await user.click(await within(results).findByRole("option", { name: new RegExp(SECOND) }));
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});
