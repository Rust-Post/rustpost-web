import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { JmapClient } from "@rustpost/jmap-client";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAILBOX } from "../test/mockClient.ts";
import { jmapCalls, renderApp } from "../test/renderApp.tsx";
import { folderFor, loadNoteContext, notePreview, noteTitle } from "./notes.ts";

afterEach(() => vi.unstubAllGlobals());

const HOSTING = "Revisión del contrato de hosting 2027";

async function inbox() {
  const list = await screen.findByRole("listbox", { name: /Messages in Inbox/ });
  await within(list).findAllByRole("option");
  return list;
}

async function openNotesFolder(user: ReturnType<typeof userEvent.setup>) {
  await inbox();
  await user.click(screen.getByRole("treeitem", { name: /^AI/ }));
  const list = await screen.findByRole("listbox", { name: /Messages in AI/ });
  await within(list).findAllByRole("option");
  return list;
}

/** The Note/query calls the app sent with this filter key. */
const noteQueries = (server: ReturnType<typeof renderApp>["server"], key: "kind" | "about") =>
  jmapCalls(server).filter(([name, args]) => name === "Note/query" && (args.filter as Record<string, unknown> | undefined)?.[key] !== undefined);

/** A DataTransfer good enough for HTML5 drag and drop in jsdom. */
function dataTransfer() {
  const data = new Map<string, string>();
  return {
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

describe("note helpers", () => {
  it("strips only the prefix of the note's own kind", () => {
    expect(noteTitle("[Brief] Contract review", "brief")).toBe("Contract review");
    expect(noteTitle("[brief]   Contract review", "brief")).toBe("Contract review");
    expect(noteTitle("[Summary] Contract review", "brief")).toBe("[Summary] Contract review");
    expect(noteTitle("Contract review", "tasks")).toBe("Contract review");
    expect(noteTitle(null, "note")).toBe("");
  });

  it("shows a preview without its Markdown marks", () => {
    expect(notePreview("- **What:** the `2027` contract. - [ ] Ask Lucía ## Later")).toBe("What: the 2027 contract. Ask Lucía Later");
    expect(notePreview("snake_case, 3 * 4 and 5 - 4 stay")).toBe("snake_case, 3 * 4 and 5 - 4 stay");
  });

  it("finds the newest note about a message that is not in the trash, however many are", async () => {
    const all = Array.from({ length: 12 }, (_, i) => `N${i}`);
    const sent: number[] = [];
    const note = (id: string) => ({ id, kind: "note", clientName: "Claude", createdAt: "2026-12-10T10:00:00Z", about: ["E"], sources: [] });
    const client = {
      batch: () => {
        const calls: { name: string; args: { position?: number; limit?: number; "#ids"?: number } }[] = [];
        return {
          call: (name: string, args: object) => {
            const index = calls.push({ name, args }) - 1;
            return { index, ref: () => index };
          },
          send: () => {
            const answers: { ids: string[]; list: unknown[] }[] = [];
            for (const { name, args } of calls) {
              if (name === "Note/query") {
                const position = args.position ?? 0;
                sent.push(position);
                answers.push({ ids: all.slice(position, position + args.limit!), list: [] });
              } else {
                const ids = args["#ids"] === undefined ? [] : answers[args["#ids"]]!.ids;
                answers.push({ ids, list: ids.map((id) => (name === "Note/get" ? note(id) : { id, receivedAt: "", mailboxIds: { [id === "N11" ? "A" : "T"]: true } })) });
              }
            }
            return Promise.resolve({ get: ({ index }: { index: number }) => answers[index] });
          },
        };
      },
    } as unknown as JmapClient;
    const context = await loadNoteContext(client, "a", "E", new Set(["T"]), new AbortController().signal);
    expect(context.about?.note.id).toBe("N11");
    expect(sent).toEqual([0, 5, 10]);
  });

  it("opens a linked message in the folder open now, the notes folder, then any but the trash", () => {
    const boxes = [
      { id: "T", role: "trash", isNotes: false },
      { id: "N", role: null, isNotes: true },
      { id: "A", role: "archive", isNotes: false },
    ] as unknown as Parameters<typeof folderFor>[1];
    expect(folderFor({ T: true, A: true }, boxes, "T")).toBe("T");
    expect(folderFor({ T: true, A: true }, boxes, null)).toBe("A");
    expect(folderFor({ A: true, N: true }, boxes, null)).toBe("N");
    expect(folderFor({ T: true }, boxes, null)).toBe("T");
  });
});

describe("the notes folder", () => {
  it("shows with its own label after the special folders, and offers no subfolder, rename or move", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    await inbox();
    const tree = screen.getByRole("tree", { name: "Folders" });
    const items = within(tree).getAllByRole("treeitem").map((item) => item.getAttribute("aria-label")?.split(",")[0]);
    expect(items.indexOf("AI")).toBe(items.indexOf("Deleted") + 1);
    // The server's name for it is not shown.
    expect(within(tree).queryByRole("treeitem", { name: /^IA/ })).not.toBeInTheDocument();

    const folder = within(tree).getByRole("treeitem", { name: /^AI/ });
    expect(folder).not.toHaveAttribute("draggable", "true");
    fireEvent.contextMenu(folder, { clientX: 100, clientY: 200 });
    const menu = await screen.findByRole("menu", { name: "Actions for AI" });
    const entries = within(menu).getAllByRole("menuitem").map((item) => item.textContent);
    expect(entries.some((entry) => /New subfolder|Rename|Move…/.test(entry ?? ""))).toBe(false);
    // Users may still delete it; the next note brings it back.
    expect(within(menu).getByRole("menuitem", { name: /Delete folder/ })).not.toHaveAttribute("aria-disabled");
    await user.keyboard("{Escape}");
  });

  it("is called IA in Spanish", async () => {
    renderApp({ signedIn: true, locale: "es" });
    const tree = await screen.findByRole("tree", { name: "Carpetas" });
    expect(await within(tree).findByRole("treeitem", { name: /^IA/ })).toBeInTheDocument();
  });

  it("takes no dropped messages or folders, and is not offered as a destination", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const list = await inbox();
    const tree = screen.getByRole("tree", { name: "Folders" });
    const notes = within(tree).getByRole("treeitem", { name: /^AI/ });

    const transfer = dataTransfer();
    fireEvent.dragStart(within(list).getByRole("option", { name: /Lunch & learn/ }), { dataTransfer: transfer });
    const over = fireEvent.dragOver(notes, { dataTransfer: transfer });
    // Not cancelled: the browser shows no drop target.
    expect(over).toBe(true);
    fireEvent.drop(notes, { dataTransfer: transfer });

    const folderDrag = dataTransfer();
    fireEvent.dragStart(within(tree).getByRole("treeitem", { name: /^Receipts/ }), { dataTransfer: folderDrag });
    expect(fireEvent.dragOver(notes, { dataTransfer: folderDrag })).toBe(true);
    fireEvent.drop(notes, { dataTransfer: folderDrag });

    await user.click(within(list).getByRole("option", { name: /Lunch & learn/ }));
    await user.keyboard("v");
    const dialog = await screen.findByRole("dialog", { name: "Move message to" });
    expect(within(dialog).queryByRole("option", { name: /^AI/ })).not.toBeInTheDocument();
    expect(within(dialog).getByRole("option", { name: /Receipts/ })).toBeInTheDocument();
    await user.keyboard("{Escape}");

    expect(server.emails.find((email) => email.subject === "Lunch & learn: property-based testing")?.mailboxIds).toEqual({ [MAILBOX.inbox]: true });
    expect(server.mailboxes.find((mailbox) => mailbox.id === MAILBOX.receipts)?.parentId).toBeNull();
    expect(jmapCalls(server).some(([name, args]) => (name === "Email/set" || name === "Mailbox/set") && args.update)).toBe(false);
  });

  it("refuses messages and subfolders on the server side too, as the real server does", async () => {
    const { server } = renderApp({ signedIn: true });
    await inbox();
    const call = async (name: string, args: Record<string, unknown>) => {
      const answer = await server.handle("/jmap/api", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-RustPost-Request": "1" },
        body: JSON.stringify({ using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"], methodCalls: [[name, { accountId: "A7c2f9d1", ...args }, "c0"]] }),
      });
      return ((await answer!.json()) as { methodResponses: [string, Record<string, unknown>, string][] }).methodResponses[0]![1];
    };
    const victim = server.emails.find((email) => email.mailboxIds[MAILBOX.inbox])!;
    expect(await call("Email/set", { update: { [victim.id]: { [`mailboxIds/${MAILBOX.notes}`]: true } } })).toMatchObject({ notUpdated: { [victim.id]: { type: "invalidProperties", properties: ["mailboxIds"] } } });
    expect(await call("Mailbox/set", { create: { k: { name: "Sub", parentId: MAILBOX.notes } } })).toMatchObject({ notCreated: { k: { type: "forbidden" } } });
    expect(await call("Mailbox/set", { update: { [MAILBOX.notes]: { name: "Mine" } } })).toMatchObject({ notUpdated: { [MAILBOX.notes]: { type: "forbidden" } } });
  });
});

describe("a note leaving the notes folder", () => {
  it("goes to Deleted, and Undo puts it back in the notes folder", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const list = await openNotesFolder(user);
    await user.click(within(list).getByRole("option", { name: /Week 49 in your inbox/ }));
    await user.keyboard("{Delete}");
    expect(await screen.findByText("Message deleted")).toBeInTheDocument();
    const note = () => server.emails.find((email) => email.subject === "[Summary] Week 49 in your inbox")!;
    await waitFor(() => expect(note().mailboxIds).toEqual({ [MAILBOX.trash]: true }));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(note().mailboxIds).toEqual({ [MAILBOX.notes]: true }));
    expect(await within(screen.getByRole("listbox", { name: /Messages in AI/ })).findByRole("option", { name: /Week 49 in your inbox/ })).toBeInTheDocument();
  });
});

describe("tabs of the notes folder", () => {
  it("lists each kind with Note/query, and every note with the folder's Email/query", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const list = await openNotesFolder(user);
    const tabs = screen.getByRole("tablist", { name: "Kinds of note" });
    expect(within(tabs).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["All", "Briefs", "Summaries", "Notes", "Tasks"]);
    expect(within(tabs).getByRole("tab", { name: "All" })).toHaveAttribute("aria-selected", "true");
    // "All" is the folder's own list: eight notes, with their kind and author.
    expect(within(list).getAllByRole("option")).toHaveLength(8);
    expect(noteQueries(server, "kind")).toHaveLength(0);
    const brief = within(list).getByRole("option", { name: /Contract review with Lucía/ });
    expect(brief).toHaveAccessibleName(expect.stringContaining("Claude"));
    expect(brief).toHaveAccessibleName(expect.stringContaining("Brief"));
    // The chip says the kind: the subject's "[Brief] " prefix is not shown.
    expect(brief).toHaveTextContent("BriefContract review with Lucía, Thursday 10:00");
    expect(brief).not.toHaveTextContent("[Brief]");
    expect(within(list).getByRole("option", { name: /Week 49 in your inbox/ })).toHaveAccessibleName(expect.stringContaining("Inbox Helper"));

    await user.click(within(tabs).getByRole("tab", { name: "Summaries" }));
    await waitFor(() => expect(within(screen.getByRole("listbox", { name: /Messages in AI/ })).getAllByRole("option")).toHaveLength(2));
    const summaries = screen.getByRole("listbox", { name: /Messages in AI/ });
    expect(within(summaries).getAllByRole("option").map((row) => row.textContent)).toEqual([
      expect.stringContaining("SummaryYour day"),
      expect.stringContaining("SummaryWeek 49 in your inbox"),
    ]);
    const [query] = noteQueries(server, "kind");
    expect(query![1]).toMatchObject({ filter: { kind: "summary", inNotesFolder: true }, position: 0 });
    expect(query![1]).not.toHaveProperty("sort");
    // The notes come with Email/get and Note/get of the ids, in the same request.
    const request = server.requests.find((candidate) => candidate.methodCalls.some(([name]) => name === "Note/query"))!;
    expect(request.using).toContain("https://rustpost.org/ns/jmap/notes");
    expect(request.methodCalls.map(([name]) => name)).toEqual(["Note/query", "Email/get", "Note/get"]);

    await user.click(within(tabs).getByRole("tab", { name: "Tasks" }));
    await waitFor(() => expect(noteQueries(server, "kind").map(([, args]) => (args.filter as { kind: string }).kind)).toEqual(["summary", "tasks"]));
    await waitFor(() => expect(within(screen.getByRole("listbox", { name: /Messages in AI/ })).getAllByRole("option").map((row) => row.textContent)).toEqual([
      expect.stringContaining("Before Friday"),
      expect.stringContaining("Offsite preparation"),
    ]));

    await user.click(within(tabs).getByRole("tab", { name: "All" }));
    await waitFor(() => expect(within(screen.getByRole("listbox", { name: /Messages in AI/ })).getAllByRole("option")).toHaveLength(8));
    expect(noteQueries(server, "kind")).toHaveLength(2);
  });

  it("are not shown in other folders, and the refresh keeps asking Note/query for the open tab", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await inbox();
    expect(screen.queryByRole("tablist", { name: "Kinds of note" })).not.toBeInTheDocument();
    await openNotesFolder(user);
    await user.click(screen.getByRole("tab", { name: "Briefs" }));
    await waitFor(() => expect(within(screen.getByRole("listbox", { name: /Messages in AI/ })).getAllByRole("option")).toHaveLength(2));
    const before = noteQueries(server, "kind").length;
    // The window regains focus: the poller refreshes the open list.
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(noteQueries(server, "kind").length).toBeGreaterThan(before));
    expect(noteQueries(server, "kind").at(-1)![1]).toMatchObject({ filter: { kind: "brief", inNotesFolder: true } });
  });
});

describe("reading a note", () => {
  it("says which assistant wrote it and lists the messages it is based on, each a link", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    const list = await openNotesFolder(user);
    await user.click(within(list).getByRole("option", { name: /Contract review with Lucía/ }));
    const article = await screen.findByRole("article", { name: "Contract review with Lucía, Thursday 10:00" });
    const banner = await within(article).findByRole("note", { name: "Written by Claude" });
    expect(banner).toHaveTextContent("An AI assistant wrote this note for you.");
    // A note takes no replies: its sender is nobody's address.
    expect(within(article).queryByRole("button", { name: "Reply" })).not.toBeInTheDocument();
    expect(within(article).getByRole("button", { name: "Forward" })).toBeInTheDocument();

    const toggle = await within(banner).findByRole("button", { name: "Based on 3 messages" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    const sources = within(banner).getByRole("list", { name: "Messages this note is based on" });
    expect(within(sources).getAllByRole("button").map((link) => link.textContent)).toEqual([HOSTING, `Re: ${HOSTING}`, "Factura octubre"]);

    // A source opens in its own folder.
    await user.click(within(sources).getByRole("button", { name: "Factura octubre" }));
    expect(await screen.findByRole("article", { name: "Factura octubre" })).toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: /^Archive/ })).toHaveAttribute("aria-selected", "true");
  });
});

describe("the card of a note about a message", () => {
  it("shows the newest note about the message above it, and opens the note", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const list = await inbox();
    await user.click(within(list).getByRole("option", { name: /Re: Re: Re: Planning the offsite/ }));
    const article = await screen.findByRole("article", { name: "Re: Re: Re: Planning the offsite in Valencia" });
    const card = await within(article).findByRole("complementary", { name: "Note from Claude" });
    // Two notes are about this message; the newer one shows, without its subject prefix.
    expect(card).toHaveTextContent("Brief");
    expect(card).toHaveTextContent("Valencia offsite, Thursday to Sunday");
    expect(card).not.toHaveTextContent("Offsite preparation");
    // Its preview is the note's Markdown, shown without the marks.
    expect(card).toHaveTextContent("Booking VMD-48213, Hotel Las Arenas");
    expect(noteQueries(server, "about").map(([, args]) => args.filter)).toEqual([{ about: server.emails.find((email) => email.subject === "Re: Re: Re: Planning the offsite in Valencia")!.id }]);

    await user.click(within(card).getByRole("button", { name: "Open note" }));
    const note = await screen.findByRole("article", { name: "Valencia offsite, Thursday to Sunday" });
    expect(await within(note).findByRole("note", { name: "Written by Claude" })).toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: /^AI/ })).toHaveAttribute("aria-selected", "true");
  });

  it("asks once per opened message, and shows nothing for a message no note is about", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const list = await inbox();
    await user.click(within(list).getByRole("option", { name: /Lunch & learn/ }));
    const article = await screen.findByRole("article", { name: "Lunch & learn: property-based testing" });
    await waitFor(() => expect(noteQueries(server, "about")).toHaveLength(1));
    // The note request is one round trip for banner, sources and card.
    const request = server.requests.find((candidate) => candidate.methodCalls.some(([name]) => name === "Note/query"))!;
    expect(request.methodCalls.map(([name]) => name)).toEqual(["Note/get", "Email/get", "Note/query", "Note/get", "Email/get"]);
    expect(within(article).queryByRole("complementary")).not.toBeInTheDocument();
    expect(within(article).queryByRole("note")).not.toBeInTheDocument();
    // Re-renders (a flag) ask nothing more.
    await user.keyboard("s");
    await waitFor(() => expect(within(article).getByLabelText("Flagged")).toBeInTheDocument());
    expect(noteQueries(server, "about")).toHaveLength(1);
  });

  it("never shows the card of a message the user has left, when its answer comes late", async () => {
    const user = userEvent.setup();
    const { server, fetchMock } = renderApp({ signedIn: true });
    const list = await inbox();
    const real = fetchMock.getMockImplementation()!;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const hosting = server.emails.find((email) => email.subject === HOSTING)!.id;
    fetchMock.mockImplementation(async (input, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      // The context request of the hosting message answers only when the test says so.
      if (body.includes('"Note/query"') && body.includes(hosting)) {
        const answer = await real(input, init);
        await held;
        return answer;
      }
      return real(input, init);
    });

    await user.click(within(list).getByRole("option", { name: /Revisión del contrato de hosting/ }));
    await screen.findByRole("article", { name: HOSTING });
    await waitFor(() => expect(noteQueries(server, "about")).toHaveLength(1));
    // The user moves on before the answer for the first message arrives.
    await user.click(within(list).getByRole("option", { name: /Lunch & learn/ }));
    const article = await screen.findByRole("article", { name: "Lunch & learn: property-based testing" });
    await waitFor(() => expect(noteQueries(server, "about")).toHaveLength(2));
    await act(async () => {
      release();
      await held;
    });
    await waitFor(() => expect(fetchMock.mock.results.every((result) => result.type === "return")).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(within(article).queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.queryByText("Contract review with Lucía, Thursday 10:00")).not.toBeInTheDocument();
    // Its own message shows the card when it is opened again.
    await user.click(within(list).getByRole("option", { name: /Revisión del contrato de hosting/ }));
    const again = await screen.findByRole("article", { name: HOSTING });
    expect(await within(again).findByRole("complementary", { name: "Note from Claude" })).toHaveTextContent("Contract review with Lucía");
  });

  it("shows the message and nothing else when the note request fails", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderApp({ signedIn: true });
    const list = await inbox();
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      typeof init?.body === "string" && init.body.includes('"Note/query"') ? new Response(null, { status: 500 }) : real(input, init),
    );
    await user.click(within(list).getByRole("option", { name: /Revisión del contrato de hosting/ }));
    const article = await screen.findByRole("article", { name: HOSTING });
    expect(await within(article).findByText(/Te adjunto la factura de noviembre/)).toBeInTheDocument();
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => typeof init?.body === "string" && init.body.includes('"Note/query"'))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(within(article).queryByRole("complementary")).not.toBeInTheDocument();
    // No error toast: the card is extra.
    expect(screen.queryByText("Something went wrong. Try again.")).not.toBeInTheDocument();
  });
});

describe("a server without notes", () => {
  it("asks for no notes and shows no notes folder", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true, server: { notes: false } });
    const list = await inbox();
    await user.click(within(list).getByRole("option", { name: /Revisión del contrato de hosting/ }));
    await screen.findByRole("article", { name: HOSTING });
    expect(screen.queryByRole("treeitem", { name: /^AI/ })).not.toBeInTheDocument();
    expect(jmapCalls(server).some(([name]) => name.startsWith("Note/"))).toBe(false);
    const mailboxGets = jmapCalls(server).filter(([name]) => name === "Mailbox/get");
    expect(mailboxGets.length).toBeGreaterThan(0);
    for (const [, args] of mailboxGets) expect(args.properties).not.toContain("isNotes");
  });
});
