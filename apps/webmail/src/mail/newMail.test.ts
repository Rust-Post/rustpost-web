import { describe, expect, it, vi } from "vitest";
import { ACCOUNT_ID, arrivingEmail } from "../mock/data.ts";
import { JmapClient } from "@rustpost/jmap-client";
import { MAILBOX, mockClient } from "../test/mockClient.ts";
import { jmapNewMailReader, NewMailWatcher, type Arrival, type Created, type NewMailAnswer, type NewMailWatcherOptions, type WatchPoint } from "./newMail.ts";

const NOW = Date.parse("2026-12-15T12:00:00Z");

/** A watcher on a hand-driven clock; `answers` answer its reads in order. */
function watcher(
  read: NewMailWatcherOptions["read"],
  onShow: (arrivals: Arrival[]) => void = () => {},
  extra: Partial<NewMailWatcherOptions> = {},
  /** Shared by watchers of several pages. */
  clock = { now: NOW },
) {
  const shown: Arrival[][] = [];
  const timers: { at: number; run: () => void; done: boolean }[] = [];
  const instance = new NewMailWatcher({
    read,
    show: (arrivals) => {
      shown.push(arrivals);
      onShow(arrivals);
    },
    now: () => clock.now,
    ...extra,
    intervalMs: 30_000,
    timeoutMs: 20_000,
    setTimer: (run, ms) => {
      const timer = { at: clock.now + ms, run, done: false };
      timers.push(timer);
      return () => {
        timer.done = true;
      };
    },
  });
  const advance = async (ms: number) => {
    const until = clock.now + ms;
    for (;;) {
      const due = timers.filter((timer) => !timer.done && timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      clock.now = Math.max(clock.now, due.at);
      due.done = true;
      due.run();
      for (let i = 0; i < 10; i++) await Promise.resolve();
    }
    clock.now = until;
  };
  /** Polls and requests due, not yet run. */
  const due = () => timers.filter((timer) => !timer.done);
  return { instance, shown, advance, due };
}

function created(id: string, overrides: Partial<{ inbox: boolean; seen: boolean; receivedAt: string; keywords: Record<string, boolean> }> = {}): Created {
  return {
    id,
    from: [{ name: "Ana", email: "ana@example.com" }],
    subject: `About ${id}`,
    receivedAt: overrides.receivedAt ?? new Date(NOW + 1000).toISOString(),
    mailboxIds: { [overrides.inbox === false ? "other" : "inbox"]: true },
    keywords: { ...(overrides.seen ? { $seen: true } : {}), ...overrides.keywords },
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

  it("goes on when showing fails", async () => {
    let state = 1;
    const read = vi.fn(async (since: string | null, _signal: AbortSignal): Promise<NewMailAnswer> =>
      since === null ? { kind: "start", state: "1", newest: null } : { kind: "changes", state: String(++state), hasMore: false, inbox: "inbox", created: [created(`M${state}`, { receivedAt: new Date(NOW + state * 1000).toISOString() })] },
    );
    let calls = 0;
    const { instance, shown, advance, due } = watcher(read, () => {
      if (++calls === 1) throw new Error("Illegal constructor");
    });
    instance.start();
    await advance(0);
    await advance(30_000);
    expect(due()).toHaveLength(1);
    await advance(30_000);
    expect(shown.flat().map((arrival) => arrival.id)).toEqual(["M2", "M3"]);
  });

  it("is not held back by a message dated in the future", async () => {
    const answers: NewMailAnswer[] = [
      { kind: "start", state: "1", newest: new Date(NOW + 365 * 86_400_000).toISOString() },
      { kind: "changes", state: "2", hasMore: false, inbox: "inbox", created: [created("new", { receivedAt: new Date(NOW + 10_000).toISOString() })] },
    ];
    const { instance, shown, advance } = watcher(async () => answers.shift()!);
    instance.start();
    await advance(0);
    await advance(30_000);
    expect(shown.flat().map((arrival) => arrival.id)).toEqual(["new"]);
  });

  it("leaves out junk and phishing that land in the Inbox, and shows the rest oldest first", async () => {
    const at = (ms: number) => new Date(NOW + ms).toISOString();
    const answers: NewMailAnswer[] = [
      { kind: "start", state: "1", newest: null },
      {
        kind: "changes",
        state: "2",
        hasMore: false,
        inbox: "inbox",
        created: [
          created("later", { receivedAt: at(9_000) }),
          created("spam", { receivedAt: at(5_000), keywords: { $junk: true } }),
          created("phish", { receivedAt: at(6_000), keywords: { $phishing: true } }),
          created("draft", { receivedAt: at(7_000), keywords: { $draft: true } }),
          created("first", { receivedAt: at(2_000) }),
        ],
      },
    ];
    const { instance, shown, advance } = watcher(async () => answers.shift()!);
    instance.start();
    await advance(0);
    await advance(30_000);
    expect(shown.flat().map((arrival) => arrival.id)).toEqual(["first", "later"]);
  });

  it("asks at once when told the network is back, once the first answer is in", async () => {
    const read = vi.fn(async (since: string | null, _signal: AbortSignal): Promise<NewMailAnswer> =>
      since === null ? { kind: "start", state: "1", newest: null } : { kind: "changes", state: "2", hasMore: false, inbox: "inbox", created: [] },
    );
    const { instance, advance } = watcher(read);
    instance.start();
    await advance(0);
    expect(read).toHaveBeenCalledTimes(1);
    instance.check();
    await advance(0);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("waits longer after failures in a row, and as usual after an answer", async () => {
    let fail = true;
    const read = vi.fn(async (_since: string | null, _signal: AbortSignal): Promise<NewMailAnswer> => {
      if (fail) throw new Error("network");
      return { kind: "start", state: "1", newest: null };
    });
    const { instance, advance } = watcher(read);
    instance.start();
    await advance(0); // fails: 1
    await advance(30_000); // fails: 2, next in 60 s
    expect(read).toHaveBeenCalledTimes(2);
    await advance(59_000);
    expect(read).toHaveBeenCalledTimes(2);
    await advance(1_000); // fails: 3, next in 120 s
    for (let i = 0; i < 6; i++) await advance(240_000); // never more than 8 intervals
    const calls = read.mock.calls.length;
    await advance(240_000);
    expect(read.mock.calls.length).toBe(calls + 1);
    fail = false;
    await advance(240_000); // answers
    const answered = read.mock.calls.length;
    await advance(30_000);
    expect(read.mock.calls.length).toBe(answered + 1);
  });

  it("starts a new run without the failures of the one before", async () => {
    const read = vi.fn(async (_since: string | null, _signal: AbortSignal): Promise<NewMailAnswer> => {
      throw new Error("network");
    });
    const { instance, advance } = watcher(read);
    instance.start();
    await advance(0);
    await advance(30_000);
    await advance(60_000);
    await advance(120_000); // four failures in a row
    instance.stop();
    instance.start();
    await advance(0); // fails: the first of this run
    const calls = read.mock.calls.length;
    await advance(30_000);
    expect(read.mock.calls.length).toBe(calls + 1);
  });

  it("does not count, in a new run, the failure of a request of the run before", async () => {
    let calls = 0;
    const read = vi.fn((_since: string | null, _signal: AbortSignal): Promise<NewMailAnswer> => {
      calls++;
      // The first never answers; the next ones fail.
      return calls === 1 ? new Promise<NewMailAnswer>(() => {}) : Promise.reject(new Error("network"));
    });
    const { instance, advance } = watcher(read);
    instance.start();
    await advance(0);
    instance.stop(); // aborts the first
    instance.start();
    await advance(0); // the new run's first read fails: once
    expect(read).toHaveBeenCalledTimes(2);
    await advance(30_000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("goes on from where the watcher of another page left off, missing nothing and repeating nothing", async () => {
    let point: WatchPoint | null = null;
    const answers: NewMailAnswer[] = [
      { kind: "start", state: "1", newest: null },
      { kind: "changes", state: "2", hasMore: false, inbox: "inbox", created: [created("A")] },
      // The page that takes over asks from 2: B came after the first page's last answer; A again, as a server may.
      { kind: "changes", state: "3", hasMore: false, inbox: "inbox", created: [created("A"), created("B", { receivedAt: new Date(NOW + 2000).toISOString() })] },
    ];
    const read = vi.fn(async (_since: string | null, _signal: AbortSignal) => answers.shift()!);
    // Two pages: the same clock, the same store.
    const handOver = { resume: () => point, save: (saved: WatchPoint | null) => void (point = saved) };
    const clock = { now: NOW };
    const first = watcher(read, undefined, handOver, clock);
    const second = watcher(read, undefined, handOver, clock);
    first.instance.start();
    await first.advance(0);
    await first.advance(30_000);
    expect(first.shown.flat().map((arrival) => arrival.id)).toEqual(["A"]);
    first.instance.stop();
    second.instance.start();
    await second.advance(0);
    expect(read.mock.calls.map(([since]) => since)).toEqual([null, "1", "2"]);
    expect(second.shown.flat().map((arrival) => arrival.id)).toEqual(["B"]);
  });

  it("keeps a newer point another page saved when it hears its own state was lost", async () => {
    let point: WatchPoint | null = null;
    const answers: NewMailAnswer[] = [{ kind: "start", state: "1", newest: null }, { kind: "lost" }];
    const { instance, advance } = watcher(async () => answers.shift() ?? { kind: "start", state: "9", newest: null }, undefined, {
      resume: () => point,
      save: (next) => void (point = next),
    });
    instance.start();
    await advance(0);
    // Another page took over and saved where it stands.
    point = { since: "7", bound: 0, shown: ["X"], until: NOW + 120_000 };
    await advance(30_000);
    expect(point).toMatchObject({ since: "9" });
    expect(point!.shown).toEqual(["X"]);
  });

  it("starts afresh rather than from a point no longer valid", async () => {
    const point: WatchPoint = { since: "5", bound: 0, shown: [], until: NOW - 1_000 };
    const read = vi.fn(async (_since: string | null, _signal: AbortSignal): Promise<NewMailAnswer> => ({ kind: "start", state: "9", newest: null }));
    const { instance, advance } = watcher(read, undefined, { resume: () => point, save: () => {} });
    instance.start();
    await advance(0);
    expect(read.mock.calls[0]![0]).toBeNull();
  });

  it("forgets the point once the server lost its state, if it is still that state", async () => {
    const saved: (WatchPoint | null)[] = [];
    let point: WatchPoint | null = null;
    const answers: NewMailAnswer[] = [{ kind: "start", state: "1", newest: null }, { kind: "lost" }];
    const { instance, advance } = watcher(async () => answers.shift() ?? { kind: "start", state: "2", newest: null }, undefined, {
      resume: () => point,
      save: (next) => {
        point = next;
        saved.push(next);
      },
    });
    instance.start();
    await advance(0);
    await advance(30_000);
    expect(saved.map((point) => point?.since ?? null)).toEqual(["1", null, "2"]);
  });

  it("keeps its point fresh while its requests fail, so that a page taking over still goes on from it", async () => {
    let point: WatchPoint | null = null;
    let online = true;
    const read = vi.fn(async (since: string | null, _signal: AbortSignal): Promise<NewMailAnswer> => {
      if (!online) throw new Error("offline");
      return since === null ? { kind: "start", state: "1", newest: null } : { kind: "changes", state: "2", hasMore: false, inbox: "inbox", created: [] };
    });
    const handOver = { resume: () => point, save: (saved: WatchPoint | null) => void (point = saved) };
    const clock = { now: NOW };
    const first = watcher(read, undefined, handOver, clock);
    first.instance.start();
    await first.advance(0);
    await first.advance(30_000);
    online = false;
    // Failures in a row: 30 s, then 60 s, then 120 s apart.
    await first.advance(120_000);
    first.instance.stop();
    online = true;
    const second = watcher(read, undefined, handOver, clock);
    second.instance.start();
    await second.advance(0);
    expect(read.mock.calls.at(-1)![0]).toBe("2");
  });

  it("starts afresh rather than from a point valid for longer than any watcher makes it (a clock set back)", async () => {
    const point: WatchPoint = { since: "5", bound: 0, shown: [], until: NOW + 3_600_000 };
    const read = vi.fn(async (_since: string | null, _signal: AbortSignal): Promise<NewMailAnswer> => ({ kind: "start", state: "9", newest: null }));
    const { instance, advance } = watcher(read, undefined, { resume: () => point, save: () => {} });
    instance.start();
    await advance(0);
    expect(read.mock.calls[0]![0]).toBeNull();
  });

  it("does not take an answer that comes after its time limit, even before the late timer fires", async () => {
    let answer: (value: NewMailAnswer) => void = () => {};
    const read = vi.fn((since: string | null, _signal: AbortSignal) =>
      since === null ? Promise.resolve<NewMailAnswer>({ kind: "start", state: "1", newest: null }) : new Promise<NewMailAnswer>((resolve) => (answer = resolve)),
    );
    const clock = { now: NOW };
    // The clock moves past the time limit before its timer runs (timers run late).
    const { instance, shown, advance } = watcher(read, undefined, {}, clock);
    instance.start();
    await advance(0);
    await advance(30_000);
    expect(read.mock.calls.at(-1)![0]).toBe("1");
    clock.now += 21_000;
    answer({ kind: "changes", state: "2", hasMore: false, inbox: "inbox", created: [created("A", { receivedAt: new Date(NOW + 40_000).toISOString() })] });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(shown).toEqual([]);
    // Asked again, from the same state.
    const calls = read.mock.calls.length;
    await advance(60_000);
    expect(read.mock.calls.length).toBeGreaterThan(calls);
    expect(read.mock.calls[calls]![0]).toBe("1");
  });

  it("keeps its point valid through a long wait after failures, for a page that takes over meanwhile", async () => {
    let point: WatchPoint | null = null;
    let online = true;
    const read = vi.fn(async (since: string | null, _signal: AbortSignal): Promise<NewMailAnswer> => {
      if (!online) throw new Error("offline");
      return since === null ? { kind: "start", state: "1", newest: null } : { kind: "changes", state: "2", hasMore: false, inbox: "inbox", created: [] };
    });
    const handOver = { resume: () => point, save: (saved: WatchPoint | null) => void (point = saved) };
    const clock = { now: NOW };
    const first = watcher(read, undefined, handOver, clock);
    first.instance.start();
    await first.advance(0);
    await first.advance(30_000);
    online = false;
    // Four failures in a row: the next request is due 240 s later.
    await first.advance(30_000 + 30_000 + 60_000 + 120_000);
    // The user turns to another page between two of those requests.
    await first.advance(90_000);
    first.instance.stop();
    online = true;
    const second = watcher(read, undefined, handOver, clock);
    second.instance.start();
    await second.advance(0);
    expect(read.mock.calls.at(-1)![0]).toBe("2");
  });

  it("keeps the ids of a whole page of changes for the page that takes over", async () => {
    let point: WatchPoint | null = null;
    const many = Array.from({ length: 60 }, (_, i) => created(`M${i}`, { receivedAt: new Date(NOW + 1000 + i).toISOString() }));
    const answers: NewMailAnswer[] = [
      { kind: "start", state: "1", newest: null },
      { kind: "changes", state: "2", hasMore: false, inbox: "inbox", created: many },
    ];
    const { instance, advance } = watcher(async () => answers.shift()!, undefined, { resume: () => point, save: (saved) => void (point = saved) });
    instance.start();
    await advance(0);
    await advance(30_000);
    expect(point!.shown).toHaveLength(60);
  });

  it("leaves a point valid until its next request is due, and a time limit and an interval more", async () => {
    let point: WatchPoint | null = null;
    const read = vi.fn(async (since: string | null, _signal: AbortSignal): Promise<NewMailAnswer> =>
      since === null ? { kind: "start", state: "1", newest: null } : { kind: "changes", state: "2", hasMore: false, inbox: "inbox", created: [] },
    );
    const handOver = { resume: () => point, save: (saved: WatchPoint | null) => void (point = saved) };
    const clock = { now: NOW };
    const first = watcher(read, undefined, handOver, clock);
    first.instance.start();
    await first.advance(0);
    await first.advance(30_000);
    // The page closes right after that answer; another takes over a minute later.
    first.instance.stop();
    clock.now += 60_000;
    const second = watcher(read, undefined, handOver, clock);
    second.instance.start();
    await second.advance(0);
    expect(read.mock.calls.at(-1)![0]).toBe("2");
  });

  it("does not show mail that came while it read its first state again, after the server lost the state", async () => {
    const clock = { now: NOW };
    // The run started at NOW; the state is lost half an hour later. M came while the new first state was read.
    const lateM = new Date(NOW + 30 * 60_000 + 500).toISOString();
    const answers: NewMailAnswer[] = [
      { kind: "start", state: "1", newest: null },
      { kind: "lost" },
      { kind: "start", state: "5", newest: lateM },
      { kind: "changes", state: "6", hasMore: false, inbox: "inbox", created: [created("M", { receivedAt: lateM })] },
    ];
    const { instance, shown, advance } = watcher(async () => answers.shift()!, undefined, {}, clock);
    instance.start();
    await advance(0);
    // The answers come a second after M.
    clock.now = NOW + 30 * 60_000 + 1_500;
    await advance(1_000);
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

/** A JMAP client whose API answers are `answer`'s, for the method calls it is sent; the session is the mock server's. */
function cannedClient(answer: (calls: [string, Record<string, unknown>, string][]) => [string, Record<string, unknown>, string][], core: Record<string, unknown> = {}) {
  const { server } = mockClient();
  const sent: [string, Record<string, unknown>, string][][] = [];
  const client = new JmapClient({
    fetch: async (url, init) => {
      if (String(url).endsWith("/jmap/api")) {
        const calls = (JSON.parse(String(init?.body)) as { methodCalls: [string, Record<string, unknown>, string][] }).methodCalls;
        sent.push(calls);
        return new Response(JSON.stringify({ methodResponses: answer(calls), sessionState: "s" }), { headers: { "Content-Type": "application/json" } });
      }
      const response = (await server.handle(url, init)) ?? new Response(null, { status: 404 });
      if (!String(url).endsWith("/jmap/session")) return response;
      // The session the server announces, with the core limits the test gives.
      const session = (await response.json()) as { capabilities: Record<string, Record<string, unknown>> };
      session.capabilities["urn:ietf:params:jmap:core"] = { ...session.capabilities["urn:ietf:params:jmap:core"], ...core };
      return new Response(JSON.stringify(session), { headers: { "Content-Type": "application/json" } });
    },
  });
  return { client, sent };
}

describe("jmapNewMailReader", () => {
  it("reads one page of changes, with what makes mail new, from the Inbox wherever it is listed", async () => {
    const { client, sent } = cannedClient((calls) =>
      calls.map(([name, , id]) => {
        if (name === "Email/changes") return [name, { accountId: ACCOUNT_ID, oldState: "s1", newState: "s7", hasMoreChanges: true, created: ["a"], updated: [], destroyed: [] }, id];
        if (name === "Email/get") {
          return [name, { accountId: ACCOUNT_ID, state: "s9", notFound: [], list: [{ id: "a", mailboxIds: { box2: true }, keywords: { $seen: true, $junk: true }, from: null, subject: "Hi", receivedAt: "2026-12-15T12:00:00Z" }] }, id];
        }
        return [name, { accountId: ACCOUNT_ID, state: "m1", notFound: [], list: [{ id: "box1", role: "archive" }, { id: "box2", role: "inbox" }] }, id];
      }),
    );
    const answer = await jmapNewMailReader(client, ACCOUNT_ID)("s1", new AbortController().signal);
    expect(answer).toEqual({
      kind: "changes",
      state: "s7",
      hasMore: true,
      inbox: "box2",
      created: [{ id: "a", from: null, subject: "Hi", receivedAt: "2026-12-15T12:00:00Z", mailboxIds: { box2: true }, keywords: { $seen: true, $junk: true } }],
    });
    const changes = sent[0]!.find(([name]) => name === "Email/changes")!;
    expect(changes[1]).toMatchObject({ sinceState: "s1", maxChanges: 256 });
    const get = sent[0]!.find(([name]) => name === "Email/get")!;
    expect(get[1]["#ids"]).toEqual({ resultOf: changes[2], name: "Email/changes", path: "/created" });
  });

  it("takes a message without keywords as one without any", async () => {
    const { client } = cannedClient((calls) =>
      calls.map(([name, , id]) => {
        if (name === "Email/changes") return [name, { accountId: ACCOUNT_ID, oldState: "s1", newState: "s2", hasMoreChanges: false, created: ["a"], updated: [], destroyed: [] }, id];
        if (name === "Email/get") return [name, { accountId: ACCOUNT_ID, state: "s2", notFound: [], list: [{ id: "a", mailboxIds: { box: true }, from: null, subject: null, receivedAt: "2026-12-15T12:00:00Z" }] }, id];
        return [name, { accountId: ACCOUNT_ID, state: "m1", notFound: [], list: [{ id: "box", role: "inbox" }] }, id];
      }),
    );
    const answer = await jmapNewMailReader(client, ACCOUNT_ID)("s1", new AbortController().signal);
    expect(answer.kind === "changes" && answer.created[0]!.keywords).toEqual({});
  });

  it("asks for no more changes than the server lets Email/get read", async () => {
    const { client, sent } = cannedClient(
      (calls) =>
        calls.map(([name, , id]) => {
          if (name === "Email/changes") return [name, { accountId: ACCOUNT_ID, oldState: "s1", newState: "s2", hasMoreChanges: false, created: [], updated: [], destroyed: [] }, id];
          return [name, { accountId: ACCOUNT_ID, state: "x", notFound: [], list: [] }, id];
        }),
      { maxObjectsInGet: 100 },
    );
    await jmapNewMailReader(client, ACCOUNT_ID)("s1", new AbortController().signal);
    expect(sent[0]!.find(([name]) => name === "Email/changes")![1]).toMatchObject({ maxChanges: 100 });
  });

  it("fails, rather than starting over, on any other error of the server", async () => {
    const { client } = cannedClient((calls) => calls.map(([name, , id]) => (name === "Email/changes" ? ["error", { type: "serverFail" }, id] : [name, { accountId: ACCOUNT_ID, state: "x", notFound: [], list: [] }, id])));
    await expect(jmapNewMailReader(client, ACCOUNT_ID)("s1", new AbortController().signal)).rejects.toThrow("serverFail");
  });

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
