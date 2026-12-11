import { describe, expect, it } from "vitest";
import { ACCOUNT_ID } from "../mock/data.ts";
import { MAILBOX, mockClient } from "../test/mockClient.ts";
import { MailStore } from "./store.ts";

/** The store's part in notes: tabs, rows' notes, and opening a linked message (store.ts). */

async function started() {
  const { client, server } = mockClient();
  const store = new MailStore(client, ACCOUNT_ID);
  await store.start();
  return { store, server };
}

const idOf = (server: Awaited<ReturnType<typeof started>>["server"], subject: string) => server.emails.find((email) => email.subject === subject)!.id;

describe("mail store and notes", () => {
  it("knows the notes of the notes folder's rows, and keeps a tab only there", async () => {
    const { store } = await started();
    await store.openMailbox(MAILBOX.notes);
    const { ids, notes } = store.getState();
    expect(ids).toHaveLength(8);
    expect(ids.every((id) => notes[id]?.clientName)).toBe(true);
    await store.setNoteKind("tasks");
    expect(store.getState()).toMatchObject({ noteKind: "tasks", total: 2 });
    // A search covers the whole folder; clearing it goes back to the tab.
    await store.setSearch("offsite");
    expect(store.getState()).toMatchObject({ noteKind: null, search: "offsite" });
    expect(store.getState().ids).toHaveLength(2);
    await store.openMailbox(MAILBOX.inbox, "", "tasks");
    expect(store.getState().noteKind).toBeNull();
    await store.setNoteKind("brief");
    expect(store.getState().noteKind).toBeNull();
  });

  it("opens a linked message in its folder, selected even past the first page, and keeps it through a refresh", async () => {
    const { store, server } = await started();
    const old = idOf(server, "Factura octubre");
    await store.reveal(old, MAILBOX.archive);
    expect(store.getState()).toMatchObject({ mailboxId: MAILBOX.archive, selectedId: old });
    // Not in the list the store holds (as when it is past the first page): it stays selected all the same.
    const deep = idOf(server, "Welcome aboard");
    await store.reveal(deep, MAILBOX.archive);
    expect(store.getState().ids).not.toContain(deep);
    server.mutateEmails((emails) => emails.map((email) => (email.id === old ? { ...email, keywords: { ...email.keywords, $flagged: true } } : email)));
    await store.refresh();
    expect(store.getState().selectedId).toBe(deep);
    // Picking another message ends that.
    const other = store.getState().ids.find((id) => id !== deep)!;
    store.select(other);
    expect(store.getState().selectedId).toBe(other);
  });

  it("gives way to a folder or message the user picks while the linked one's folder loads", async () => {
    const { store, server } = await started();
    const linked = idOf(server, "Factura octubre");
    const revealing = store.reveal(linked, MAILBOX.archive);
    const opening = store.openMailbox(MAILBOX.projects);
    await Promise.all([revealing, opening]);
    expect(store.getState()).toMatchObject({ mailboxId: MAILBOX.projects, selectedId: null });

    // The user clicks another message of that folder before it has loaded.
    const picked = idOf(server, "Onboarding checklist");
    const again = store.reveal(linked, MAILBOX.archive);
    store.select(picked);
    await again;
    expect(store.getState()).toMatchObject({ mailboxId: MAILBOX.archive, selectedId: picked });
  });
});
