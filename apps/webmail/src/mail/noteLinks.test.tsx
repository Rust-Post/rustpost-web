import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAILBOX } from "../test/mockClient.ts";
import { jmapCalls, renderApp } from "../test/renderApp.tsx";
import { folders } from "../test/shell.ts";

/** Following links between notes and messages, and what commands do with notes. */

afterEach(() => vi.unstubAllGlobals());

const HOSTING = "Revisión del contrato de hosting 2027";
const BRIEF = "Contract review with Lucía, Thursday 10:00";
type User = ReturnType<typeof userEvent.setup>;
type Server = ReturnType<typeof renderApp>["server"];

const listOf = (folder: string) => screen.findByRole("listbox", { name: `Messages in ${folder}` });
const row = async (list: HTMLElement, name: RegExp) => within(list).findByRole("option", { name });

async function openFolder(user: User, name: string) {
  await within(await listOf("Inbox")).findAllByRole("option");
  await user.click(within(screen.getByRole("tree", { name: "Folders" })).getByRole("treeitem", { name: new RegExp(`^${name}`) }));
  return listOf(name);
}

/** Opens the hosting message and follows the link of its card to the note. */
async function followCard(user: User, list: HTMLElement) {
  await user.click(await row(list, /Revisión del contrato de hosting 2027/));
  const card = await within(await screen.findByRole("article", { name: HOSTING })).findByRole("complementary");
  await user.click(within(card).getByRole("button", { name: "Open note" }));
}

/** Opens the brief and follows the link to one of its sources. */
async function followSource(user: User, list: HTMLElement, source: string) {
  await user.click(await row(list, /Contract review with Lucía/));
  const banner = await within(await screen.findByRole("article", { name: BRIEF })).findByRole("note");
  await user.click(await within(banner).findByRole("button", { name: /^Based on/ }));
  await user.click(within(banner).getByRole("button", { name: source }));
}

const mailboxesOf = (server: Server, subject: string) => server.emails.find((email) => email.subject === subject)?.mailboxIds;
const move = (server: Server, subject: string, mailboxId: string) =>
  server.mutateEmails((emails) => emails.map((email) => (email.subject === subject ? { ...email, mailboxIds: { [mailboxId]: true } } : email)));

/** What asks for the message a link names waits until `release`. */
function holdLinks(fetchMock: ReturnType<typeof renderApp>["fetchMock"]) {
  const real = fetchMock.getMockImplementation()!;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  fetchMock.mockImplementation(async (input, init) => {
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as { methodCalls?: [string, { ids?: string[]; properties?: string[] }][] }) : {};
    const [first, ...rest] = body.methodCalls ?? [];
    if (first?.[0] === "Email/get" && rest.length === 0 && first[1].ids?.length === 1 && !first[1].properties?.includes("bodyValues")) await held;
    return real(input, init);
  });
  return async () => {
    release();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  };
}

/** The list's query answers only after `ms`. */
function slow(fetchMock: ReturnType<typeof renderApp>["fetchMock"], ms: number) {
  const real = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    if (typeof init?.body === "string" && init.body.includes('"Email/query"')) await new Promise((resolve) => setTimeout(resolve, ms));
    return real(input, init);
  });
}

describe("following a link", () => {
  it("leaves commands to the message on screen, also after another is selected", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await followCard(user, await listOf("Inbox"));
    await screen.findByRole("article", { name: BRIEF });
    await user.click(await row(await listOf("AI"), /Week 49 in your inbox/));
    await screen.findByRole("article", { name: "Week 49 in your inbox" });
    await user.keyboard("{Delete}");
    await screen.findByText("Message deleted");
    expect(mailboxesOf(server, "[Summary] Week 49 in your inbox")).toEqual({ [MAILBOX.trash]: true });
    expect(mailboxesOf(server, `[Brief] ${BRIEF}`)).toEqual({ [MAILBOX.notes]: true });
  });

  it("never deletes for good a message other than the one on screen", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await listOf("Inbox");
    move(server, `[Brief] ${BRIEF}`, MAILBOX.trash);
    move(server, HOSTING, MAILBOX.trash);
    const list = await openFolder(user, "Deleted");
    await followSource(user, list, HOSTING);
    await screen.findByRole("article", { name: HOSTING });
    await user.click(await row(list, /CI failed on main/));
    await screen.findByRole("article", { name: /CI failed on main/ });
    await user.keyboard("{Delete}");
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(server.emails.some((email) => /CI failed on main/.test(email.subject ?? ""))).toBe(false));
    expect(mailboxesOf(server, HOSTING)).toEqual({ [MAILBOX.trash]: true });
  });

  it("marks read and deletes a message past the first page, and opens no other in its place", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const list = await openFolder(user, "AI");
    const source = server.emails.find((email) => email.subject === "Factura octubre")!;
    const filler = Array.from({ length: 120 }, (_, i) => ({ ...source, id: `Efill${i}`, threadId: `Tfill${i}`, subject: `Filler ${i}`, keywords: {}, receivedAt: new Date(Date.now() - i * 1000).toISOString() }));
    server.mutateEmails((emails) => [...emails.map((email) => (email.id === source.id ? { ...email, keywords: {} } : email)), ...filler]);
    await followSource(user, list, "Factura octubre");
    await screen.findByRole("article", { name: "Factura octubre" });
    await waitFor(() => expect(server.emails.find((email) => email.id === source.id)!.keywords.$seen).toBe(true));
    await user.keyboard("{Delete}");
    await waitFor(() => expect(mailboxesOf(server, "Factura octubre")).toEqual({ [MAILBOX.trash]: true }));
    await waitFor(() => expect(screen.queryByRole("article")).not.toBeInTheDocument());
    expect(server.emails.filter((email) => email.subject?.startsWith("Filler") && email.keywords.$seen)).toEqual([]);
  });

  it("opens it from a search, on a slow network too, and empties the search box", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderApp({ signedIn: true });
    const list = await listOf("Inbox");
    await user.type(screen.getByRole("searchbox"), "hosting");
    await waitFor(() => expect(within(list).queryByRole("option", { name: /Lunch & learn/ })).not.toBeInTheDocument());
    slow(fetchMock, 600);
    await followCard(user, await listOf("Inbox"));
    expect(await screen.findByRole("article", { name: BRIEF }, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(screen.queryByText(/^Results in/)).not.toBeInTheDocument();
  });

  it("empties the search box also for a message of the folder already open", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await listOf("Inbox");
    move(server, `[Brief] ${BRIEF}`, MAILBOX.inbox);
    await user.type(screen.getByRole("searchbox"), "hosting");
    await waitFor(async () => expect(within(await listOf("Inbox")).queryByRole("option", { name: /Lunch & learn/ })).not.toBeInTheDocument());
    await followCard(user, await listOf("Inbox"));
    await screen.findByRole("article", { name: BRIEF });
    expect(screen.getByRole("searchbox")).toHaveValue("");
    await row(await listOf("Inbox"), /Lunch & learn/);
    expect(screen.queryByText(/^Results in/)).not.toBeInTheDocument();
  });

  it("wins over a search typed just before it, which is asked for if it opens nothing", async () => {
    const user = userEvent.setup();
    const { server, fetchMock } = renderApp({ signedIn: true });
    const list = await openFolder(user, "AI");
    await user.click(await row(list, /Contract review with Lucía/));
    const banner = await within(await screen.findByRole("article", { name: BRIEF })).findByRole("note");
    await user.click(await within(banner).findByRole("button", { name: /^Based on/ }));
    const link = within(banner).getByRole("button", { name: "Factura octubre" });
    const typeAndFollow = () => {
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "offsite" } });
      fireEvent.click(link);
    };
    const real = fetchMock.getMockImplementation()!;
    const release = holdLinks(fetchMock);
    server.mutateEmails((emails) => emails.map((email) => (email.subject === "Factura octubre" ? { ...email, id: "Emoved" } : email)));
    typeAndFollow();
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    await release();
    await screen.findByText("This message no longer exists.");
    await waitFor(async () => expect(within(await listOf("AI")).getAllByRole("option")).toHaveLength(2));

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    await waitFor(async () => expect(within(await listOf("AI")).getAllByRole("option")).toHaveLength(8));
    fetchMock.mockImplementation(real);
    const again = holdLinks(fetchMock);
    await user.click(await row(await listOf("AI"), /Week 49 in your inbox/));
    const other = await within(await screen.findByRole("article", { name: "Week 49 in your inbox" })).findByRole("note");
    await user.click(await within(other).findByRole("button", { name: /^Based on/ }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "offsite" } });
    // Two links, one after the other: the first does not ask for the search, which would stop the second.
    fireEvent.click(within(other).getByRole("button", { name: "Holiday calendar for 2027" }));
    fireEvent.click(within(other).getByRole("button", { name: "¿Café el viernes?" }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    await again();
    expect(await screen.findByRole("article", { name: "¿Café el viernes?" })).toBeInTheDocument();
    expect(screen.getByRole("searchbox")).toHaveValue("");
  });

  it("takes the focus along once, and leaves it to the list after that", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    await followCard(user, await listOf("Inbox"));
    const article = await screen.findByRole("article", { name: BRIEF });
    await waitFor(() => expect(article).toHaveFocus());
    const list = await listOf("AI");
    await user.click(await row(list, /Week 49 in your inbox/));
    await screen.findByRole("article", { name: "Week 49 in your inbox" });
    await user.click(await row(list, /Contract review with Lucía/));
    await screen.findByRole("article", { name: BRIEF });
    expect(list).toHaveFocus();
  });

  it("gives way to a new message, whose text it never takes for commands", async () => {
    const user = userEvent.setup();
    const { server, fetchMock } = renderApp({ signedIn: true });
    const list = await listOf("Inbox");
    const release = holdLinks(fetchMock);
    await followCard(user, list);
    await user.keyboard("n");
    const subject = await screen.findByRole("textbox", { name: "Subject" }, { timeout: 5000 });
    await user.type(subject, "Pric");
    await release();
    await user.keyboard("es");
    expect(subject).toHaveValue("Prices");
    expect(mailboxesOf(server, HOSTING)).toEqual({ [MAILBOX.inbox]: true });
    expect(screen.getByRole("treeitem", { name: /^Inbox/ })).toHaveAttribute("aria-selected", "true");
  });

  it("gives way to a dialog or a menu, which act on the message they were opened for", async () => {
    const user = userEvent.setup();
    const { server, fetchMock } = renderApp({ signedIn: true });
    const list = await listOf("Inbox");
    const release = holdLinks(fetchMock);
    await followCard(user, list);
    await user.keyboard("v");
    const dialog = await screen.findByRole("dialog", { name: "Move message to" });
    await release();
    await user.click(within(dialog).getByRole("option", { name: /Receipts/ }));
    await user.click(within(dialog).getByRole("button", { name: "Move" }));
    await waitFor(() => expect(mailboxesOf(server, HOSTING)).toEqual({ [MAILBOX.receipts]: true }));
  });

  it("gives way to a click that comes with no pointer, as from assistive technology", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderApp({ signedIn: true });
    const list = await listOf("Inbox");
    const release = holdLinks(fetchMock);
    await followCard(user, list);
    fireEvent.click(folders().getByRole("button", { name: "New message" }));
    await release();
    expect(screen.getByRole("treeitem", { name: /^Inbox/ })).toHaveAttribute("aria-selected", "true");
  });

  it("gives way to the menu of a row", async () => {
    const user = userEvent.setup();
    const { server, fetchMock } = renderApp({ signedIn: true });
    await listOf("Inbox");
    move(server, `[Brief] ${BRIEF}`, MAILBOX.inbox);
    act(() => void window.dispatchEvent(new Event("focus")));
    const list = await listOf("Inbox");
    await row(list, /Contract review/);
    const release = holdLinks(fetchMock);
    await followCard(user, list);
    await user.pointer({ keys: "[MouseRight]", target: await row(list, /Revisión del contrato de hosting 2027/) });
    const menu = await screen.findByRole("menu", { name: "Message actions" });
    await release();
    await user.click(within(menu).getByRole("menuitem", { name: /^Delete/ }));
    await waitFor(() => expect(mailboxesOf(server, HOSTING)).toEqual({ [MAILBOX.trash]: true }));
    expect(mailboxesOf(server, `[Brief] ${BRIEF}`)).toEqual({ [MAILBOX.inbox]: true });
  });

  it("gives way to going back, and a click in the list then opens nothing", async () => {
    const user = userEvent.setup();
    localStorage.setItem("rustpost.settings", JSON.stringify({ readingPane: "off" }));
    const { fetchMock } = renderApp({ signedIn: true });
    const list = await listOf("Inbox");
    await user.dblClick(await row(list, /Revisión del contrato de hosting 2027/));
    const card = await within(await screen.findByRole("article", { name: HOSTING })).findByRole("complementary");
    const release = holdLinks(fetchMock);
    await user.click(within(card).getByRole("button", { name: "Open note" }));
    await user.click(screen.getByRole("button", { name: "Back" }));
    await release();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    await user.click(await row(await listOf("Inbox"), /Lunch & learn/));
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("gives way to a search being typed, which stays in its folder", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderApp({ signedIn: true });
    const list = await openFolder(user, "AI");
    const release = holdLinks(fetchMock);
    await followSource(user, list, "Factura octubre");
    await user.type(screen.getByRole("searchbox"), "off");
    await release();
    await waitFor(async () => expect(within(await listOf("AI")).getAllByRole("option").length).toBeLessThan(8));
    expect(screen.getByRole("searchbox")).toHaveValue("off");
  });

  it("does not take the focus back from the list when its message loads late and was left", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderApp({ signedIn: true });
    const real = fetchMock.getMockImplementation()!;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let holding = false;
    fetchMock.mockImplementation(async (input, init) => {
      if (holding && typeof init?.body === "string" && init.body.includes("bodyValues")) {
        holding = false;
        await held;
      }
      return real(input, init);
    });
    const inbox = await listOf("Inbox");
    await user.click(await row(inbox, /Revisión del contrato de hosting 2027/));
    const card = await within(await screen.findByRole("article", { name: HOSTING })).findByRole("complementary");
    holding = true;
    await user.click(within(card).getByRole("button", { name: "Open note" }));
    const list = await listOf("AI");
    await screen.findByRole("status", { name: "Loading message" });
    await user.click(await row(list, /Week 49 in your inbox/));
    await screen.findByRole("article", { name: "Week 49 in your inbox" });
    release();
    await user.click(await row(list, /Contract review with Lucía/));
    await screen.findByRole("article", { name: BRIEF });
    expect(list).toHaveFocus();
  });

  it("keeps the search, and the note read in it, when the message is gone", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await openFolder(user, "AI");
    await user.type(screen.getByRole("searchbox"), "Lucía");
    await waitFor(async () => expect(within(await listOf("AI")).getAllByRole("option").length).toBeLessThan(8));
    await user.click(await row(await listOf("AI"), /Contract review with Lucía/));
    const banner = await within(await screen.findByRole("article", { name: BRIEF })).findByRole("note");
    await user.click(await within(banner).findByRole("button", { name: /^Based on/ }));
    server.mutateEmails((emails) => emails.filter((email) => email.subject !== "Factura octubre"));
    await user.click(within(banner).getByRole("button", { name: "Factura octubre" }));
    await screen.findByText("This message no longer exists.");
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(screen.getByRole("searchbox")).toHaveValue("Lucía");
    expect(screen.getByRole("article", { name: BRIEF })).toBeInTheDocument();
  });

  it("says so when the message is gone, and stays", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const list = await openFolder(user, "AI");
    await user.click(await row(list, /Contract review with Lucía/));
    const banner = await within(await screen.findByRole("article", { name: BRIEF })).findByRole("note");
    await user.click(await within(banner).findByRole("button", { name: /^Based on/ }));
    server.mutateEmails((emails) => emails.filter((email) => email.subject !== "Factura octubre"));
    await user.click(within(banner).getByRole("button", { name: "Factura octubre" }));
    expect(await screen.findByText("This message no longer exists.")).toBeInTheDocument();
    expect(screen.getByRole("article", { name: BRIEF })).toBeInTheDocument();
  });

  it("opens the message on its own where there is no reading pane, and goes back to its folder", async () => {
    const user = userEvent.setup();
    localStorage.setItem("rustpost.settings", JSON.stringify({ readingPane: "off" }));
    const { server } = renderApp({ signedIn: true });
    const list = await listOf("Inbox");
    await user.dblClick(await row(list, /Revisión del contrato de hosting 2027/));
    const card = await within(await screen.findByRole("article", { name: HOSTING })).findByRole("complementary");
    await user.click(within(card).getByRole("button", { name: "Open note" }));
    await screen.findByRole("article", { name: BRIEF });
    await user.click(screen.getByRole("button", { name: "Back" }));
    const notes = await listOf("AI");
    expect(screen.getByRole("tablist", { name: "Kinds of note" })).toBeInTheDocument();
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(jmapCalls(server).at(-1)![0]).not.toBe(""));
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    // Opened again, the message asks again what is around it.
    const asked = () => jmapCalls(server).filter(([name, args]) => name === "Note/query" && (args.filter as { about?: string }).about).length;
    const before = asked();
    await user.dblClick(await row(notes, /Contract review with Lucía/));
    await screen.findByRole("article", { name: BRIEF });
    await waitFor(() => expect(asked()).toBe(before + 1));
  });
});

describe("a note", () => {
  it("takes no replies from the command bar, the menu or the keyboard, but is forwarded", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    const list = await openFolder(user, "AI");
    const note = await row(list, /Contract review with Lucía/);
    await user.click(note);
    await screen.findByRole("article", { name: BRIEF });
    const bar = screen.getByRole("toolbar", { name: "Message commands" });
    expect(within(bar).queryByRole("button", { name: /^Reply/ })).not.toBeInTheDocument();
    await user.keyboard("r");
    fireEvent.contextMenu(note, { clientX: 100, clientY: 200 });
    const menu = await screen.findByRole("menu", { name: "Message actions" });
    expect(within(menu).queryByRole("menuitem", { name: /^Reply/ })).not.toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /^Forward/ })).toBeInTheDocument();
    expect(document.querySelector("[data-composer]")).toBeNull();
  });

  it("takes no replies when nothing says it is a note but its sender", async () => {
    const user = userEvent.setup();
    const { server, fetchMock } = renderApp({ signedIn: true });
    await listOf("Inbox");
    move(server, `[Brief] ${BRIEF}`, MAILBOX.archive);
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => (typeof init?.body === "string" && init.body.includes('"Note/query"') ? new Response(null, { status: 500 }) : real(input, init)));
    const list = await openFolder(user, "Archive");
    await user.click(await row(list, /Contract review with Lucía/));
    const article = await screen.findByRole("article", { name: `[Brief] ${BRIEF}` });
    expect(within(article).queryByRole("button", { name: "Reply" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("toolbar", { name: "Message commands" })).queryByRole("button", { name: /^Reply/ })).not.toBeInTheDocument();
    await user.keyboard("r");
    expect(document.querySelector("[data-composer]")).toBeNull();
    // Ordinary mail still does.
    await user.click(await row(list, /Factura octubre/));
    expect(await within(await screen.findByRole("article", { name: "Factura octubre" })).findByRole("button", { name: "Reply" })).toBeInTheDocument();
  });

  it("may go back once it is known to be one, with the dialog open already", async () => {
    const user = userEvent.setup();
    const { server, fetchMock } = renderApp({ signedIn: true });
    await listOf("Inbox");
    move(server, `[Brief] ${BRIEF}`, MAILBOX.archive);
    const real = fetchMock.getMockImplementation()!;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    fetchMock.mockImplementation(async (input, init) => {
      if (typeof init?.body === "string" && init.body.includes('"Note/query"')) await held;
      return real(input, init);
    });
    const list = await openFolder(user, "Archive");
    await user.click(await row(list, /Contract review with Lucía/));
    await screen.findByRole("article", { name: `[Brief] ${BRIEF}` });
    await user.keyboard("v");
    const dialog = await screen.findByRole("dialog", { name: "Move message to" });
    expect(within(dialog).queryByRole("option", { name: "AI" })).not.toBeInTheDocument();
    act(() => release());
    expect(await within(dialog).findByRole("option", { name: "AI" })).toBeInTheDocument();
  });

  it("goes back to the notes folder from Deleted, by the dialog or a drop; other mail does not", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await listOf("Inbox");
    move(server, "[Summary] Week 49 in your inbox", MAILBOX.trash);
    move(server, `[Brief] ${BRIEF}`, MAILBOX.trash);
    const list = await openFolder(user, "Deleted");
    await user.click(await row(list, /CI failed on main/));
    await user.keyboard("v");
    let dialog = await screen.findByRole("dialog", { name: "Move message to" });
    expect(within(dialog).queryByRole("option", { name: "AI" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(await row(list, /Week 49 in your inbox/));
    await user.keyboard("v");
    dialog = await screen.findByRole("dialog", { name: "Move message to" });
    await user.click(within(dialog).getByRole("option", { name: "AI" }));
    await user.click(within(dialog).getByRole("button", { name: "Move" }));
    await waitFor(() => expect(mailboxesOf(server, "[Summary] Week 49 in your inbox")).toEqual({ [MAILBOX.notes]: true }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    const data = new Map<string, string>();
    const dataTransfer = { types: [], setData: (type: string, value: string) => void data.set(type, value), getData: (type: string) => data.get(type) ?? "", setDragImage: () => {} };
    fireEvent.dragStart(await row(list, /Contract review with Lucía/), { dataTransfer });
    fireEvent.drop(within(screen.getByRole("tree", { name: "Folders" })).getByRole("treeitem", { name: /^AI/ }), { dataTransfer });
    await waitFor(() => expect(mailboxesOf(server, `[Brief] ${BRIEF}`)).toEqual({ [MAILBOX.notes]: true }));
  });

  it("is listed in the panel of the tab that shows it", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    await openFolder(user, "AI");
    const panel = screen.getByRole("tabpanel", { name: "All" });
    expect(screen.getByRole("tab", { name: "All" })).toHaveAttribute("aria-controls", panel.id);
    expect(within(panel).getByRole("listbox")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Tasks" }));
    expect(await screen.findByRole("tabpanel", { name: "Tasks" })).toBe(panel);
    await user.click(screen.getByRole("treeitem", { name: /^Archive/ }));
    expect(screen.queryByRole("tabpanel")).not.toBeInTheDocument();
  });
});

describe("the menu of a conversation", () => {
  it("acts on the messages it was opened for, not on one that joins meanwhile", async () => {
    const user = userEvent.setup();
    localStorage.setItem("rustpost.settings", JSON.stringify({ conversationView: true }));
    const { server } = renderApp({ signedIn: true });
    const list = await listOf("Inbox");
    const target = await row(list, /Lunch & learn/);
    await user.pointer({ keys: "[MouseRight]", target });
    const menu = await screen.findByRole("menu", { name: "Message actions" });
    const sample = server.emails.find((email) => email.subject?.startsWith("Lunch & learn"))!;
    server.mutateEmails((emails) => [...emails, { ...sample, id: "Ejoins", subject: "Joins", receivedAt: new Date(Date.parse(sample.receivedAt) - 60_000).toISOString() }]);
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(within(list).getByRole("option", { name: /Lunch & learn/, hidden: true })).toHaveAccessibleName(expect.stringContaining("2 messages")));
    await user.click(within(menu).getByRole("menuitem", { name: /^Delete/ }));
    await waitFor(() => expect(server.emails.find((email) => email.id === sample.id)!.mailboxIds).toEqual({ [MAILBOX.trash]: true }));
    expect(server.emails.find((email) => email.id === "Ejoins")!.mailboxIds).toEqual({ [MAILBOX.inbox]: true });
  });
});
