import { describe, expect, it, vi } from "vitest";
import { ACCOUNT_ID } from "../mock/data.ts";
import { MAILBOX, mockClient } from "../test/mockClient.ts";
import { LINK_TIMEOUT_MS, MailStore } from "./store.ts";

/** The store's part in notes: tabs, rows' notes, and opening a linked message (store.ts). */

async function started() {
  const { client, server } = mockClient();
  const store = new MailStore(client, ACCOUNT_ID);
  const errors: unknown[] = [];
  store.setErrorHandler((error) => errors.push(error));
  await store.start();
  /** Runs `change` once, after the next request that calls `method`, before its answer arrives. */
  const onceAfter = (method: string, change: () => void) => {
    const send = client.send.bind(client);
    client.send = async (calls, signal) => {
      const answer = await send(calls, signal);
      if (calls.some(([name]) => name === method)) {
        client.send = send;
        change();
      }
      return answer;
    };
  };
  /** Changes the answers to `method` until undone; null makes it fail. */
  const answering = (method: string, change: ((answer: Record<string, unknown>) => Record<string, unknown>) | null) => {
    const real = server.handle.bind(server);
    server.handle = async (url: string, init?: RequestInit) => {
      const response = await real(url, init);
      if (!response || !url.startsWith("/jmap/api")) return response;
      const body = (await response.json()) as { methodResponses: [string, Record<string, unknown>, string][] };
      const methodResponses = body.methodResponses.map(([name, answer, id]) => (name !== method ? [name, answer, id] : change ? [name, change(answer), id] : ["error", { type: "serverFail" }, id]));
      return new Response(JSON.stringify({ ...body, methodResponses }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    return () => void (server.handle = real);
  };
  /** Holds the answer to the `nth` request from now: `reached` is kept when it is on its way, with what lets it arrive. */
  const holding = (nth = 1) => {
    const send = client.send.bind(client);
    let left = nth;
    let reach: (arrive: () => void) => void;
    const reached = new Promise<() => void>((resolve) => void (reach = resolve));
    client.send = async (calls, signal) => {
      const answer = await send(calls, signal);
      if (--left !== 0) return answer;
      client.send = send;
      await new Promise<void>((arrive) => reach(arrive));
      return answer;
    };
    return { reached };
  };
  return { store, server, client, errors, onceAfter, answering, holding };
}

type Server = Awaited<ReturnType<typeof started>>["server"];
const idOf = (server: Server, subject: string) => server.emails.find((email) => email.subject === subject)!.id;
const move = (server: Server, id: string, mailboxId: string) => server.mutateEmails((emails) => emails.map((email) => (email.id === id ? { ...email, mailboxIds: { [mailboxId]: true } } : email)));

/** Fills a folder with 120 newer messages, so what it holds is past the first page. */
function fill(server: Server, mailboxId: string) {
  const sample = server.emails[0]!;
  const filler = Array.from({ length: 120 }, (_, i) => ({
    ...sample,
    id: `E${mailboxId}${i}`,
    threadId: `T${mailboxId}${i}`,
    subject: `Filler ${i}`,
    mailboxIds: { [mailboxId]: true as const },
    keywords: {},
    receivedAt: new Date(Date.now() - i * 1000).toISOString(),
  }));
  server.mutateEmails((emails) => [...emails, ...filler]);
}

describe("mail store and notes", () => {
  it("knows the notes of the notes folder's rows, and keeps a tab only there", async () => {
    const { store } = await started();
    await store.openMailbox(MAILBOX.notes);
    const { ids, notes } = store.getState();
    expect(ids).toHaveLength(8);
    expect(ids.every((id) => notes[id]?.clientName)).toBe(true);
    await store.setNoteKind("tasks");
    expect(store.getState()).toMatchObject({ noteKind: "tasks", total: 2 });
    // A search covers the whole folder, and so does the list when it is cleared.
    await store.setSearch("offsite");
    expect(store.getState()).toMatchObject({ noteKind: null, search: "offsite" });
    expect(store.getState().ids).toHaveLength(2);
    await store.setSearch("");
    expect(store.getState()).toMatchObject({ noteKind: null, search: "", total: 8 });
    await store.openMailbox(MAILBOX.inbox, "", "tasks");
    expect(store.getState().noteKind).toBeNull();
    await store.setNoteKind("brief");
    expect(store.getState().noteKind).toBeNull();
  });

  it("lists the folder when what says which messages are notes fails, or names a kind this page does not know", async () => {
    const { store, answering, errors } = await started();
    const undo = answering("Note/get", null);
    await store.openMailbox(MAILBOX.notes);
    expect(store.getState()).toMatchObject({ listStatus: "ready", notes: {} });
    expect(store.getState().ids).toHaveLength(8);
    await store.refresh();
    expect(errors).toEqual([]);
    undo();
    answering("Note/get", (answer) => ({ ...answer, list: (answer.list as { kind: string }[]).map((note) => (note.kind === "brief" ? { ...note, kind: "agenda" } : note)) }));
    await store.openMailbox(MAILBOX.notes);
    expect(store.getState().ids).toHaveLength(8);
    expect(Object.values(store.getState().notes)).toHaveLength(6);
    expect(Object.values(store.getState().notes).some((note) => (note.kind as string) === "agenda")).toBe(false);
  });

  it("knows a note in the trash, or once opened, as one", async () => {
    const { store, server } = await started();
    const [trashed, filed] = [idOf(server, "[Summary] Week 49 in your inbox"), idOf(server, "[Summary] Your day")];
    move(server, trashed, MAILBOX.trash);
    move(server, filed, MAILBOX.archive);
    await store.openMailbox(MAILBOX.trash);
    expect(store.areNotes([trashed])).toBe(true);
    expect(store.areNotes(store.getState().ids)).toBe(false);
    expect(store.areNotes([])).toBe(false);
    await store.openMailbox(MAILBOX.archive);
    expect(store.areNotes([filed])).toBe(false);
    const ready = new Promise<void>((resolve) => store.noteContext.subscribe(() => store.noteContext.getState().status === "ready" && resolve()));
    store.noteContext.open(filed);
    await ready;
    expect(store.areNotes([filed])).toBe(true);
  });

  it("shows a list again that failed, at the next refresh, though nothing changed", async () => {
    const { store, answering, errors } = await started();
    await store.openMailbox(MAILBOX.notes);
    let undo = answering("Email/query", null);
    await store.openMailbox(MAILBOX.archive);
    expect(store.getState().listStatus).toBe("error");
    undo();
    await store.refresh();
    expect(store.getState().listStatus).toBe("ready");
    expect(store.getState().ids.length).toBeGreaterThan(0);

    await store.openMailbox(MAILBOX.notes);
    undo = answering("Note/query", null);
    await store.setNoteKind("tasks");
    expect(store.getState().listStatus).toBe("error");
    expect(errors).toHaveLength(2);
    undo();
    await store.refresh();
    expect(store.getState()).toMatchObject({ listStatus: "ready", noteKind: "tasks", total: 2 });
    expect(store.getState().ids).toHaveLength(2);
  });

  it("loads the next page of a folder opened while a page of another was loading", async () => {
    const { store, server } = await started();
    fill(server, MAILBOX.archive);
    fill(server, MAILBOX.projects);
    await store.openMailbox(MAILBOX.archive);
    const loading = store.loadMore();
    const opening = store.openMailbox(MAILBOX.projects);
    await Promise.all([loading, opening]);
    expect(store.getState().ids).toHaveLength(100);
    await store.loadMore();
    const there = server.emails.filter((email) => email.mailboxIds[MAILBOX.projects]).map((email) => email.id);
    expect([...store.getState().ids].sort()).toEqual(there.sort());
  });
});

describe("opening a linked message", () => {
  it("opens it in its folder, selected and known though past the first page, and keeps it through a refresh", async () => {
    const { store, server } = await started();
    const old = idOf(server, "Factura octubre");
    fill(server, MAILBOX.archive);
    expect(await store.reveal(old)).toBe("opened");
    expect(store.getState()).toMatchObject({ mailboxId: MAILBOX.archive, selectedId: old, selection: [old] });
    expect(store.getState().ids).not.toContain(old);
    server.mutateEmails((emails) => emails.map((email) => (email.id === old ? { ...email, keywords: { $flagged: true } } : email)));
    await store.refresh();
    expect(store.getState()).toMatchObject({ selectedId: old, selection: [old] });
    expect(store.getState().emails[old]!.keywords).toEqual({ $flagged: true });
  });

  it("lets commands act on it, and opens no other message when it goes", async () => {
    const { store, server } = await started();
    const old = idOf(server, "Factura octubre");
    fill(server, MAILBOX.archive);
    await store.reveal(old);
    await store.setKeyword([old], "$flagged", true);
    expect(server.emails.find((email) => email.id === old)!.keywords.$flagged).toBe(true);
    expect(await store.move([old], MAILBOX.trash)).toMatchObject({ ids: [old] });
    expect(server.emails.find((email) => email.id === old)!.mailboxIds).toEqual({ [MAILBOX.trash]: true });
    expect(store.getState().selectedId).toBeNull();
  });

  it("keeps a long list that is open, and replaces one still on its way", async () => {
    const { store, server } = await started();
    const linked = idOf(server, "Factura octubre");
    fill(server, MAILBOX.archive);
    fill(server, MAILBOX.projects);
    await store.openMailbox(MAILBOX.archive);
    await store.loadMore();
    const { ids } = store.getState();
    expect(ids.length).toBeGreaterThan(100);
    expect(await store.reveal(linked)).toBe("opened");
    expect(store.getState().ids).toEqual(ids);

    // Another folder is loading when the link is followed, and its list comes after the link opened.
    const real = server.handle.bind(server);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    server.handle = async (url: string, init?: RequestInit) => {
      const answer = await real(url, init);
      if (String(init?.body).includes(`"inMailbox":"${MAILBOX.projects}"`)) await held;
      return answer;
    };
    const opening = store.openMailbox(MAILBOX.projects);
    expect(await store.reveal(linked)).toBe("opened");
    const shown = store.getState().ids;
    release();
    await opening;
    expect(store.getState()).toMatchObject({ mailboxId: MAILBOX.archive, selectedId: linked, ids: shown, loadingMore: false });
  });

  it("knows at once that what it opens, and what a card shows, is a note", async () => {
    const { store, server } = await started();
    const brief = idOf(server, "[Brief] Contract review with Lucía, Thursday 10:00");
    const ready = new Promise<void>((resolve) => store.noteContext.subscribe(() => store.noteContext.getState().status === "ready" && resolve()));
    store.noteContext.open(idOf(server, "Revisión del contrato de hosting 2027"));
    await ready;
    expect(store.areNotes([brief])).toBe(true);
    const other = await started();
    expect(await other.store.reveal(brief)).toBe("opened");
    expect(other.store.areNotes([brief])).toBe(true);
  });

  it("is gone when the list that is open learns so while it is asked for", async () => {
    const { store, server } = await started();
    const linked = idOf(server, "Factura octubre");
    await store.openMailbox(MAILBOX.archive);
    const real = server.handle.bind(server);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    server.handle = async (url: string, init?: RequestInit) => {
      const answer = await real(url, init);
      if (first && String(init?.body).includes(`"ids":["${linked}"]`)) {
        first = false;
        await held;
      }
      return answer;
    };
    const revealing = store.reveal(linked);
    await Promise.resolve();
    server.mutateEmails((emails) => emails.filter((email) => email.id !== linked));
    await store.refresh();
    release();
    expect(await revealing).toBe("gone");
    expect(store.getState().selectedId).toBeNull();
  });

  it("fails, and is not called gone, when the message moves at every look", async () => {
    const { store, server, errors } = await started();
    const linked = idOf(server, "Factura octubre");
    const real = server.handle.bind(server);
    server.handle = async (url: string, init?: RequestInit) => {
      if (String(init?.body).includes("Email/query")) move(server, linked, String(init?.body).includes(`"inMailbox":"${MAILBOX.archive}"`) ? MAILBOX.projects : MAILBOX.archive);
      return real(url, init);
    };
    expect(await store.reveal(linked)).toBe("failed");
    expect(errors).toHaveLength(1);
  });

  it("is let go once another is selected, or it leaves the folder", async () => {
    const { store, server } = await started();
    const linked = idOf(server, "Factura octubre");
    await store.reveal(linked);
    store.select(store.getState().ids.find((id) => id !== linked)!);
    store.select(linked);
    move(server, linked, MAILBOX.trash);
    await store.refresh();
    expect(store.getState().selectedId).toBeNull();

    // Past the first page, and moved by another session.
    const deep = idOf(server, "Confirmación de reserva VMD-48213 · Valencia");
    const folder = Object.keys(server.emails.find((email) => email.id === deep)!.mailboxIds)[0]!;
    fill(server, folder);
    await store.reveal(deep);
    expect(store.getState().selectedId).toBe(deep);
    move(server, deep, folder === MAILBOX.trash ? MAILBOX.archive : MAILBOX.trash);
    await store.refresh();
    expect(store.getState().selectedId).toBeNull();
  });

  it.each(["opened again", "read further", "changed elsewhere in it"])("is let go once it leaves the folder while that is %s", async (how) => {
    const { store, server, answering } = await started();
    const linked = idOf(server, "Factura octubre");
    fill(server, MAILBOX.archive);
    await store.reveal(linked);
    // A server whose list states do not tell of it.
    const undo = how === "opened again" ? () => {} : answering("Email/query", (answer) => ({ ...answer, queryState: "q" }));
    await store.refresh();
    expect(store.getState().ids).toHaveLength(100);
    // A message that stays in the folder stays selected, also when it is not listed.
    if (how === "opened again") {
      await store.openMailbox(MAILBOX.archive);
      await store.refresh();
      expect(store.getState()).toMatchObject({ selectedId: linked, selection: [linked] });
    }
    server.mutateEmails((emails) => emails.filter((email) => email.id !== linked));
    if (how === "opened again") await store.openMailbox(MAILBOX.archive);
    else if (how === "read further") await store.loadMore();
    else await store.setKeyword([store.getState().ids[0]!], "$flagged", true);
    await store.refresh();
    expect(store.getState()).toMatchObject({ selectedId: null, selection: [] });
    undo();
  });

  it.each(["read further", "changed elsewhere in it"])("shows what another session changed in a listed row while its folder was %s", async (how) => {
    const { store, server, answering } = await started();
    fill(server, MAILBOX.archive);
    // A server whose list states do not tell of flags.
    const undo = answering("Email/query", (answer) => ({ ...answer, queryState: "q" }));
    await store.openMailbox(MAILBOX.archive);
    const [row, other] = store.getState().ids as [string, string];
    server.mutateEmails((emails) => emails.map((email) => (email.id === row ? { ...email, keywords: { $flagged: true } } : email)));
    if (how === "read further") await store.loadMore();
    else await store.setKeyword([other], "$flagged", true);
    await store.refresh();
    expect(store.getState().emails[row]!.keywords).toEqual({ $flagged: true });
    undo();
  });

  it.each(["read further", "opened again"])("shows what changed in a listed row though an older answer, for its folder %s, came after", async (how) => {
    const { store, server, answering, holding } = await started();
    const linked = idOf(server, "Factura octubre");
    fill(server, MAILBOX.archive);
    const undo = answering("Email/query", (answer) => ({ ...answer, queryState: "q" }));
    await store.reveal(linked);
    await store.refresh();
    const row = how === "read further" ? `E${MAILBOX.archive}110` : store.getState().ids[0]!;
    const release = holding();
    const late = how === "read further" ? store.loadMore() : store.openMailbox(MAILBOX.archive);
    const answered = await release.reached;
    server.mutateEmails((emails) => emails.map((email) => (email.id === row ? { ...email, keywords: { $flagged: true } } : email)));
    await store.refresh();
    answered();
    await late;
    expect(store.getState().emails[row]!.keywords).toEqual({});
    await store.refresh();
    expect(store.getState().emails[row]!.keywords).toEqual({ $flagged: true });
    undo();
  });

  it("is let go when it left while a refresh that did not know of it was under way", async () => {
    const { store, server, holding } = await started();
    const linked = idOf(server, "Factura octubre");
    fill(server, MAILBOX.archive);
    await store.openMailbox(MAILBOX.archive);
    // The link's answer is from before the message went, the refresh from after.
    const link = holding();
    const revealing = store.reveal(linked);
    const openLink = await link.reached;
    server.mutateEmails((emails) => emails.filter((email) => email.id !== linked));
    const poll = holding(2);
    const refreshing = store.refresh();
    const endPoll = await poll.reached;
    openLink();
    expect(await revealing).toBe("opened");
    endPoll();
    await refreshing;
    await store.refresh();
    expect(store.getState().selectedId).toBeNull();
  });

  it("is read again only when something changed", async () => {
    const { store, server, client } = await started();
    const linked = idOf(server, "Factura octubre");
    fill(server, MAILBOX.archive);
    await store.reveal(linked);
    const send = vi.spyOn(client, "send");
    /** How many requests a refresh sends: one to ask, one more to read. */
    const requests = async () => {
      send.mockClear();
      await store.refresh();
      return send.mock.calls.length;
    };
    expect(await requests()).toBe(1);
    server.mutateEmails((emails) => emails.map((email) => (email.id === linked ? { ...email, keywords: { $flagged: true } } : email)));
    expect(await requests()).toBe(2);
    expect(await requests()).toBe(1);
    await store.openMailbox(MAILBOX.archive);
    expect(await requests()).toBe(1);
    expect(store.getState().ids).not.toContain(linked);
    await store.loadMore();
    expect(store.getState().ids).toContain(linked);
    expect(await requests()).toBe(1);
    // None is pinned.
    store.select(store.getState().ids[0]!);
    server.mutateEmails((emails) => emails.map((email) => (email.id === linked ? { ...email, keywords: {} } : email)));
    expect(await requests()).toBe(2);
    expect(await requests()).toBe(1);
    expect(store.getState().emails[linked]!.keywords).toEqual({});
    server.mutateEmails((emails) => emails.map((email) => (email.id === linked ? { ...email, keywords: { $flagged: true } } : email)));
    await store.openMailbox(MAILBOX.archive);
    expect(await requests()).toBe(1);
  });

  it("opens it where it is now, and nothing when it is gone", async () => {
    const { store, server } = await started();
    const linked = idOf(server, "Factura octubre");
    move(server, linked, MAILBOX.projects);
    expect(await store.reveal(linked)).toBe("opened");
    expect(store.getState().mailboxId).toBe(MAILBOX.projects);
    server.mutateEmails((emails) => emails.filter((email) => email.id !== linked));
    expect(await store.reveal(linked)).toBe("gone");
    expect(store.getState().mailboxId).toBe(MAILBOX.projects);
  });

  it("gives way to a folder, message or search the user picks meanwhile, or to anything else they do", async () => {
    const { store, server } = await started();
    const linked = idOf(server, "Factura octubre");
    const revealing = store.reveal(linked);
    const opening = store.openMailbox(MAILBOX.projects);
    expect(await revealing).toBe("superseded");
    await opening;
    expect(store.getState()).toMatchObject({ mailboxId: MAILBOX.projects, selectedId: null });

    const picked = store.getState().ids[0]!;
    const again = store.reveal(linked);
    store.select(picked);
    expect(await again).toBe("superseded");
    expect(store.getState()).toMatchObject({ mailboxId: MAILBOX.projects, selectedId: picked });
    const third = store.reveal(linked);
    store.selectAll();
    expect(await third).toBe("superseded");

    await store.setSearch("hosting");
    const fourth = store.reveal(linked);
    await store.setSearch("");
    expect(await fourth).toBe("superseded");
    const fifth = store.reveal(linked);
    store.cancelLink();
    expect(await fifth).toBe("superseded");
    expect(store.getState()).toMatchObject({ mailboxId: MAILBOX.projects, selectedId: null, search: "" });
  });

  it("is not stopped by a folder emptied or deleted before, whose end comes late", async () => {
    const { store, server, onceAfter } = await started();
    const linked = idOf(server, "Factura octubre");
    await store.openMailbox(MAILBOX.trash);
    let revealing: ReturnType<typeof store.reveal> | undefined;
    onceAfter("Email/set", () => void (revealing = store.reveal(linked)));
    await store.emptyMailbox(MAILBOX.trash);
    expect(await revealing).toBe("opened");
    expect(store.getState()).toMatchObject({ mailboxId: MAILBOX.archive, selectedId: linked });
  });

  it("reports that it could not be asked for, and stays, with its search", async () => {
    const { store, server, answering, errors } = await started();
    const linked = idOf(server, "Factura octubre");
    await store.setSearch("hosting");
    const ids = store.getState().ids;
    const opening = vi.fn();
    const undo = answering("Email/get", null);
    expect(await store.reveal(linked, opening)).toBe("failed");
    undo();
    expect(errors).toHaveLength(1);
    expect(await store.reveal("nowhere", opening)).toBe("gone");
    expect(opening).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({ mailboxId: MAILBOX.inbox, search: "hosting", ids });
    expect(await store.reveal(linked, opening)).toBe("opened");
    expect(opening).toHaveBeenCalledTimes(1);
  });

  it("opens a message that another session moves meanwhile where it went, and one it deletes not at all", async () => {
    const { store, server, onceAfter } = await started();
    const linked = idOf(server, "Factura octubre");
    onceAfter("Email/get", () => move(server, linked, MAILBOX.trash));
    expect(await store.reveal(linked)).toBe("opened");
    expect(store.getState()).toMatchObject({ mailboxId: MAILBOX.trash, selectedId: linked });
    await store.openMailbox(MAILBOX.inbox);
    onceAfter("Email/get", () => server.mutateEmails((emails) => emails.filter((email) => email.id !== linked)));
    expect(await store.reveal(linked)).toBe("gone");
    expect(store.getState()).toMatchObject({ mailboxId: MAILBOX.inbox, selectedId: null });
  });

  it("ends with its time, even when its requests do not, and opens nothing after that", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { store, server, errors } = await started();
      const linked = idOf(server, "Factura octubre");
      const real = server.handle.bind(server);
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      let reached: () => void = () => {};
      const asked = new Promise<void>((resolve) => (reached = resolve));
      server.handle = async (url: string, init?: RequestInit) => {
        const answer = await real(url, init);
        if (String(init?.body).includes("Email/query")) {
          reached();
          await held;
        }
        return answer;
      };
      const revealing = store.reveal(linked);
      await asked;
      vi.advanceTimersByTime(LINK_TIMEOUT_MS - 1);
      expect(errors).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(await revealing).toBe("failed");
      expect(errors).toHaveLength(1);
      release();
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(store.getState()).toMatchObject({ mailboxId: MAILBOX.inbox, selectedId: null });
      // In time, the same opens.
      server.handle = real;
      expect(await store.reveal(linked)).toBe("opened");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays after a move of it that failed", async () => {
    const { store, server } = await started();
    const linked = idOf(server, "Factura octubre");
    fill(server, MAILBOX.archive);
    await store.reveal(linked);
    const real = server.handle.bind(server);
    server.handle = async (url: string, init?: RequestInit) => (String(init?.body).includes("Email/set") ? new Response(null, { status: 500 }) : real(url, init));
    expect(await store.move([linked], MAILBOX.trash)).toBeNull();
    server.handle = real;
    await store.refresh();
    server.mutateEmails((emails) => emails.map((email) => (email.id === linked ? { ...email, keywords: { $flagged: true } } : email)));
    await store.refresh();
    expect(store.getState().selectedId).toBe(linked);
  });

  it("keeps the list's row when it is newer than what the link asked for", async () => {
    const { store, server, onceAfter } = await started();
    const linked = idOf(server, "Factura octubre");
    onceAfter("Email/get", () => server.mutateEmails((emails) => emails.map((email) => (email.id === linked ? { ...email, keywords: { $flagged: true } } : email))));
    await store.reveal(linked);
    expect(store.getState().ids).toContain(linked);
    expect(store.getState().emails[linked]!.keywords).toEqual({ $flagged: true });
  });
});
