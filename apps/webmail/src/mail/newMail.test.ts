import { describe, expect, it, vi } from "vitest";
import { ACCOUNT_ID, arrivingEmail } from "../mock/data.ts";
import { MAILBOX, mockClient } from "../test/mockClient.ts";
import { jmapNewMailReader, NewMailWatcher, type Arrival, type Created, type NewMailAnswer, type NewMailWatcherOptions } from "./newMail.ts";

const NOW = Date.parse("2026-12-15T12:00:00Z");

/** A watcher on a hand-driven clock; `answers` answer its reads in order. */
function watcher(read: NewMailWatcherOptions["read"]) {
  const shown: Arrival[][] = [];
  let now = NOW;
  const timers: { at: number; run: () => void; done: boolean }[] = [];
  const instance = new NewMailWatcher({
    read,
    show: (arrivals) => shown.push(arrivals),
    now: () => now,
    intervalMs: 30_000,
    timeoutMs: 20_000,
    setTimer: (run, ms) => {
      const timer = { at: now + ms, run, done: false };
      timers.push(timer);
      return () => {
        timer.done = true;
      };
    },
  });
  const advance = async (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = timers.filter((timer) => !timer.done && timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = Math.max(now, due.at);
      due.done = true;
      due.run();
      for (let i = 0; i < 10; i++) await Promise.resolve();
    }
    now = until;
  };
  return { instance, shown, advance };
}

function created(id: string, overrides: Partial<{ inbox: boolean; seen: boolean; receivedAt: string }> = {}): Created {
  return {
    id,
    from: [{ name: "Ana", email: "ana@example.com" }],
    subject: `About ${id}`,
    receivedAt: overrides.receivedAt ?? new Date(NOW + 1000).toISOString(),
    mailboxIds: { [overrides.inbox === false ? "other" : "inbox"]: true },
    keywords: overrides.seen ? { $seen: true } : {},
  };
}

describe("NewMailWatcher", () => {
  it("shows unread mail that came into the Inbox after it started, once", async () => {
    const answers: NewMailAnswer[] = [
      { kind: "start", state: "1", newest: new Date(NOW - 60_000).toISOString() },
      { kind: "changes", state: "3", hasMore: false, inbox: "inbox", created: [created("A"), created("B", { seen: true }), created("C", { inbox: false })] },
      { kind: "changes", state: "4", hasMore: false, inbox: "inbox", created: [created("A")] },
    ];
    const read = vi.fn(async (_since: string | null, _signal: AbortSignal) => answers.shift()!);
    const { instance, shown, advance } = watcher(read);
    instance.start();
    await advance(0);
    await advance(30_000);
    await advance(30_000);
    expect(read.mock.calls.map(([since]) => since)).toEqual([null, "1", "3"]);
    expect(shown.map((arrivals) => arrivals.map((arrival) => arrival.id))).toEqual([["A"]]);
  });

  it("asks again at once while the server has more changes", async () => {
    const answers: NewMailAnswer[] = [
      { kind: "start", state: "1", newest: null },
      { kind: "changes", state: "2", hasMore: true, inbox: "inbox", created: [created("A")] },
      { kind: "changes", state: "3", hasMore: false, inbox: "inbox", created: [created("B")] },
    ];
    const read = vi.fn(async (_since: string | null, _signal: AbortSignal) => answers.shift()!);
    const { instance, shown, advance } = watcher(read);
    instance.start();
    await advance(0);
    await advance(30_000);
    expect(read.mock.calls.map(([since]) => since)).toEqual([null, "1", "2"]);
    expect(shown.flat().map((arrival) => arrival.id)).toEqual(["A", "B"]);
  });

  it("does not show mail imported with an old date into an empty Inbox", async () => {
    const answers: NewMailAnswer[] = [
      { kind: "start", state: "1", newest: null },
      { kind: "changes", state: "9", hasMore: false, inbox: "inbox", created: [created("old", { receivedAt: "2019-03-01T10:00:00Z" }), created("new")] },
    ];
    const { instance, shown, advance } = watcher(async () => answers.shift()!);
    instance.start();
    await advance(0);
    await advance(30_000);
    expect(shown.flat().map((arrival) => arrival.id)).toEqual(["new"]);
  });

  it("does not show mail older than a day, when the Inbox's newest is older still", async () => {
    const answers: NewMailAnswer[] = [
      { kind: "start", state: "1", newest: new Date(NOW - 3 * 86_400_000).toISOString() },
      { kind: "changes", state: "2", hasMore: false, inbox: "inbox", created: [created("imported", { receivedAt: new Date(NOW - 2 * 86_400_000).toISOString() })] },
    ];
    const { instance, shown, advance } = watcher(async () => answers.shift()!);
    instance.start();
    await advance(0);
    await advance(30_000);
    expect(shown).toEqual([]);
  });

  it("goes on after its time limit when the request never answers, and ignores the late answer", async () => {
    const late: ((answer: NewMailAnswer) => void)[] = [];
    const read = vi.fn((since: string | null, _signal: AbortSignal) =>
      since === null && read.mock.calls.length === 1 ? new Promise<NewMailAnswer>((resolve) => late.push(resolve)) : Promise.resolve<NewMailAnswer>({ kind: "start", state: "5", newest: null }),
    );
    const { instance, advance } = watcher(read);
    instance.start();
    await advance(0);
    expect(read).toHaveBeenCalledTimes(1);
    // Past the limit: the request is aborted and, although it never settles, a new one follows at the next tick.
    await advance(20_000);
    expect(read.mock.calls[0]![1].aborted).toBe(true);
    await advance(30_000);
    expect(read).toHaveBeenCalledTimes(2);
    late[0]!({ kind: "start", state: "1", newest: null });
    await advance(30_000);
    expect(read.mock.calls[2]![0]).toBe("5");
  });

  it("shows nothing from a request sent before it was stopped and started again", async () => {
    let answerFirst: (answer: NewMailAnswer) => void = () => {};
    const answers: NewMailAnswer[] = [{ kind: "start", state: "1", newest: null }];
    let call = 0;
    const read = vi.fn((_since: string | null, _signal: AbortSignal) => {
      call++;
      if (call === 2) return new Promise<NewMailAnswer>((resolve) => (answerFirst = resolve));
      return Promise.resolve(answers.shift() ?? { kind: "start" as const, state: "7", newest: null });
    });
    const { instance, shown, advance } = watcher(read);
    instance.start();
    await advance(0);
    await advance(30_000);
    expect(read.mock.calls[1]![0]).toBe("1");
    instance.stop();
    instance.start();
    answerFirst({ kind: "changes", state: "3", hasMore: false, inbox: "inbox", created: [created("A")] });
    await advance(0);
    expect(shown).toEqual([]);
    expect(read.mock.calls.at(-1)![0]).toBeNull();
  });

  it("starts over, showing nothing of the gap, when the server lost the state", async () => {
    const answers: NewMailAnswer[] = [
      { kind: "start", state: "1", newest: null },
      { kind: "lost" },
      { kind: "start", state: "8", newest: null },
      { kind: "changes", state: "9", hasMore: false, inbox: "inbox", created: [created("B")] },
    ];
    const read = vi.fn(async (_since: string | null, _signal: AbortSignal) => answers.shift()!);
    const { instance, shown, advance } = watcher(read);
    instance.start();
    await advance(0);
    await advance(30_000);
    await advance(30_000);
    expect(read.mock.calls.map(([since]) => since)).toEqual([null, "1", null, "8"]);
    expect(shown.flat().map((arrival) => arrival.id)).toEqual(["B"]);
  });
});

describe("jmapNewMailReader", () => {
  it("reads where to start, then the mail created since, from the server", async () => {
    const { server, client } = mockClient();
    const read = jmapNewMailReader(client, ACCOUNT_ID);
    const start = await read(null, new AbortController().signal);
    expect(start.kind).toBe("start");
    if (start.kind !== "start") return;
    expect(start.newest).not.toBeNull();

    const arriving = arrivingEmail(Date.parse(start.newest!) + 60_000);
    server.mutateEmails((emails) => [arriving, ...emails]);
    const changes = await read(start.state, new AbortController().signal);
    expect(changes.kind).toBe("changes");
    if (changes.kind !== "changes") return;
    expect(changes.inbox).toBe(MAILBOX.inbox);
    expect(changes.created.map((email) => email.id)).toEqual([arriving.id]);
    expect(changes.created[0]!.mailboxIds[MAILBOX.inbox]).toBe(true);
    expect(Date.parse(changes.created[0]!.receivedAt)).toBeGreaterThan(Date.parse(start.newest!));
  });

  it("answers lost when the server cannot tell the changes", async () => {
    const { client } = mockClient();
    const read = jmapNewMailReader(client, ACCOUNT_ID);
    expect(await read("not-a-state", new AbortController().signal)).toEqual({ kind: "lost" });
  });
});
