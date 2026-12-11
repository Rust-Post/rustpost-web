import { describe, expect, it } from "vitest";
import { ACCOUNT_ID } from "../mock/data.ts";
import { MAILBOX, mockClient } from "../test/mockClient.ts";
import { MailStore } from "./store.ts";

/** Lets the refresh a change starts end. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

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
    expect(store.getState().ids).not.toContain(inbox[0]);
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
    const { store, holdNextChange, inbox } = await started();
    const receipt = (await store.move([inbox[0]!], MAILBOX.archive))!;
    await settled();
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
    failMove();
    await moving;
    failDestroy();
    await destroying;
    await settled();
    expect(store.getState().ids).toEqual(before.ids);
    const counts = (mailboxes: typeof before.mailboxes) => mailboxes.map((mailbox) => [mailbox.name, mailbox.totalEmails, mailbox.unreadEmails]);
    expect(counts(store.getState().mailboxes)).toEqual(counts(before.mailboxes));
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
    await settled();
    expect(store.getState().ids).toContain(id);
    expect(server.emails.find((email) => email.id === id)!.mailboxIds).toEqual({ [MAILBOX.inbox]: true });
  });
});
