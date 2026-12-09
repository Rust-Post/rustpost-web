import { ProblemError, type Me } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { Delivery, SessionController, type SessionState } from "./controller.ts";

const A: Me = { accountId: "A", username: "a@rustpost.test", displayName: "A" };
const B: Me = { accountId: "B", username: "b@rustpost.test", displayName: "B" };
const HANDOFF = { refusedFrom: "A", strays: 1 };

/** A controller whose session reads and sign-outs answer when the test says, in any order, whatever their signal says. */
function setup() {
  const reads: { answer: (me: Me) => Promise<void>; fail: (error: unknown) => Promise<void> }[] = [];
  const logouts: (() => Promise<void>)[] = [];
  const calls: string[] = [];
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const controller = new SessionController({
    me: () =>
      new Promise<Me>((resolve, reject) => {
        reads.push({
          answer: async (me) => {
            resolve(me);
            await settle();
          },
          fail: async (error) => {
            reject(error);
            await settle();
          },
        });
      }),
    logout: () =>
      new Promise<void>((resolve) => {
        logouts.push(async () => {
          resolve();
          await settle();
        });
      }),
    forgetAccount: () => calls.push("forget"),
    openLink: (back) => calls.push(`link ${back}`),
  });
  controller.subscribe(() => {
    const state = controller.getSnapshot();
    calls.push(state.status === "signed-in" ? `shell ${state.shell.id} for ${state.me.accountId}` : state.status);
  });
  const signedIn = () => {
    const state = controller.getSnapshot();
    if (state.status !== "signed-in") throw new Error(`not signed in: ${state.status}`);
    return state;
  };
  return { controller, reads, logouts, calls, signedIn };
}

describe("session controller", () => {
  it("builds a new shell with the handoff when the read names another account, after forgetting the account and giving the link", async () => {
    const { controller, reads, calls, signedIn } = setup();
    controller.signedIn(A);
    const before = signedIn().shell;
    const reloaded = controller.reload(undefined, "#back", HANDOFF);
    await reads[0]!.answer(B);
    expect(await reloaded).toBe("changed");
    const { me, shell } = signedIn();
    expect(me).toBe(B);
    expect(shell.id).not.toBe(before.id);
    expect(calls).toEqual(["forget", "shell 1 for A", "forget", "link #back", "shell 2 for B"]);
    expect(shell.handoff?.take()).toEqual(HANDOFF);
  });

  it("keeps the shell, and what waits in it, when the read names the same account", async () => {
    const { controller, reads, signedIn } = setup();
    controller.signedIn(A);
    const changed = controller.reload(undefined, "#back", HANDOFF);
    await reads[0]!.answer(B);
    await changed;
    const shell = signedIn().shell;
    const fresh = { ...B, displayName: "B again" };
    const same = controller.reload(undefined, "#back", { refusedFrom: null, strays: 2 });
    await reads[1]!.answer(fresh);
    expect(await same).toBe("same");
    expect(signedIn().me).toBe(fresh);
    expect(signedIn().shell).toBe(shell);
    expect(shell.handoff?.take()).toEqual(HANDOFF);
  });

  it("uses no answer of a read given up, which a slow server can still give", async () => {
    const { controller, reads, calls } = setup();
    controller.signedIn(A);
    const abort = new AbortController();
    const reloaded = controller.reload(abort.signal, "#back", HANDOFF);
    abort.abort();
    await reads[0]!.answer(B);
    expect(await reloaded).toBe("stale");
    expect(calls).toEqual(["forget", "shell 1 for A"]);
  });

  it("uses no answer of a read asked from a shell that was replaced since", async () => {
    const { controller, reads, signedIn } = setup();
    controller.signedIn(A);
    const older = controller.reload(undefined, "#back", { refusedFrom: null, strays: 1 });
    const newer = controller.reload(undefined, "#back", HANDOFF);
    await reads[1]!.answer(B);
    expect(await newer).toBe("changed");
    const shell = signedIn().shell;
    // The server went back to A after the newer read; the older one answers that now.
    await reads[0]!.answer(A);
    expect(await older).toBe("stale");
    expect(signedIn().shell).toBe(shell);
    expect(shell.handoff?.take()).toEqual(HANDOFF);
  });

  it("uses no answer older than one already used", async () => {
    const { controller, reads, signedIn } = setup();
    controller.signedIn(A);
    const shell = signedIn().shell;
    const older = controller.reload(undefined, "#back", HANDOFF);
    const newer = controller.reload();
    await reads[1]!.answer(A);
    expect(await newer).toBe("same");
    await reads[0]!.answer(B);
    expect(await older).toBe("stale");
    expect(signedIn().shell).toBe(shell);
    expect(signedIn().me.accountId).toBe("A");
  });

  it("leaves nothing of a read asked before a sign-out to whoever signs in next", async () => {
    const { controller, reads, logouts, signedIn } = setup();
    controller.signedIn(A);
    const reloaded = controller.reload(undefined, "#back", HANDOFF);
    const out = controller.signOut();
    await logouts[0]!();
    await out;
    expect(controller.getSnapshot()).toEqual({ status: "anonymous", expired: false });
    controller.signedIn(B);
    const shell = signedIn().shell;
    await reads[0]!.answer(A);
    expect(await reloaded).toBe("stale");
    expect(signedIn().shell).toBe(shell);
    expect(shell.handoff).toBeNull();
  });

  it("uses no answer of a read asked before the sign-out and answered while it waits for the server", async () => {
    const { controller, reads, logouts, signedIn } = setup();
    controller.signedIn(A);
    const shell = signedIn().shell;
    const reloaded = controller.reload(undefined, "#back", HANDOFF);
    const out = controller.signOut();
    await reads[0]!.answer(B);
    expect(await reloaded).toBe("stale");
    expect(signedIn().shell).toBe(shell);
    await logouts[0]!();
    await out;
    expect(controller.getSnapshot().status).toBe("anonymous");
  });

  it("asks nothing, and builds nothing, for a read asked while the sign-out waits for the server", async () => {
    const { controller, reads, logouts, calls, signedIn } = setup();
    controller.signedIn(A);
    const shell = signedIn().shell;
    calls.length = 0;
    const out = controller.signOut();
    // What was kept for the account is forgotten at the click, before the server answers.
    expect(calls).toEqual(["forget"]);
    expect(await controller.reload(undefined, "#back", HANDOFF)).toBe("stale");
    expect(reads).toHaveLength(0);
    expect(signedIn().shell).toBe(shell);
    await logouts[0]!();
    await out;
    expect(calls).toEqual(["forget", "forget", "anonymous"]);
  });

  it("asks nothing for a caller whose shell is no longer the current one", async () => {
    const { controller, reads, signedIn } = setup();
    controller.signedIn(A);
    const first = signedIn().shell;
    const changed = controller.reload(undefined, "#back", undefined, first);
    await reads[0]!.answer(B);
    expect(await changed).toBe("changed");
    expect(await controller.reload(undefined, "#back", HANDOFF, first)).toBe("stale");
    expect(reads).toHaveLength(1);
  });

  it("does not end a later session with an auth.required answer to a read asked before it", async () => {
    const { controller, reads, signedIn } = setup();
    controller.signedIn(A);
    const reloaded = controller.reload();
    // Another request answers auth.required, and the session read it asks confirms it.
    controller.expire(signedIn().shell);
    await reads[1]!.fail(new ProblemError(401, { code: "auth.required" }));
    expect(controller.getSnapshot().status).toBe("anonymous");
    controller.signedIn(B);
    await reads[0]!.fail(new ProblemError(401, { code: "auth.required" }));
    expect(await reloaded).toBe("stale");
    expect(signedIn().me).toBe(B);
  });

  it("does not end the session on an auth.required answer older than one already used", async () => {
    const { controller, reads, signedIn } = setup();
    controller.signedIn(A);
    const older = controller.reload();
    const newer = controller.reload();
    await reads[1]!.answer(A);
    expect(await newer).toBe("same");
    // The older read reached the server while another tab had signed out, before it signed in again.
    await reads[0]!.fail(new ProblemError(401, { code: "auth.required" }));
    expect(await older).toBe("stale");
    expect(signedIn().me.accountId).toBe("A");
  });

  it("ends the session when a read that is still current answers auth.required", async () => {
    const { controller, reads, calls } = setup();
    controller.signedIn(A);
    const reloaded = controller.reload();
    await reads[0]!.fail(new ProblemError(401, { code: "auth.required" }));
    expect(await reloaded).toBe("stale");
    expect(controller.getSnapshot()).toEqual({ status: "anonymous", expired: true });
    expect(calls).toEqual(["forget", "shell 1 for A", "forget", "anonymous"]);
  });

  it("takes a second sign-out click while the first waits for the server as the same sign-out", async () => {
    const { controller, logouts } = setup();
    controller.signedIn(A);
    const first = controller.signOut();
    const second = controller.signOut();
    expect(logouts).toHaveLength(1);
    await logouts[0]!();
    await Promise.all([first, second]);
    expect(controller.getSnapshot()).toEqual({ status: "anonymous", expired: false });
  });

  it("signs out anew after a sign-out was answered and someone signed in again", async () => {
    const { controller, logouts } = setup();
    controller.signedIn(A);
    const first = controller.signOut();
    await logouts[0]!();
    await first;
    controller.signedIn(B);
    const second = controller.signOut();
    expect(logouts).toHaveLength(2);
    await logouts[1]!();
    await second;
    expect(controller.getSnapshot().status).toBe("anonymous");
  });

  it("does not end the session that began after a sign-out clicked as the session ended", async () => {
    const { controller, reads, logouts, signedIn } = setup();
    controller.signedIn(A);
    const shell = signedIn().shell;
    // The session ends; React has not taken the shell away yet when Sign out is clicked in it.
    controller.expire(shell);
    await reads[0]!.fail(new ProblemError(401, { code: "auth.required" }));
    const out = controller.signOut();
    controller.signedIn(B);
    const next = signedIn().shell;
    await logouts[0]!();
    await out;
    expect(signedIn().shell).toBe(next);
  });

  it("asks nothing for an auth.required while a sign-out waits, and ends the session as a sign-out", async () => {
    const { controller, reads, logouts, signedIn } = setup();
    controller.signedIn(A);
    const shell = signedIn().shell;
    const out = controller.signOut();
    // A mail poll sent with the cookie the server has just deleted.
    controller.expire(shell);
    expect(reads).toHaveLength(0);
    await logouts[0]!();
    await out;
    expect(controller.getSnapshot()).toEqual({ status: "anonymous", expired: false });
  });

  it("ends nothing on an auth.required of a shell replaced since, and ends the session on one of the shell on screen", async () => {
    const { controller, reads, calls, signedIn } = setup();
    controller.signedIn(A);
    const first = signedIn().shell;
    const changed = controller.reload(undefined, "#back", HANDOFF, first);
    await reads[0]!.answer(B);
    expect(await changed).toBe("changed");
    const second = signedIn().shell;
    calls.length = 0;
    // A mail poll of the first shell, sent before the new one was built, answers late: it asks nothing.
    controller.expire(first);
    expect(reads).toHaveLength(1);
    expect(signedIn().shell).toBe(second);
    expect(calls).toEqual([]);
    // One of the shell on screen asks who is signed in, and the session ends when that read answers auth.required too.
    controller.expire(second);
    expect(reads).toHaveLength(2);
    expect(signedIn().shell).toBe(second);
    await reads[1]!.fail(new ProblemError(401, { code: "auth.required" }));
    expect(controller.getSnapshot()).toEqual({ status: "anonymous", expired: true });
  });

  it("keeps the session when an auth.required answers a request sent before a session read already used", async () => {
    const { controller, reads, signedIn } = setup();
    controller.signedIn(A);
    const shell = signedIn().shell;
    // Another tab signed out and in again; the session read says A is signed in.
    const confirmed = controller.reload(undefined, undefined, undefined, shell);
    await reads[0]!.answer(A);
    expect(await confirmed).toBe("same");
    // A mail poll sent while the cookie was gone answers now: a reason to ask, and the answer is that A is signed in.
    controller.expire(shell);
    await reads[1]!.answer(A);
    expect(signedIn().shell).toBe(shell);
  });

  it("ends nothing on an auth.required that answers after the session ended", async () => {
    const { controller, logouts, reads, signedIn } = setup();
    controller.signedIn(A);
    const shell = signedIn().shell;
    const out = controller.signOut();
    await logouts[0]!();
    await out;
    controller.expire(shell);
    expect(controller.getSnapshot()).toEqual({ status: "anonymous", expired: false });
    controller.signedIn(B);
    controller.expire(shell);
    expect(signedIn().me).toBe(B);
    expect(reads).toHaveLength(0);
  });

  it("signs in once when the first read is asked twice and the first one was given up (strict mode)", async () => {
    const { controller, reads, calls } = setup();
    const first = new AbortController();
    void controller.load(first.signal);
    first.abort();
    void controller.load(new AbortController().signal);
    await reads[1]!.answer(A);
    await reads[0]!.answer(A);
    expect(calls).toEqual(["forget", "shell 1 for A"]);
  });

  it("hands what waits in a shell to the first page that takes it, and nothing to the next", () => {
    const delivery = new Delivery(HANDOFF);
    expect(delivery.take()).toEqual(HANDOFF);
    expect(delivery.take()).toBeNull();
  });

  it("forgets what was kept and builds a shell without a handoff when someone signs in", () => {
    const { controller, calls } = setup();
    controller.signedIn(A);
    expect(calls).toEqual(["forget", "shell 1 for A"]);
    expect((controller.getSnapshot() as Extract<SessionState, { status: "signed-in" }>).shell.handoff).toBeNull();
  });
});
