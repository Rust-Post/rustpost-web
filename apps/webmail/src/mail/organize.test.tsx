import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAILBOX } from "../test/mockClient.ts";
import { jmapCalls, renderApp } from "../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

async function inbox() {
  const list = await screen.findByRole("listbox", { name: /Messages in Inbox/ });
  await within(list).findAllByRole("option");
  return list;
}

const option = (name: RegExp) => screen.getByRole("option", { name });
const where = (server: ReturnType<typeof renderApp>["server"], subject: string) =>
  server.emails.find((email) => email.subject === subject)?.mailboxIds;

/** A DataTransfer good enough for HTML5 drag and drop in jsdom. */
function dataTransfer() {
  const data = new Map<string, string>();
  return {
    data,
    effectAllowed: "all",
    dropEffect: "none",
    get types() {
      return [...data.keys()];
    },
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
    setDragImage: () => {},
    files: [] as unknown as FileList,
  };
}

describe("organizing messages", () => {
  it("deletes to Deleted with the Delete key and undoes the move", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await inbox();
    await user.click(option(/Lunch & learn/));
    await user.keyboard("{Delete}");
    expect(await screen.findByText("Message deleted")).toBeInTheDocument();
    await waitFor(() => expect(where(server, "Lunch & learn: property-based testing")).toEqual({ [MAILBOX.trash]: true }));
    expect(screen.queryByRole("option", { name: /Lunch & learn/ })).not.toBeInTheDocument();
    // The next message is selected, as in a desktop mail client.
    expect(screen.getAllByRole("option").find((row) => row.getAttribute("aria-selected") === "true")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(where(server, "Lunch & learn: property-based testing")).toEqual({ [MAILBOX.inbox]: true }));
    expect(await screen.findByRole("option", { name: /Lunch & learn/ })).toBeInTheDocument();
    const move = jmapCalls(server).find(([name, args]) => name === "Email/set" && args.update)!;
    expect(Object.values(move[1].update as Record<string, unknown>)[0]).toEqual({ [`mailboxIds/${MAILBOX.inbox}`]: null, [`mailboxIds/${MAILBOX.trash}`]: true });
  });

  it("deletes permanently inside Deleted, only after confirmation", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await inbox();
    await user.click(screen.getByRole("treeitem", { name: /^Deleted/ }));
    await screen.findByRole("listbox", { name: /Messages in Deleted/ });
    await user.click(await screen.findByRole("option", { name: /CI failed on main/ }));
    await user.keyboard("#");
    const dialog = await screen.findByRole("dialog", { name: "Delete this message permanently?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(server.emails.some((email) => email.subject?.includes("CI failed"))).toBe(true);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.keyboard("{Delete}");
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(server.emails.some((email) => email.subject?.includes("CI failed"))).toBe(false));
    expect(jmapCalls(server).some(([name, args]) => name === "Email/set" && Array.isArray(args.destroy))).toBe(true);
    expect(await screen.findByText("Message permanently deleted")).toBeInTheDocument();
  });

  it("selects with ctrl and shift click, archives in bulk and marks read in bulk", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await inbox();
    const rows = screen.getAllByRole("option");
    await user.click(rows[0]!);
    await user.keyboard("{Shift>}");
    await user.click(rows[2]!);
    await user.keyboard("{/Shift}");
    await user.keyboard("{Control>}");
    await user.click(rows[4]!);
    await user.keyboard("{/Control}");
    expect(await screen.findByText("4 selected")).toBeInTheDocument();
    expect(screen.getByText("4 messages selected")).toBeInTheDocument();
    const subjects = [0, 1, 2, 4].map((index) => rows[index]!.getAttribute("data-email-id"));

    await user.click(screen.getByRole("button", { name: "Mark as read" }));
    await waitFor(() => expect(subjects.every((id) => server.emails.find((email) => email.id === id)?.keywords.$seen)).toBe(true));

    await user.keyboard("e");
    expect(await screen.findByText("4 messages archived")).toBeInTheDocument();
    await waitFor(() => expect(subjects.every((id) => server.emails.find((email) => email.id === id)?.mailboxIds[MAILBOX.archive])).toBe(true));
    // One request for the whole selection.
    const archive = jmapCalls(server).filter(([name, args]) => name === "Email/set" && args.update).at(-1)!;
    expect(Object.keys(archive[1].update as object)).toHaveLength(4);
  });

  it("selects everything in the view with the header checkbox and Ctrl+A", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    const list = await inbox();
    act(() => list.focus());
    await user.keyboard("{Control>}a{/Control}");
    const count = screen.getAllByRole("option").length;
    expect(await screen.findByText(`${count} selected`)).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Select all messages in this view" }));
    await waitFor(() => expect(screen.queryByText(/selected$/)).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Select messages" }));
    expect(screen.getAllByRole("checkbox", { name: /^Select message from/ }).length).toBe(count);
  });

  it("marks as junk with the keyword and moves back with Not junk", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await inbox();
    await user.click(option(/Holiday calendar/));
    await user.click(screen.getByRole("button", { name: "Junk" }));
    await waitFor(() => expect(server.emails.find((email) => email.subject === "Holiday calendar for 2027")?.keywords.$junk).toBe(true));
    expect(where(server, "Holiday calendar for 2027")).toEqual({ [MAILBOX.junk]: true });
    await user.click(screen.getByRole("treeitem", { name: /^Junk/ }));
    await user.click(await screen.findByRole("option", { name: /Holiday calendar/ }));
    await user.click(screen.getByRole("button", { name: "Not junk" }));
    await waitFor(() => expect(where(server, "Holiday calendar for 2027")).toEqual({ [MAILBOX.inbox]: true }));
    const email = server.emails.find((candidate) => candidate.subject === "Holiday calendar for 2027")!;
    expect(email.keywords.$notjunk).toBe(true);
    expect(email.keywords.$junk).toBeUndefined();
  });

  it("moves with the Move dialog and folder search (v)", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await inbox();
    await user.click(option(/Benchmarks for the new blob store/));
    await user.keyboard("v");
    const dialog = await screen.findByRole("dialog", { name: "Move message to" });
    // The open folder cannot be picked.
    expect(within(dialog).getByRole("option", { name: /Inbox/ })).toHaveAttribute("aria-disabled", "true");
    await user.type(within(dialog).getByRole("combobox", { name: "Search folders" }), "client");
    expect(within(dialog).getAllByRole("option")).toHaveLength(1);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(where(server, "Benchmarks for the new blob store")).toEqual({ [MAILBOX.clients]: true }));
    expect(await screen.findByText("Message moved to Clientes")).toBeInTheDocument();
  });

  it("opens the context menu with Shift+F10 and the right button", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const list = await inbox();
    await user.click(option(/Holiday calendar/));
    act(() => list.focus());
    await user.keyboard("{Shift>}{F10}{/Shift}");
    const menu = await screen.findByRole("menu", { name: "Message actions" });
    expect(within(menu).getByRole("menuitem", { name: /Reply all/ })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    fireEvent.contextMenu(option(/Lunch & learn/), { clientX: 200, clientY: 300 });
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: /^Flag/ }));
    await waitFor(() => expect(server.emails.find((email) => email.subject?.startsWith("Lunch & learn"))?.keywords.$flagged).toBe(true));
  });

  it("moves messages by dragging them onto a folder", async () => {
    const { server } = renderApp({ signedIn: true });
    await inbox();
    const transfer = dataTransfer();
    fireEvent.dragStart(option(/Lunch & learn/), { dataTransfer: transfer });
    const target = screen.getByRole("treeitem", { name: /^Receipts/ });
    fireEvent.dragOver(target, { dataTransfer: transfer });
    fireEvent.drop(target, { dataTransfer: transfer });
    await waitFor(() => expect(where(server, "Lunch & learn: property-based testing")).toEqual({ [MAILBOX.receipts]: true }));
    expect(await screen.findByText("Message moved to Receipts")).toBeInTheDocument();
  });

  it("lists every new shortcut in the ? dialog", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    await inbox();
    await user.keyboard("?");
    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    for (const text of ["Archive", "Move to a folder", "Mark as unread", "Reply all", "Select all messages in this view", "Open the actions menu"]) {
      expect(within(dialog).getByText(text)).toBeInTheDocument();
    }
    expect(within(dialog).getByText("Shift+U")).toBeInTheDocument();
  });
});
