import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addGroupMembers, recipient } from "../compose/addresses.ts";
import { ACCOUNT_ID } from "../mock/data.ts";
import { jmapCalls, renderApp } from "../test/renderApp.tsx";
import { undoWindow } from "./PeopleModule.tsx";
import { apps } from "../test/shell.ts";

beforeEach(() => {
  undoWindow.ms = 50;
});
afterEach(() => {
  undoWindow.ms = 5000;
  vi.unstubAllGlobals();
});

type User = ReturnType<typeof userEvent.setup>;

function setup() {
  const user = userEvent.setup();
  return { user, ...renderApp({ signedIn: true }) };
}

const sets = (server: ReturnType<typeof setup>["server"], name: string) => jmapCalls(server).filter(([method]) => method === name).map(([, args]) => args);

async function openPeople(user: User) {
  await user.click(await waitFor(() => apps().getByRole("button", { name: "People" })));
  await screen.findByRole("option", { name: /^Ana García, RustPost/ });
}

/** Searches the selected book and opens a result (the list settles after the 200 ms debounce). */
async function openContact(user: User, query: string, name: RegExp) {
  const box = screen.getByRole("searchbox");
  await user.clear(box);
  await user.type(box, query);
  const label = name.source.replace(/^\^/, "").split(",")[0]!;
  await screen.findByRole("heading", { name: /^Results in/ });
  await waitFor(() => {
    fireEvent.click(screen.getByRole("option", { name }));
    expect(screen.getByRole("article", { name: label })).toBeInTheDocument();
  });
  return screen.getByRole("article", { name: label });
}

describe("People", () => {
  it("lists books in a tree with counts, and the list with letters and complete row names", async () => {
    const { user } = setup();
    await openPeople(user);
    const tree = screen.getByRole("tree", { name: "Address books" });
    expect(within(tree).getByRole("treeitem", { name: "All contacts, 314 contacts" })).toHaveAttribute("aria-selected", "true");
    expect(within(tree).getByRole("treeitem", { name: "Contacts, 300 contacts" })).toHaveAttribute("aria-checked", "true");
    expect(within(tree).getByRole("treeitem", { name: "Directory, 2,000 contacts" })).toBeInTheDocument();
    expect(screen.getByRole("listbox", { name: "Contacts in All contacts" })).toHaveAttribute("aria-multiselectable", "true");
    expect(screen.getByRole("option", { name: "Analytics team, group, 6 members" })).toBeInTheDocument();
    const jump = screen.getByRole("navigation", { name: "Jump to letter" });
    expect(within(jump).getByRole("button", { name: "#, 3 contacts" })).toBeInTheDocument();
    // Letters after Z come from the data (Cyrillic, Greek, Arabic).
    expect(within(jump).getAllByRole("button").length).toBeGreaterThan(26);

    // Hiding a book in All contacts changes the query and the count.
    const contacts = within(tree).getByRole("treeitem", { name: "Contacts, 300 contacts" });
    contacts.focus();
    await user.keyboard(" ");
    expect(await within(tree).findByRole("treeitem", { name: "All contacts, 14 contacts" })).toBeInTheDocument();
    expect(contacts).toHaveAttribute("aria-checked", "false");
  });

  it("takes several labels with Enter, commas, a paste, or by leaving the field as Android's Next key does, and loses none on Save", async () => {
    const { user, server } = setup();
    await openPeople(user);
    await user.click(screen.getByRole("button", { name: "New contact" }));
    const editor = await screen.findByRole("dialog", { name: "New contact" });
    await user.type(within(editor).getByLabelText("First name"), "Zoe");
    const labels = within(editor).getByRole("combobox", { name: "Labels" });
    // Phone keyboards show an Enter key here, not Next.
    expect(labels).toHaveAttribute("enterkeyhint", "enter");
    const chips = () => within(editor).getAllByRole("button").map((chip) => chip.textContent).filter((text) => ["Family", "Work", "Friends", "Clients", "Gym", "Club", "Team"].includes(text ?? ""));
    await user.type(labels, "Family{Enter}");
    await user.type(labels, "Work, Friends;");
    expect(chips()).toEqual(["Family", "Work", "Friends"]);
    await user.click(labels);
    await user.paste("Clients, Gym");
    // The last one is still being typed.
    expect(chips()).toEqual(["Family", "Work", "Friends", "Clients"]);
    expect(labels).toHaveValue("Gym");
    // Next on Android only moves the focus.
    await user.tab();
    expect(chips()).toEqual(["Family", "Work", "Friends", "Clients", "Gym"]);
    expect(labels).toHaveValue("");
    // Typed and saved straight away, with Enter in another field.
    await user.type(labels, "Club");
    await user.type(within(editor).getByLabelText("First name"), "{Enter}");
    await screen.findByRole("article", { name: "Zoe" });
    expect(sets(server, "ContactCard/set").at(-1)!.create).toMatchObject({ c1: { keywords: { Family: true, Work: true, Friends: true, Clients: true, Gym: true, Club: true } } });

    // Adding one to a contact that has some.
    await user.click(within(screen.getByRole("article", { name: "Zoe" })).getByRole("button", { name: "Edit" }));
    const edit = await screen.findByRole("dialog", { name: "Edit contact" });
    await user.type(within(edit).getByRole("combobox", { name: "Labels" }), "Team");
    await user.click(within(edit).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit contact" })).not.toBeInTheDocument());
    const update = sets(server, "ContactCard/set").at(-1)!.update as Record<string, Record<string, unknown>>;
    const patch = Object.values(update)[0]!;
    expect(Object.keys((patch.keywords ?? {}) as object).sort()).toEqual(["Clients", "Club", "Family", "Friends", "Gym", "Team", "Work"]);
  });

  it("creates, edits and deletes a contact with the requests of section 5.5", async () => {
    const { user, server } = setup();
    await openPeople(user);
    await user.click(screen.getByRole("button", { name: "New contact" }));
    const editor = await screen.findByRole("dialog", { name: "New contact" });
    await user.type(within(editor).getByLabelText("First name"), "Zoe");
    await user.type(within(editor).getByLabelText("Last name"), "Quinn");
    expect(within(editor).getByLabelText("Display name")).toHaveValue("Zoe Quinn");
    await user.click(within(editor).getByRole("button", { name: "Add email" }));
    await user.type(within(editor).getByLabelText("Email 1"), "zoe@quinn");
    expect(within(editor).getByText("This does not look like an email address; it is kept as typed.")).toBeInTheDocument();
    await user.type(within(editor).getByLabelText("Email 1"), ".example");
    await user.click(within(editor).getByRole("button", { name: "Save" }));

    const article = await screen.findByRole("article", { name: "Zoe Quinn" });
    const create = sets(server, "ContactCard/set").at(-1)!;
    expect(create).toEqual({
      accountId: ACCOUNT_ID,
      create: {
        c1: {
          addressBookIds: { A1: true },
          kind: "individual",
          name: { components: [{ kind: "given", value: "Zoe" }, { kind: "surname", value: "Quinn" }], full: "Zoe Quinn" },
          emails: { e1: { address: "zoe@quinn.example", contexts: { work: true } } },
        },
      },
    });

    await user.click(within(article).getByRole("button", { name: "Edit" }));
    const edit = await screen.findByRole("dialog", { name: "Edit contact" });
    await user.type(within(edit).getByLabelText("Job title"), "Pilot");
    await user.click(within(edit).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit contact" })).not.toBeInTheDocument());
    const update = sets(server, "ContactCard/set").at(-1)!;
    const [id, patch] = Object.entries(update.update as Record<string, unknown>)[0]!;
    expect(patch).toEqual({ titles: { t1: { name: "Pilot", kind: "title" } } });
    expect(await within(screen.getByRole("article", { name: "Zoe Quinn" })).findByText("Pilot")).toBeInTheDocument();

    await user.click(within(screen.getByRole("article", { name: "Zoe Quinn" })).getByRole("button", { name: "More actions for Zoe Quinn" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const confirm = await screen.findByRole("dialog", { name: "Delete 1 contact?" });
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(sets(server, "ContactCard/set").at(-1)).toEqual({ accountId: ACCOUNT_ID, destroy: [id] }));
    expect(server.contacts.cardByName(ACCOUNT_ID, "Zoe Quinn")).toBeUndefined();
  });

  it("removes and adds group members, and lists the groups of a card", async () => {
    const { user, server } = setup();
    await openPeople(user);
    const sofia = await openContact(user, "sofía", /^Sofía Romero/);
    await user.click(await within(sofia).findByRole("button", { name: "Analytics team" }));
    const group = await screen.findByRole("article", { name: "Analytics team" });
    expect(await within(group).findByRole("heading", { name: "6 members" })).toBeInTheDocument();
    const sofiaUid = server.contacts.cardByName(ACCOUNT_ID, "Sofía Romero")!.uid;
    await user.click(within(group).getByRole("button", { name: "Remove Sofía Romero from Analytics team" }));
    await waitFor(() => expect(sets(server, "ContactCard/set").at(-1)).toEqual({ accountId: ACCOUNT_ID, update: { N6: { [`members/${sofiaUid.startsWith("urn:uuid:") ? sofiaUid : `urn:uuid:${sofiaUid}`}`]: null } } }));
    expect(await screen.findByText("Sofía Romero removed from Analytics team")).toBeInTheDocument();

    await user.type(within(screen.getByRole("article", { name: "Analytics team" })).getByRole("combobox", { name: "Add members" }), "kai");
    await user.click(await screen.findByRole("option", { name: /Kai Müller/ }));
    const kai = server.contacts.cardByName(ACCOUNT_ID, "Kai Müller")!;
    await waitFor(() => expect(Object.keys((server.contacts.card("N6")!.members ?? {}))).toContain(kai.uid.startsWith("urn:uuid:") ? kai.uid : `urn:uuid:${kai.uid}`));
  });

  it("imports a .vcf and shows the summary with details", async () => {
    const { user, server } = setup();
    await openPeople(user);
    const bo = server.contacts.cardByName(ACCOUNT_ID, "Bo Lind")!;
    const file = new File(
      [
        ["BEGIN:VCARD", "VERSION:3.0", "UID:new-1", "FN:Nora Ek", "EMAIL:nora@ek.example", "END:VCARD"].join("\r\n"),
        "\r\n",
        ["BEGIN:VCARD", "VERSION:3.0", `UID:${bo.uid}`, "FN:Bo Lind", "END:VCARD"].join("\r\n"),
        "\r\n",
        ["BEGIN:VCARD", "VERSION:3.0", "UID:bad-1", "NOTE:nothing else", "END:VCARD"].join("\r\n"),
      ],
      "friends.vcf",
      { type: "text/vcard" },
    );
    await user.click(screen.getByRole("button", { name: "Import" }));
    const dialog = await screen.findByRole("dialog", { name: "Import contacts" });
    await user.upload(within(dialog).getByLabelText("Choose a .vcf file"), file);
    expect(within(dialog).getByText("friends.vcf")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Import" }));
    expect(await within(dialog).findByText("1 imported, 1 skipped (already there), 1 could not be read")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Show details" }));
    expect(within(dialog).getByText("Card 2: already in your contacts")).toBeInTheDocument();
    expect(within(dialog).getByText(/^Card 3: /)).toBeInTheDocument();
    expect(sets(server, "ContactCard/import").at(-1)).toMatchObject({ accountId: ACCOUNT_ID, addressBookId: "A1", onDuplicate: "skip" });
    expect(server.contacts.cardByName(ACCOUNT_ID, "Nora Ek")).toBeDefined();
  });

  it("shares a book with a local user from the share dialog", async () => {
    const { user, server } = setup();
    await openPeople(user);
    const book = screen.getByRole("treeitem", { name: "Contacts, 300 contacts" });
    book.focus();
    fireEvent.keyDown(book, { key: "F10", shiftKey: true });
    await user.click(await screen.findByRole("menuitem", { name: "Share…" }));
    const dialog = await screen.findByRole("dialog", { name: "Share “Contacts”" });
    expect(within(dialog).getByText("Only you can see this address book.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("combobox", { name: "Access" }));
    await user.click(await screen.findByRole("option", { name: "Can edit" }));
    await user.type(within(dialog).getByRole("combobox", { name: "Add people" }), "ana");
    await user.click(await screen.findByRole("option", { name: /Ana García/ }));
    expect(await within(dialog).findByRole("combobox", { name: "Access for Ana García" })).toBeInTheDocument();
    const set = sets(server, "AddressBook/set").at(-1)!;
    expect(set.update).toEqual({ A1: { [`shareWith/P${"A3b8e2a0"}`]: { mayRead: true, mayWrite: true, mayShare: false, mayDelete: false } } });
  });

  it("starts a message in Mail from a contact", async () => {
    const { user } = setup();
    await openPeople(user);
    const bo = await openContact(user, "bo lind", /^Bo Lind/);
    await user.click(within(bo).getByRole("button", { name: "New message" }));
    expect(await screen.findByLabelText("Bo Lind <bo.lind@example.net>")).toBeInTheDocument();
    expect(apps().getByRole("button", { name: "Mail" })).toHaveAttribute("aria-current", "page");
  });

  it("adds a directory entry to my contacts as a new card", async () => {
    const { user, server } = setup();
    await openPeople(user);
    await user.click(screen.getByRole("treeitem", { name: /^Directory/ }));
    const lucas = await openContact(user, "lucas", /^Lucas Martin/);
    expect(within(lucas).queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    await user.click(within(lucas).getByRole("button", { name: "Add to my contacts" }));
    const editor = await screen.findByRole("dialog", { name: "Add to my contacts" });
    expect(within(editor).getByLabelText("Display name")).toHaveValue("Lucas Martin");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.contacts.cardByName(ACCOUNT_ID, "Lucas Martin")).toBeDefined());
    const created = sets(server, "ContactCard/set").at(-1)!.create as Record<string, Record<string, unknown>>;
    expect(created.c1).not.toHaveProperty("uid");
    expect(created.c1!.addressBookIds).toEqual({ A1: true });
  });
});

describe("reading pane and compose", () => {
  it("adds a sender to contacts from the reading pane", async () => {
    const { user, server } = setup();
    await user.click(await screen.findByRole("option", { name: /Q3 report: numbers for the board/ }));
    const chip = await screen.findByRole("button", { name: "Priya Natarajan <priya.n@quillfern-labs.example>" });
    await user.click(chip);
    const popover = await screen.findByRole("dialog", { name: "Priya Natarajan" });
    await user.click(await within(popover).findByRole("menuitem", { name: "Add to contacts" }));
    expect(within(popover).getByLabelText("First name")).toHaveValue("Priya");
    expect(within(popover).getByLabelText("Last name")).toHaveValue("Natarajan");
    await user.click(within(popover).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.contacts.cardByName(ACCOUNT_ID, "Priya Natarajan")).toBeDefined());
    expect(document.activeElement).toBe(chip);
    // Next time, the popover opens the contact instead.
    await user.click(chip);
    expect(await screen.findByRole("menuitem", { name: "Open contact" })).toBeInTheDocument();
  });

  it("shows where suggestions come from, forgets a recent one, and expands a group", async () => {
    const { user, server } = setup();
    await user.click(await screen.findByRole("button", { name: "New message" }));
    const to = await screen.findByRole("combobox", { name: "To" });
    await user.type(to, "ana");
    const recent = await screen.findByRole("option", { name: /anabel@else\.net/ });
    expect(within(recent).getByRole("img", { name: "Recently used" })).toBeInTheDocument();
    const anas = await screen.findAllByRole("option", { name: /^Ana García/ });
    expect(anas.some((option) => within(option).queryByRole("img", { name: "Your contacts" }))).toBe(true);
    const group = screen.getByRole("option", { name: /Analytics team/ });
    expect(within(group).getByText("Group · 6 members")).toBeInTheDocument();

    await user.click(within(recent).getByRole("button", { name: "Remove from suggestions" }));
    await waitFor(() => expect(screen.queryByRole("option", { name: /anabel@else\.net/ })).not.toBeInTheDocument());
    expect(sets(server, "Recipient/forget").at(-1)).toEqual({ accountId: ACCOUNT_ID, addresses: ["anabel@else.net"] });

    await user.click(screen.getByRole("option", { name: /Analytics team/ }));
    await waitFor(() => expect(screen.getAllByLabelText(/<.+@.+>$/).length).toBeGreaterThanOrEqual(6));
    expect(screen.getByLabelText("Bo Lind <bo.lind@example.net>")).toBeInTheDocument();
    expect(sets(server, "ContactGroup/expand").at(-1)).toEqual({ accountId: ACCOUNT_ID, id: "N6" });
  });

  it("refuses a group that would pass 100 recipients", () => {
    const members = Array.from({ length: 140 }, (_, index) => ({ name: null, email: `m${index}@example.org` }));
    expect(addGroupMembers([], members, 0)).toEqual({ ok: false, count: 140 });
    const few = members.slice(0, 60);
    expect(addGroupMembers([], few, 40)).toMatchObject({ ok: true });
    expect(addGroupMembers([], few, 41)).toEqual({ ok: false, count: 60 });
    // Members already in the field are not counted twice.
    const current = few.slice(0, 10).map(recipient);
    const result = addGroupMembers(current, few, 40);
    expect(result.ok && result.value.length).toBe(60);
  });
});
