import { describe, expect, it, vi } from "vitest";
import { ACCOUNT_ID } from "../mock/data.ts";
import { MAILBOX, mockClient } from "../test/mockClient.ts";
import { MailStore } from "./store.ts";

/** Moves and deletions that fail (store.ts, "Changes", rules 1 to 3). */

async function started() {
  const { client, server } = mockClient();
  const store = new MailStore(client, ACCOUNT_ID);
  const errors: unknown[] = [];
  store.setErrorHandler((error) => errors.push(error));
  await store.start();
  /** The next Email/set waits for `fail`, then fails; the server never sees it. */
  const holdNextChange = () => {
    const send = client.send.bind(client);
    let fail: () => void = () => {};
    client.send = async (calls, signal) => {
      if (!calls.some(([name]) => name === "Email/set")) return send(calls, signal);
      client.send = send;
      await new Promise<void>((resolve) => (fail = resolve));
      throw new Error("no network");
    };
    return () => fail();
  };
  const inbox = server.emails.filter((email) => email.mailboxIds[MAILBOX.inbox]).map((email) => email.id);
  return { store, server, errors, holdNextChange, inbox };
}

describe("a change that fails", () => {
  it("leaves the folder opened meanwhile as it is: its messages are not the other folder's to delete", async () => {
    const { store, server, errors, holdNextChange, inbox } = await started();
    const fail = holdNextChange();
    const moving = store.move([inbox[0]!], MAILBOX.archive);
    await store.openMailbox(MAILBOX.trash);
    const trash = store.getState().ids;
    fail();
    expect(await moving).toBeNull();
    expect(errors).toHaveLength(1);
    expect(store.getState().ids).toEqual(trash);
    await store.destroy([...store.getState().ids]);
    expect(server.emails.filter((email) => email.mailboxIds[MAILBOX.inbox]).map((email) => email.id)).toEqual(inbox);
  });

  it("puts the rows, the counts and the selection back in the folder still open", async () => {
    const { store, holdNextChange, inbox } = await started();
    const before = store.getState();
    store.select(inbox[0]!);
    const fail = holdNextChange();
    const destroying = store.destroy([inbox[0]!]);
    await vi.waitFor(() => expect(store.getState().ids).not.toContain(inbox[0]));
    expect(store.getState().total).toBe(before.total - 1);
    fail();
    expect(await destroying).toBe(0);
    expect(store.getState()).toMatchObject({ ids: before.ids, total: before.total, selectedId: inbox[0], selection: [inbox[0]] });
    expect(store.getState().mailboxes.find((mailbox) => mailbox.id === MAILBOX.inbox)?.totalEmails).toBe(before.mailboxes.find((mailbox) => mailbox.id === MAILBOX.inbox)?.totalEmails);
  });

  it("keeps what the user selected since", async () => {
    const { store, holdNextChange, inbox } = await started();
    store.select(inbox[0]!);
    const fail = holdNextChange();
    const moving = store.move([inbox[0]!], MAILBOX.archive);
    store.select(inbox[5]!);
    fail();
    await moving;
    expect(store.getState()).toMatchObject({ selectedId: inbox[5], selection: [inbox[5]] });
    expect(store.getState().ids).toContain(inbox[0]);
  });

  it("shows again, after an undo that failed, what the server has", async () => {
    const { store, server, holdNextChange, inbox } = await started();
    const receipt = (await store.move([inbox[0]!], MAILBOX.archive))!;
    await vi.waitFor(() => expect(store.getState().mailboxes.find((mailbox) => mailbox.id === MAILBOX.archive)?.totalEmails).toBe(server.emails.filter((email) => email.mailboxIds[MAILBOX.archive]).length));
    const fail = holdNextChange();
    const undoing = store.undoMove(receipt);
    expect(store.getState().ids).toContain(inbox[0]);
    fail();
    await undoing;
    expect(store.getState().ids).not.toContain(inbox[0]);
  });

  it("shows what the server has after two that failed at once, though nothing changed there", async () => {
    const { store, holdNextChange, inbox } = await started();
    const before = store.getState();
    const failMove = holdNextChange();
    const moving = store.move([inbox[0]!], MAILBOX.archive);
    const failDestroy = holdNextChange();
    const destroying = store.destroy([inbox[1]!]);
    await vi.waitFor(() => expect(store.getState().ids).not.toContain(inbox[1]));
    failMove();
    await moving;
    failDestroy();
    await destroying;
    const counts = (mailboxes: typeof before.mailboxes) => mailboxes.map((mailbox) => [mailbox.name, mailbox.totalEmails, mailbox.unreadEmails]);
    await vi.waitFor(() => {
      expect(store.getState().ids).toEqual(before.ids);
      expect(counts(store.getState().mailboxes)).toEqual(counts(before.mailboxes));
    });
  });

  it("shows again a message the server refuses to move", async () => {
    const { client, server } = mockClient();
    const store = new MailStore(client, ACCOUNT_ID);
    const errors: unknown[] = [];
    store.setErrorHandler((error) => errors.push(error));
    await store.start();
    const id = store.getState().ids[0]!;
    const send = client.send.bind(client);
    client.send = async (calls, signal) => {
      if (!calls.some(([name]) => name === "Email/set")) return send(calls, signal);
      return { get: () => ({ newState: "e", notUpdated: { [id]: { type: "forbidden" } } }) } as never;
    };
    expect(await store.move([id], MAILBOX.archive)).toBeNull();
    expect(errors).toHaveLength(1);
    await vi.waitFor(() => expect(store.getState().ids).toContain(id));
    expect(server.emails.find((email) => email.id === id)!.mailboxIds).toEqual({ [MAILBOX.inbox]: true });
  });
});

describe("what was read before a change ended", () => {
  /** Holds the next request that calls `method` (its answer, once the server gave it, or the request), until released. */
  function hold(client: ReturnType<typeof mockClient>["client"], method: string, what: "request" | "answer") {
    const send = client.send.bind(client);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let sent: () => void = () => {};
    const reached = new Promise<void>((resolve) => (sent = resolve));
    let waiting = true;
    client.send = async (calls, signal) => {
      if (!waiting || !calls.some(([name]) => name === method)) return send(calls, signal);
      waiting = false;
      const answer = what === "answer" ? await send(calls, signal) : null;
      sent();
      await held;
      return answer ?? send(calls, signal);
    };
    return { release, reached };
  }

  it.each(["a refresh", "the folder opened again", "a link to another message there"])("does not bring back a message moved out of Deleted: %s", async (reader) => {
    const { client, server } = mockClient();
    const store = new MailStore(client, ACCOUNT_ID);
    await store.start();
    await store.openMailbox(MAILBOX.trash);
    const [id, other] = store.getState().ids as [string, string];
    if (reader.startsWith("a link")) await store.openMailbox(MAILBOX.trash, "nothing has this");
    const change = hold(client, "Email/set", "request");
    const moving = reader.startsWith("a link") ? store.undoMove({ ids: [id], from: MAILBOX.inbox, to: MAILBOX.trash }) : store.move([id], MAILBOX.inbox);
    await change.reached;
    // Read while the server still has it there, answered after the move is over.
    const read = hold(client, "Email/query", "answer");
    const reading = reader === "a refresh" ? store.refresh() : reader.startsWith("a link") ? store.reveal(other) : store.openMailbox(MAILBOX.trash);
    await read.reached;
    change.release();
    await moving;
    await vi.waitFor(() => expect(server.emails.find((email) => email.id === id)!.mailboxIds).toEqual({ [MAILBOX.inbox]: true }));
    read.release();
    await reading;
    await vi.waitFor(() => expect(store.getState().ids).not.toContain(id));
    expect(store.getState().ids.length).toBeGreaterThan(0);
  });

  it("does not undo a flag", async () => {
    const { client } = mockClient();
    const store = new MailStore(client, ACCOUNT_ID);
    await store.start();
    const id = store.getState().ids.find((candidate) => !store.getState().emails[candidate]!.keywords.$flagged)!;
    const change = hold(client, "Email/set", "request");
    const flagging = store.setKeyword([id], "$flagged", true);
    await change.reached;
    // Opened again, which reads the rows whatever their state says.
    const read = hold(client, "Email/query", "answer");
    const reading = store.openMailbox(MAILBOX.inbox);
    await read.reached;
    change.release();
    await flagging;
    read.release();
    await reading;
    expect(store.getState().emails[id]!.keywords.$flagged).toBe(true);
  });

  it("is not deleted for good from a folder it is not in, whatever the list says", async () => {
    const { client, server } = mockClient();
    const store = new MailStore(client, ACCOUNT_ID);
    const errors: unknown[] = [];
    store.setErrorHandler((error) => errors.push(error));
    await store.start();
    await store.openMailbox(MAILBOX.trash);
    const [restored, other] = store.getState().ids;
    // Another session puts one back in the inbox.
    server.mutateEmails((emails) => emails.map((email) => (email.id === restored ? { ...email, mailboxIds: { [MAILBOX.inbox]: true } } : email)));
    expect(await store.destroy([restored!])).toBe(0);
    await vi.waitFor(() => expect(store.getState().ids).not.toContain(restored));
    expect(await store.destroy([restored!, other!])).toBe(1);
    expect(server.emails.some((email) => email.id === restored)).toBe(true);
    expect(server.emails.some((email) => email.id === other)).toBe(false);
    // Nor when the server cannot be asked.
    const left = store.getState().ids[0]!;
    const send = client.send.bind(client);
    client.send = () => Promise.reject(new Error("no network"));
    expect(await store.destroy([left])).toBe(0);
    client.send = send;
    expect(errors).toHaveLength(1);
    expect(server.emails.some((email) => email.id === left)).toBe(true);
  });
});

describe("a long list", () => {
  async function long() {
    const { client, server } = mockClient();
    const sample = server.emails[0]!;
    server.mutateEmails((emails) => [
      ...emails,
      ...Array.from({ length: 420 }, (_, i) => ({ ...sample, id: `Efill${i}`, threadId: `Tfill${i}`, mailboxIds: { [MAILBOX.archive]: true as const }, receivedAt: new Date(Date.now() - i * 1000).toISOString() })),
    ]);
    const store = new MailStore(client, ACCOUNT_ID);
    store.setErrorHandler(() => {});
    await store.start();
    await store.openMailbox(MAILBOX.archive);
    for (let i = 0; i < 3; i++) await store.loadMore();
    expect(store.getState().ids).toHaveLength(400);
    return { client, server, store };
  }

  it("keeps its rows and what is selected through a refresh, a change that fails and one that works", async () => {
    const { client, server, store } = await long();
    const before = store.getState().ids;
    store.select("Efill399");
    server.mutateEmails((emails) => emails.map((email) => (email.id === "Efill1" ? { ...email, keywords: { $flagged: true } } : email)));
    await store.refresh();
    expect(store.getState()).toMatchObject({ ids: before, selectedId: "Efill399" });

    const send = client.send.bind(client);
    client.send = (calls, signal) => (calls.some(([name]) => name === "Email/set") ? Promise.reject(new Error("no network")) : send(calls, signal));
    const reads = vi.spyOn(store, "refresh");
    await store.move(["Efill0"], MAILBOX.trash);
    await reads.mock.results.at(-1)!.value;
    expect(store.getState()).toMatchObject({ ids: before, selectedId: "Efill399" });

    client.send = send;
    await store.move(["Efill0"], MAILBOX.trash);
    await reads.mock.results.at(-1)!.value;
    expect(store.getState().ids).toEqual([...before.slice(1), "Efill400"]);
    expect(store.getState().selectedId).toBe("Efill399");
  });

  it("is read again from the start when it changes between two pages", async () => {
    const { client, server, store } = await long();
    const before = store.getState().ids;
    let added = 0;
    const add = () => server.mutateEmails((emails) => [...emails, { ...server.emails[0]!, id: `Enew${++added}`, threadId: `Tnew${added}`, mailboxIds: { [MAILBOX.archive]: true as const }, receivedAt: new Date(Date.now() + 1000).toISOString() }]);
    const send = client.send.bind(client);
    let queries = 0;
    client.send = async (calls, signal) => {
      if (calls.some(([name]) => name === "Email/query") && ++queries === 2) add();
      return send(calls, signal);
    };
    server.mutateEmails((emails) => emails.map((email) => (email.id === "Efill1" ? { ...email, keywords: { $flagged: true } } : email)));
    await store.refresh();
    expect(queries).toBe(4);
    expect(store.getState().ids).toEqual(["Enew1", ...before.slice(0, 399)]);

    // The same for its next page, which comes for another version of it.
    queries = 2;
    add();
    await store.loadMore();
    const there = server.emails.filter((email) => email.mailboxIds[MAILBOX.archive]).map((email) => email.id);
    expect(there.length).toBeGreaterThan(422);
    expect([...store.getState().ids].sort()).toEqual(there.sort());
  });

  it("keeps its last row, selected meanwhile, when the server refuses to move the first", async () => {
    const { client, store } = await long();
    const before = store.getState().ids;
    const send = client.send.bind(client);
    client.send = async (calls, signal) => {
      if (!calls.some(([name]) => name === "Email/set")) return send(calls, signal);
      store.select("Efill399");
      return { get: () => ({ newState: "e", notUpdated: { Efill0: { type: "forbidden" } } }) } as never;
    };
    const reads = vi.spyOn(store, "refresh");
    await store.move(["Efill0"], MAILBOX.trash);
    await reads.mock.results.at(-1)!.value;
    expect(store.getState()).toMatchObject({ ids: before, selectedId: "Efill399" });
  });
});
