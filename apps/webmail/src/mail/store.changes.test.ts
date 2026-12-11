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
    const failing = new Promise<void>((resolve) => (fail = resolve));
    client.send = async (calls, signal) => {
      if (!calls.some(([name]) => name === "Email/set")) return send(calls, signal);
      client.send = send;
      await failing;
      throw new Error("no network");
    };
    return fail;
  };
  const inbox = server.emails.filter((email) => email.mailboxIds[MAILBOX.inbox]).map((email) => email.id);
  return { store, server, errors, holdNextChange, inbox };
}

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

  it("is read again when it is a flag the server refuses, and once while another change takes long", async () => {
    const { client, server } = mockClient();
    const store = new MailStore(client, ACCOUNT_ID);
    store.setErrorHandler(() => {});
    await store.start();
    const [id, other] = store.getState().ids.filter((candidate) => !store.getState().emails[candidate]!.keywords.$flagged) as [string, string];
    const send = client.send.bind(client);
    let queries = 0;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    client.send = async (calls, signal) => {
      if (calls.some(([name]) => name === "Email/query")) queries++;
      if (!calls.some(([name]) => name === "Email/set")) return send(calls, signal);
      if (JSON.stringify(calls).includes(other)) {
        await held;
        return send(calls, signal);
      }
      // Refused, as another session has flagged it already.
      server.mutateEmails((emails) => emails.map((email) => (email.id === id ? { ...email, keywords: { $flagged: true } } : email)));
      return { get: () => ({ newState: "e", notUpdated: { [id]: { type: "invalidPatch" } } }) } as never;
    };
    const reads = vi.spyOn(store, "refresh");
    const slow = store.setKeyword([other], "$flagged", true);
    await store.setKeyword([id], "$flagged", true);
    await vi.waitFor(() => expect(store.getState().emails[id]!.keywords.$flagged).toBe(true));
    // That read is over, with the other change still under way: there is no other.
    await reads.mock.results.at(-1)!.value;
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(queries).toBe(1);
    release();
    await slow;
    await vi.waitFor(() => expect(store.getState().emails[other]!.keywords.$flagged).toBe(true));
    expect(store.getState().emails[id]!.keywords.$flagged).toBe(true);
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
    await vi.waitFor(() => expect(store.getState().emails[id]!.keywords.$flagged).toBe(true));
  });

  it("does not show a row again that a move took out", async () => {
    const { client, server } = mockClient();
    const store = new MailStore(client, ACCOUNT_ID);
    await store.start();
    const [id, other] = store.getState().ids as [string, string];
    server.mutateEmails((emails) => emails.map((email) => (email.id === other ? { ...email, keywords: { $flagged: true } } : email)));
    const read = hold(client, "Email/query", "answer");
    const reading = store.refresh();
    await read.reached;
    const change = hold(client, "Email/set", "request");
    const moving = store.move([id], MAILBOX.archive);
    await change.reached;
    read.release();
    await reading;
    expect(store.getState().ids).not.toContain(id);
    change.release();
    await moving;
  });

  it.each(["the folder opened", "a refresh"])("is read again when a read came and went within the change: %s", async (reader) => {
    const { client, server } = mockClient();
    const store = new MailStore(client, ACCOUNT_ID);
    await store.start();
    const id = store.getState().ids.find((candidate) => !store.getState().emails[candidate]!.keywords.$flagged)!;
    const change = hold(client, "Email/set", "request");
    const flagging = store.setKeyword([id], "$flagged", true);
    await change.reached;
    if (reader === "a refresh") {
      const other = store.getState().ids.find((candidate) => candidate !== id)!;
      server.mutateEmails((emails) => emails.map((email) => (email.id === other ? { ...email, keywords: { $answered: true } } : email)));
      await store.refresh();
    } else await store.openMailbox(MAILBOX.inbox);
    expect(store.getState().emails[id]!.keywords.$flagged).toBeUndefined();
    change.release();
    await flagging;
    await vi.waitFor(() => expect(store.getState().emails[id]!.keywords.$flagged).toBe(true));
  });

  it("is read again when the next message is marked read before the list is", async () => {
    const { client, server } = mockClient();
    const sample = server.emails[0]!;
    server.mutateEmails((emails) => [
      ...emails,
      ...Array.from({ length: 150 }, (_, i) => ({ ...sample, id: `Efill${i}`, threadId: `Tfill${i}`, keywords: {}, mailboxIds: { [MAILBOX.archive]: true as const }, receivedAt: new Date(Date.now() - i * 1000).toISOString() })),
    ]);
    const store = new MailStore(client, ACCOUNT_ID);
    await store.start();
    await store.openMailbox(MAILBOX.archive);
    const read = hold(client, "Email/query", "answer");
    await store.move(["Efill0"], MAILBOX.trash);
    await read.reached;
    await store.setKeyword(["Efill1"], "$seen", true);
    read.release();
    // The list is full again, with nothing else to ask for it.
    await vi.waitFor(() => expect(store.getState().ids).toHaveLength(100));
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
    // Nor when it is put back between the check and the deletion.
    const second = store.getState().ids[0]!;
    const lookup = hold(client, "Email/get", "answer");
    const late = store.destroy([second]);
    await lookup.reached;
    server.mutateEmails((emails) => emails.map((email) => (email.id === second ? { ...email, mailboxIds: { [MAILBOX.inbox]: true } } : email)));
    lookup.release();
    expect(await late).toBe(0);
    expect(server.emails.some((email) => email.id === second)).toBe(true);
    await vi.waitFor(() => expect(store.getState().ids).not.toContain(second));
    // Nor does it count for a folder opened while the server is asked.
    const third = store.getState().ids[0]!;
    const asked = hold(client, "Email/get", "answer");
    const destroying = store.destroy([third]);
    await asked.reached;
    await store.openMailbox(MAILBOX.inbox);
    const total = () => store.getState().mailboxes.find((mailbox) => mailbox.id === MAILBOX.inbox)!.totalEmails;
    const before = total();
    const set = hold(client, "Email/set", "request");
    asked.release();
    await set.reached;
    expect(total()).toBe(before);
    set.release();
    expect(await destroying).toBe(1);
    await store.openMailbox(MAILBOX.trash);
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

describe("emptying a folder", () => {
  it("does not delete a message put back while it is being emptied", async () => {
    const { client, server } = mockClient();
    const store = new MailStore(client, ACCOUNT_ID);
    await store.start();
    await store.openMailbox(MAILBOX.trash);
    const { ids } = store.getState();
    const listed = hold(client, "Email/query", "answer");
    const emptying = store.emptyMailbox(MAILBOX.trash);
    await listed.reached;
    server.mutateEmails((emails) => emails.map((email) => (email.id === ids[0] ? { ...email, mailboxIds: { [MAILBOX.inbox]: true } } : email)));
    listed.release();
    expect(await emptying).toBe(ids.length - 1);
    expect(server.emails.find((email) => email.id === ids[0])?.mailboxIds).toEqual({ [MAILBOX.inbox]: true });
    expect(server.emails.some((email) => email.mailboxIds[MAILBOX.trash])).toBe(false);
  });
});

describe("emptying a folder in several calls", () => {
  it("says how many went, and that it failed, when a later one does", async () => {
    const { client, server } = mockClient();
    const sample = server.emails[0]!;
    server.mutateEmails((emails) => [
      ...emails.filter((email) => !email.mailboxIds[MAILBOX.trash]),
      ...Array.from({ length: 255 }, (_, i) => ({ ...sample, id: `Efill${i}`, threadId: `Tfill${i}`, mailboxIds: { [MAILBOX.trash]: true as const } })),
    ]);
    const store = new MailStore(client, ACCOUNT_ID);
    const errors: unknown[] = [];
    store.setErrorHandler((error) => errors.push(error));
    await store.start();
    const send = client.send.bind(client);
    let lookups = 0;
    client.send = (calls, signal) => {
      if (calls.length === 1 && calls[0]![0] === "Email/get" && ++lookups === 2) return Promise.reject(new Error("no network"));
      return send(calls, signal);
    };
    expect(await store.emptyMailbox(MAILBOX.trash)).toBe(250);
    expect(errors).toHaveLength(1);
    expect(server.emails.filter((email) => email.mailboxIds[MAILBOX.trash])).toHaveLength(5);
  });
});

describe("deleting many for good", () => {
  it("asks for and deletes no more at once than the server takes, and gives up when mail never stops changing", async () => {
    const { client, server } = mockClient();
    const sample = server.emails[0]!;
    server.mutateEmails((emails) => [
      ...emails.filter((email) => !email.mailboxIds[MAILBOX.trash]),
      ...Array.from({ length: 620 }, (_, i) => ({ ...sample, id: `Efill${i}`, threadId: `Tfill${i}`, mailboxIds: { [MAILBOX.trash]: true as const }, receivedAt: new Date(Date.now() - i * 1000).toISOString() })),
    ]);
    const store = new MailStore(client, ACCOUNT_ID);
    const errors: unknown[] = [];
    store.setErrorHandler((error) => errors.push(error));
    await store.start();
    await store.openMailbox(MAILBOX.trash);
    while (store.getState().ids.length < 620) await store.loadMore();
    const sizes: number[] = [];
    const send = client.send.bind(client);
    const touch = () => server.mutateEmails((emails) => emails.map((email) => (email.id === sample.id ? { ...email } : email)));
    let busy = true;
    client.send = async (calls, signal) => {
      for (const [name, args] of calls) {
        const { ids, destroy } = args as { ids?: string[]; destroy?: string[] };
        if (name === "Email/get" && ids) sizes.push(ids.length);
        if (name === "Email/set" && destroy) {
          sizes.push(destroy.length);
          if (busy) touch();
        }
      }
      return send(calls, signal);
    };
    expect(await store.destroy(["Efill0"])).toBe(0);
    expect(sizes.filter((size) => size === 1).length).toBe(10);
    expect(errors).toHaveLength(1);
    await vi.waitFor(() => expect(store.getState().ids).toContain("Efill0"));
    busy = false;
    sizes.length = 0;
    expect(await store.destroy([...store.getState().ids])).toBe(620);
    expect(Math.max(...sizes.slice(0, 6))).toBeLessThanOrEqual(250);
    expect(server.emails.some((email) => email.mailboxIds[MAILBOX.trash])).toBe(false);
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

  it("is read once, however much changes meanwhile, and shows no row twice", async () => {
    const { client, server, store } = await long();
    const there = () => server.emails.filter((email) => email.mailboxIds[MAILBOX.archive]).map((email) => email.id);
    let added = 0;
    const add = () =>
      server.mutateEmails((emails) => [...emails, { ...server.emails[0]!, id: `Enew${++added}`, threadId: `Tnew${added}`, mailboxIds: { [MAILBOX.archive]: true as const }, receivedAt: new Date(Date.now() + added * 1000).toISOString() }]);
    const send = client.send.bind(client);
    let queries = 0;
    // Mail arrives before every request.
    client.send = async (calls, signal) => {
      if (calls.some(([name]) => name === "Email/query")) queries++;
      add();
      return send(calls, signal);
    };
    const unique = () => {
      const { ids } = store.getState();
      expect(new Set(ids).size).toBe(ids.length);
    };
    await store.refresh();
    expect(queries).toBe(2);
    unique();
    queries = 0;
    await store.loadMore();
    expect(queries).toBeLessThanOrEqual(4);
    expect(store.getState().loadingMore).toBe(false);
    unique();
    // Once nothing changes, the next refresh shows it whole.
    client.send = send;
    await store.refresh();
    unique();
    expect(store.getState().ids.length).toBeGreaterThan(400);
    expect(there()).toEqual(expect.arrayContaining(store.getState().ids));
  });

  it("gets no page that was asked for when it had fewer rows", async () => {
    const { client, store } = await long();
    const set = hold(client, "Email/set", "answer");
    const moving = store.move(store.getState().ids.slice(0, 250), MAILBOX.projects);
    await set.reached;
    // The server has moved them, which the list does not know yet.
    const page = hold(client, "Email/query", "answer");
    const more = store.loadMore();
    await page.reached;
    set.release();
    await moving;
    await vi.waitFor(() => expect(store.getState().ids.length).toBeGreaterThan(150));
    page.release();
    await more;
    const { ids } = store.getState();
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("shows no row twice when its next page comes while a move is on its way", async () => {
    const { client, store } = await long();
    const set = hold(client, "Email/set", "request");
    const moving = store.move(["Efill0"], MAILBOX.trash);
    await set.reached;
    await store.loadMore();
    const { ids } = store.getState();
    expect(new Set(ids).size).toBe(ids.length);
    set.release();
    await moving;
  });

  it("is not read for each of many deletions, and is right after the last", async () => {
    const { client, server, store } = await long();
    const send = client.send.bind(client);
    let running = 0;
    let most = 0;
    client.send = async (calls, signal) => {
      const reads = calls.some(([name]) => name === "Email/query");
      if (reads) most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, reads ? 30 : 1));
      try {
        return await send(calls, signal);
      } finally {
        if (reads) running--;
      }
    };
    const deleting: Promise<unknown>[] = [];
    for (let i = 0; i < 20; i++) {
      deleting.push(store.move([`Efill${i}`], MAILBOX.trash));
      await new Promise((resolve) => setTimeout(resolve, 8));
    }
    await Promise.all(deleting);
    expect(most).toBeLessThanOrEqual(1);
    const there = server.emails
      .filter((email) => email.mailboxIds[MAILBOX.archive])
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .map((email) => email.id);
    await vi.waitFor(() => {
      const { ids } = store.getState();
      expect(ids).toEqual(there.slice(0, ids.length));
      expect(ids.length).toBeGreaterThan(375);
    });
  });

  it("is read as deep as the first of several moves, after the first read failed", async () => {
    const { client, store } = await long();
    const before = store.getState().ids;
    const send = client.send.bind(client);
    const limits: unknown[] = [];
    let failing = true;
    client.send = async (calls, signal) => {
      const query = calls.find(([name]) => name === "Email/query");
      if (query && failing) {
        failing = false;
        // Two more end while this read runs.
        await store.move(["Efill1"], MAILBOX.trash);
        await store.move(["Efill2"], MAILBOX.trash);
        throw new Error("no network");
      }
      if (query) limits.push((query[1] as { limit: number }).limit);
      return send(calls, signal);
    };
    await store.move(["Efill0"], MAILBOX.trash);
    await vi.waitFor(() => expect(store.getState().ids).toEqual([...before.slice(3), "Efill400", "Efill401", "Efill402"]));
    expect(limits[0]).toBe(400);
  });

  it("is not read for a list that is older than the one on screen", async () => {
    const { client, server, store } = await long();
    const read = hold(client, "Email/query", "answer");
    const older = store.refresh();
    await read.reached;
    const added = { ...server.emails[0]!, id: "Enew", threadId: "Tnew", mailboxIds: { [MAILBOX.archive]: true as const }, receivedAt: new Date(Date.now() + 1000).toISOString() };
    server.mutateEmails((emails) => [...emails, added]);
    await store.refresh();
    store.select("Enew");
    // A change to the older one's rows, so that it would be shown.
    read.release();
    await older;
    expect(store.getState()).toMatchObject({ selectedId: "Enew" });
    expect(store.getState().ids).toContain("Enew");
  });

  it("does not make the folder opened after it long", async () => {
    const { client, store } = await long();
    const limits: unknown[] = [];
    const send = client.send.bind(client);
    client.send = (calls, signal) => {
      for (const [name, args] of calls) if (name === "Email/query") limits.push((args as { limit?: number }).limit);
      return send(calls, signal);
    };
    const reads = vi.spyOn(store, "refresh");
    const moving = store.move(["Efill0"], MAILBOX.trash);
    await store.openMailbox(MAILBOX.inbox);
    await moving;
    await reads.mock.results.at(-1)!.value;
    expect(limits.every((limit) => limit === 100)).toBe(true);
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
