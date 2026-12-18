import { NetworkError, ProblemError, type ProblemDocument } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import type { AttachmentPolicy, UpdateAttachmentPolicy } from "../api/attachments.ts";
import { AttachmentsController, isDirty, REQUEST_MS, type AttachmentsState, type Clock, type SaveOutcome } from "./controller.ts";
import { sameDraft, toDraft, toUpdate, type Draft } from "./draft.ts";

/**
 * Model test of the controller's rules (see controller.ts). A fake server
 * with two domains, another administrator, a network and a clock, driven by
 * a seeded random number generator: answers arrive in any order, late or
 * never, are lost before or after the server acted, an aborted request may
 * still reach the server, and all of it overlaps with every user action.
 * Every rule is checked after every step; a failure prints the seed and the
 * trace.
 */

function rng(seed: number) {
  let state = seed >>> 0 || 1;
  const next = () => {
    // xorshift32
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  return {
    chance: (p: number) => next() < p,
    int: (n: number) => Math.floor(next() * n),
    pick: <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}

const DOMAINS = ["a.example", "b.example"] as const;
const DEFAULTS = ["bat", "exe", "js"];
const POOL = ["bat", "exe", "js", "iso", "lnk", "msi", "vbs"];

interface Stored {
  enabled: boolean;
  useDefaults: boolean;
  extensions: string[];
  blockEncrypted: boolean;
}

type Outcome = { ok: true; value: AttachmentPolicy } | { ok: false; error: unknown };

interface Flight {
  id: number;
  kind: "get" | "put";
  domain: string;
  body?: UpdateAttachmentPolicy;
  signal: AbortSignal;
  /** The server read or changed its state (an aborted request may still get there). */
  acted: boolean;
  outcome: Outcome | null;
  /** The promise given to the controller settled (an answer, or the abort). */
  settled: boolean;
  /** The answer is lost: the promise never settles, unless aborted. */
  lost: boolean;
  /** This save cancelled a read: once it fails, the read is owed (rule 5). */
  cancelledRead: boolean;
  /** Like fetch, an abort rejects the promise; a hung I/O may not (rule 7: the time limit still ends it). */
  honoursAbort: boolean;
  /** What the server will answer to this PUT besides a 409, decided when it is sent. */
  fault: "none" | "invalid" | "forbidden" | "server" | "serverActed";
  resolve: (value: AttachmentPolicy) => void;
  reject: (error: unknown) => void;
}

/** What a body sent puts in force, to compare with a policy read. */
const draftOf = (body: UpdateAttachmentPolicy): Draft => ({ enabled: body.enabled, useDefaults: body.useDefaults, custom: body.extensions, blockEncrypted: body.blockEncrypted });

interface Delivered {
  kind: "get" | "put";
  outcome: Outcome;
  cancelledRead: boolean;
}

/** 0 for a failure without an answer: its outcome is unknown. */
const statusOf = (error: unknown) => (error instanceof ProblemError ? error.status : 0);

interface Timer {
  id: number;
  at: number;
  callback: () => void;
}

/** Lets every settled promise run its callbacks (the clock is fake). */
async function flush() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

const sorted = (list: readonly string[]) => [...new Set(list)].sort();
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value, index) => value === b[index]);
const exactDraft = (a: Draft | null, b: Draft | null) =>
  a === b ||
  Boolean(a && b && a.enabled === b.enabled && a.useDefaults === b.useDefaults && a.blockEncrypted === b.blockEncrypted && sameList(sorted(a.custom), sorted(b.custom)));

type StepKind = "user" | "world";

/** Events the runs reached: the model is only as good as what it reaches. */
const reached = new Set<string>();

async function runModel(seed: number, steps: number): Promise<void> {
  const random = rng(seed);
  const trace: string[] = [];
  const violations: string[] = [];
  let now = 0;
  let timerSeq = 0;
  let timers: Timer[] = [];
  const clock: Clock = {
    setTimeout: (callback, ms) => {
      // Rule 7: every request's time limit is the same 30 s.
      if (ms !== REQUEST_MS) fail("rule 7", `a time limit of ${ms} ms`);
      const timer = { id: ++timerSeq, at: now + ms, callback };
      timers.push(timer);
      return timer.id;
    },
    clearTimeout: (handle) => {
      timers = timers.filter((timer) => timer.id !== handle);
    },
  };

  // The server: each domain's policy, and every revision it had.
  const server = new Map<string, { revision: number; stored: Stored; updatedAt: string | null; saveId: string | null; history: Map<number, Stored> }>();
  for (const domain of DOMAINS) {
    const stored = { enabled: true, useDefaults: true, extensions: [], blockEncrypted: false };
    server.set(domain, { revision: 0, stored, updatedAt: null, saveId: null, history: new Map([[0, stored]]) });
  }
  /** One revision sequence for all domains, as the server has (docs/attachments.md section 6). */
  let sequence = 0;
  let others = 0;
  const policyOf = (domain: string): AttachmentPolicy => {
    const entry = server.get(domain)!;
    const { stored } = entry;
    return {
      domain,
      enabled: stored.enabled,
      useDefaults: stored.useDefaults,
      extensions: stored.useDefaults ? [...DEFAULTS] : [...stored.extensions],
      blockEncrypted: stored.blockEncrypted,
      defaults: [...DEFAULTS],
      revision: entry.revision,
      updatedAt: entry.updatedAt,
      saveId: entry.saveId,
    };
  };
  /** Ground truth: which save of this admin stored each revision, as `domain:revision` → flight id. */
  const storedBy = new Map<string, number>();
  const store = (domain: string, next: Stored, flight?: Flight) => {
    const entry = server.get(domain)!;
    entry.revision = ++sequence;
    entry.saveId = flight ? flight.body!.saveId : `other-${++others}`;
    if (flight) storedBy.set(`${domain}:${entry.revision}`, flight.id);
    entry.stored = { ...next, extensions: next.useDefaults ? [] : sorted(next.extensions) };
    entry.updatedAt = new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z");
    entry.history.set(entry.revision, entry.stored);
  };
  /** The policy of this revision, as the server answered it. */
  const historical = (domain: string, revision: number): Stored | undefined => server.get(domain)!.history.get(revision);

  // The user's side.
  let domain: string = DOMAINS[0];
  let stopped = false;
  const flights: Flight[] = [];
  let flightSeq = 0;
  /** The step's kind, and whether a GET was sent during it. */
  let getSentThisStep = false;
  /**
   * Rule 10, from the model's side: the saves sent for the open domain that got no
   * definite answer the controller saw (lost, network, 5xx, time limit, cancel).
   */
  let unanswered: Flight[] = [];
  /** The confirmation the step's delivery calls for, and why (rule 10). */
  let confirmDue = 0;
  /** A read this step showed a revision stored by one of this admin's unanswered saves (ground truth). */
  let oursDue = 0;
  /** The latest save sent for the open domain: rule 11 is about what became of it. */
  let latest: Flight | null = null;
  let confirmWhy = "";
  /** What a delivery to the controller means for rule 10. */
  const note = (flight: Flight, outcome: Outcome) => {
    if (flight.kind === "put") {
      if (outcome.ok) unanswered = [];
      else if (statusOf(outcome.error) !== 0 && statusOf(outcome.error) < 500) unanswered = unanswered.filter((other) => other !== flight);
      return;
    }
    if (!outcome.ok) return;
    const value = outcome.value;
    // Ground truth, from the server: the save that stored this revision, if one of this admin's.
    const ours = storedBy.get(`${flight.domain}:${value.revision}`);
    const stored = unanswered.find((other) => other.id === ours);
    // Liveness: a revision this admin's unanswered save stored is confirmed by the first read that shows it,
    // and "saved" is said when it holds exactly the latest save's edits (rule 11).
    if (stored) {
      oursDue += 1;
      if (latest && sameDraft(draftOf(latest.body!), toDraft(value))) {
        confirmDue += 1;
        confirmWhy = `#${flight.id} shows r${value.revision}, stored by #${stored.id}, with the edits of the latest save #${latest.id}`;
      } else reached.add("earlier lost save confirmed under a later save");
      reached.add("lost save confirmed by a read");
    } else if (unanswered.some((other) => sameDraft(draftOf(other.body!), toDraft(value)))) {
      // ABA: another save with the content of a lost one, which must confirm nothing.
      reached.add("another save with a lost save's content");
    }
    // The read settles the save that stored it, and those that can never land past its revision (compare-and-set).
    unanswered = unanswered.filter((other) => other !== stored && value.revision <= other.body!.expectedRevision);
  };
  /** Every save asked for, and its request: it must answer once the request ends (rule 7). */
  const saves: { flight: Flight | null; answered: boolean }[] = [];
  /** The requests on their way when the step began. */
  let liveAtStart: Flight[] = [];


  const fail = (rule: string, detail: string) => violations.push(`${rule}: ${detail}`);
  const live = (flight: Flight) => !flight.settled && !flight.signal.aborted;

  const send = (kind: "get" | "put", target: string, signal: AbortSignal, body?: UpdateAttachmentPolicy): Promise<AttachmentPolicy> => {
    const state = controller.getState();
    // Rule 1 and 7: only for the domain opened, and nothing after stop.
    if (stopped) fail("rule 7", `${kind} sent after stop`);
    if (target !== domain) fail("rule 1", `${kind} sent for ${target} while ${domain} is open`);
    if (kind === "get") getSentThisStep = true;
    // Rule 2: one request at a time.
    if (flights.some((flight) => live(flight) && (kind === "put" || flight.kind === "put" || flight.kind === "get"))) {
      fail("rule 2", `${kind} sent while another request waits`);
    }
    if (kind === "put") {
      // Rule 2: only unsaved edits are saved.
      if (!isDirty(state)) fail("rule 2", "a save without unsaved edits");
      // Rule 10: every attempt has its own save id, in the form the contract allows.
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(body!.saveId) || flights.some((other) => other.body?.saveId === body!.saveId)) fail("rule 10", `save id ${body!.saveId} reused or malformed`);
      // Rule 4: not while the edits of a conflict wait to be reapplied or discarded, or a 409 is checked.
      if (state.conflict || state.checking) fail("rule 4", "a save while a conflict is open or checked");
      // Rule 3: the revision the draft was made from, and the draft shown.
      if (!state.base || body!.expectedRevision !== state.base.revision) {
        fail("rule 3", `expectedRevision ${body!.expectedRevision}, base ${state.base?.revision}`);
      }
      if (state.draft && state.base && JSON.stringify(toUpdate(state.draft, state.base.revision, body!.saveId)) !== JSON.stringify(body)) {
        fail("rule 3", "the body is not the draft shown");
      }
    }
    return new Promise<AttachmentPolicy>((resolve, reject) => {
      const flight: Flight = {
        id: ++flightSeq,
        kind,
        domain: target,
        body,
        signal,
        acted: false,
        outcome: null,
        settled: false,
        lost: false,
        fault: kind === "put" ? random.pick(["none", "none", "none", "none", "invalid", "forbidden", "server", "serverActed"] as const) : "none",
        // Rule 5: the read this save cancelled (on its way when the step began, aborted now).
        cancelledRead: kind === "put" && liveAtStart.some((other) => other.kind === "get" && other.signal.aborted),
        honoursAbort: random.chance(0.8),
        resolve,
        reject,
      };
      flights.push(flight);
      if (kind === "put") {
        unanswered.push(flight);
        latest = flight;
      }
      trace.push(`  -> #${flight.id} ${kind} ${target}${body ? ` ${JSON.stringify(body)}` : ""} fault=${flight.fault}`);
      // Like fetch: an abort rejects at once, but the request may still reach the server.
      signal.addEventListener("abort", () => {
        if (flight.settled || !flight.honoursAbort) return;
        flight.settled = true;
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  };

  const act = (flight: Flight) => {
    if (flight.acted) return;
    flight.acted = true;
    if (flight.kind === "get") {
      flight.outcome = { ok: true, value: policyOf(flight.domain) };
      return;
    }
    const body = flight.body!;
    const entry = server.get(flight.domain)!;
    if (body.expectedRevision !== entry.revision) {
      flight.outcome = { ok: false, error: new ProblemError(409, { code: "attachments.changed" }) };
    } else if (flight.fault === "invalid") {
      const errors = random.pick([
        [{ field: "extensions[0]", code: "extension.invalid" }],
        [{ field: "extensions", code: "value.range" }],
        [{ field: "enabled", code: "value.invalid" }],
        [{ field: "extensions[0]", code: "extension.invalid" }, { field: "useDefaults", code: "value.invalid" }],
      ]);
      flight.outcome = { ok: false, error: new ProblemError(422, { code: "request.invalid", errors } as ProblemDocument) };
    } else if (flight.fault === "forbidden") {
      // A definite refusal (a role taken away meanwhile): nothing stored.
      flight.outcome = { ok: false, error: new ProblemError(403, { code: "admin.forbidden" }) };
    } else {
      if (flight.fault !== "server") store(flight.domain, { ...body }, flight);
      flight.outcome =
        flight.fault === "none" ? { ok: true, value: policyOf(flight.domain) } : { ok: false, error: new ProblemError(500, { code: "server.error" }) };
    }
  };

  const deliver = (flight: Flight) => {
    act(flight);
    if (flight.settled || flight.lost) return;
    flight.settled = true;
    const outcome = flight.outcome!;
    trace.push(`  <- #${flight.id} ${outcome.ok ? `ok r${outcome.value.revision}` : explain(outcome.error)}`);
    if (outcome.ok) flight.resolve(outcome.value);
    else flight.reject(outcome.error);
  };

  let saveIds = 0;
  const controller: AttachmentsController = new AttachmentsController(
    {
      get: (target, signal) => send("get", target, signal),
      update: (target, body, signal) => send("put", target, signal, body),
    },
    clock,
    () => `id${++saveIds}`,
  );

  /** What every step must keep (rules 1, 3, 5 and 7), whatever happened. */
  const always = (state: AttachmentsState) => {
    if (stopped) return;
    if (state.domain !== domain) fail("rule 1", `state is about ${state.domain}, ${domain} is open`);
    if (state.conflict && state.conflict.from.domain !== domain) fail("rule 1", `a conflict about ${state.conflict.from.domain}`);
    // Rule 7: a request the page cancelled is no failure to report.
    const reported = state.saveFailure?.error ?? state.loadError;
    if (reported instanceof DOMException && reported.name === "AbortError") fail("rule 7", "a cancelled request was reported as a failure");
    for (const [name, policy] of [["saved", state.saved], ["base", state.base]] as const) {
      if (!policy) continue;
      if (policy.domain !== domain) fail("rule 1", `${name} is about ${policy.domain}`);
      const was = historical(policy.domain, policy.revision);
      const inForce = was && (was.useDefaults ? DEFAULTS : was.extensions);
      if (!was || !inForce || !sameList(policy.extensions, inForce) || policy.enabled !== was.enabled || policy.useDefaults !== was.useDefaults || policy.blockEncrypted !== was.blockEncrypted) {
        fail("rule 3", `${name} r${policy.revision} is not what the server had`);
      }
    }
    // Rule 4: a 409 being checked keeps exactly its edits in the form, and is no conflict yet.
    if (state.checking) {
      if (state.checking.from.domain !== domain) fail("rule 1", "a 409 checked for another domain");
      if (!exactDraft(state.draft, state.checking.mine)) fail("rule 4", "the form does not show the edits a 409 is checked for");
      if (state.conflict) fail("rule 4", "a conflict and a 409 being checked at once");
    }
    // Rule 9: without unsaved edits, the form shows the latest policy read.
    if (state.draft && state.saved && !isDirty(state)) {
      if (!sameDraft(state.draft, toDraft(state.saved)) || state.base?.revision !== state.saved.revision) {
        fail("rule 9", `a clean draft on r${state.base?.revision} while r${state.saved.revision} was read`);
      }
    }
    // A save on its way shows no failure of an earlier one.
    if (state.saving && state.saveFailure) fail("rule 6", "an earlier failure is shown while saving");
    // Rule 6: a failure is shown only while the edits it was about are unsaved.
    if (state.saveFailure && state.draft && !isDirty(state)) fail("rule 6", "a save failure shown without unsaved edits");
    // Rule 7: nothing waits for ever.
    const liveGets = flights.filter((flight) => flight.kind === "get" && live(flight)).length;
    const livePuts = flights.filter((flight) => flight.kind === "put" && live(flight)).length;
    if (state.loading && liveGets === 0) fail("rule 7", "loading with no read on its way");
    if (state.saving && livePuts === 0) fail("rule 7", "saving with no save on its way");
    // Each request waited for has its time limit, and only those (an ended request's timer is cleared).
    if (liveGets + livePuts !== timers.length) fail("rule 7", `${liveGets + livePuts} requests on their way, ${timers.length} time limits`);
  };

  /** What a step that is not the user's may change (rules 2, 4, 5 and 6). */
  const worldStep = (before: AttachmentsState, after: AttachmentsState, delivered: Delivered | null, sameDomain: boolean) => {
    if (stopped || !sameDomain) return;
    // Rule 5: never back in time.
    if (before.saved && after.saved && after.saved.revision < before.saved.revision) {
      fail("rule 5", `saved went back from r${before.saved.revision} to r${after.saved.revision}`);
    }
    // Rule 2: the draft being saved stays as sent.
    if (before.saving && after.saving && !exactDraft(before.draft, after.draft)) fail("rule 2", "the draft changed while saving");
    // Rule 4: unsaved edits stay in the form, or are kept in the conflict.
    if (isDirty(before)) {
      const kept =
        (after.draft !== null && sameDraft(after.draft, before.draft!)) ||
        (after.conflict !== null && sameDraft(after.conflict.mine, before.draft!)) ||
        (after.checking !== null && sameDraft(after.checking.mine, before.draft!));
      if (!kept) fail("rule 4", "unsaved edits were dropped");
      // Rule 3: base moves under unsaved edits only when the server has them: they are saved, a read
      // confirmed this page's own save (rule 10), or the read deciding a 409 moved them to the conflict.
      if (!before.checking && oursDue === 0 && after.base && before.base && after.base.revision !== before.base.revision && after.draft && !(sameDraft(after.draft, before.draft!) && !isDirty(after))) {
        fail("rule 3", `base moved from r${before.base.revision} to r${after.base.revision} under unsaved edits`);
      }
    }
    // Rule 4: a conflict ends only by reapply or discard (user steps), whatever is read.
    if (before.conflict && after.conflict !== before.conflict) fail("rule 4", "a conflict changed or ended without the administrator");
    if (before.checking) {
      const mine = before.checking.mine;
      const readFailed = delivered?.kind === "get" && !delivered.outcome.ok;
      const kept =
        (after.checking !== null && sameDraft(after.checking.mine, mine)) ||
        (after.conflict !== null && sameDraft(after.conflict.mine, mine)) ||
        // On top of this page's own lost save, confirmed by the read (rule 10), or unfrozen after a failed read.
        ((oursDue > 0 || readFailed) && after.draft !== null && exactDraft(after.draft, mine));
      if (!kept) fail("rule 4", "the edits of a 409 being checked were dropped");
      if (readFailed) {
        reached.add("read after a 409 failed");
        if (after.checking || after.conflict || after.base !== before.base) fail("rule 4", "a failed read after a 409 did not unfreeze the edits on their old base");
      }
    }
    // Rule 10: confirmed counts a save's own answer, or a read equal to a body sent without a definite answer, and nothing else.
    const expected = (delivered?.kind === "put" && delivered.outcome.ok ? 1 : 0) + confirmDue;
    if (after.confirmed - before.confirmed !== expected) {
      fail("rule 10", `confirmed went from ${before.confirmed} to ${after.confirmed}, expected +${expected}${confirmWhy ? ` (${confirmWhy})` : ""}`);
    }
    if (!delivered) return;
    const outcome = delivered.outcome;
    if (delivered.kind === "get") reached.add(outcome.ok ? "read" : "read failed");
    if (delivered.kind === "put" && outcome.ok) {
      reached.add("saved");
    }
    if (delivered.kind === "get" && isDirty(before) && !isDirty(after) && after.draft) reached.add("adopted");
    if (delivered.kind === "put" && !outcome.ok) {
      const status = statusOf(outcome.error);
      reached.add(`save failed ${status}`);
      // Rule 6: a failure changes neither the policy nor the draft.
      if (after.saved !== before.saved) fail("rule 6", "a failed save changed the saved policy");
      if (!exactDraft(after.draft, before.draft)) fail("rule 6", "a failed save changed the draft");
      // Rule 6: an unknown outcome is said as such.
      if ((status === 0 || status >= 500) && !after.saveFailure?.unknown) fail("rule 6", "an unknown outcome is not said as unknown");
      // Rule 6: read again when the outcome is unknown, or after a 409.
      if ((status === 409 || status === 0 || status >= 500) && !getSentThisStep) fail("rule 6", `no read after ${explain(outcome.error)}`);
      // Rule 5: the read the save cancelled is sent again.
      if (delivered.cancelledRead && !getSentThisStep) fail("rule 5", "the read the save cancelled was not sent again");
      // Rule 4: a 409 is checked before it is a conflict.
      if (status === 409 && (!after.checking || !sameDraft(after.checking.mine, before.draft!) || after.conflict)) fail("rule 4", "a 409 was not checked first");
      // Rule 8.
      if (status === 422) {
        const fields = ((outcome.error as ProblemError).problem as { errors: { field: string }[] }).errors;
        const listed = fields.some((field) => field.field.startsWith("extensions"));
        const other = fields.some((field) => !field.field.startsWith("extensions"));
        if (listed !== Boolean(after.saveFailure?.list)) fail("rule 8", "a list error is not under the list");
        if (other !== Boolean(after.saveFailure?.form)) fail("rule 8", "a form error is not said, or one is said that wasn't");
      }
    }
    if (delivered.kind === "get" && outcome.ok && after.saved === null) fail("rule 6", "a read's answer was not shown");
    // Rule 6: a successful read or save clears a read's failure.
    if (outcome.ok && after.loadError !== null) fail("rule 6", "a failed read is still shown after a successful answer");
    if (delivered.kind === "get" && outcome.ok && before.checking) {
      // Rule 4: the read decides the 409, by the save that stored what it shows, never by content.
      const ours = oursDue > 0;
      reached.add(ours ? "409 after this page's own lost save" : "409 that is a conflict");
      // Rule 11: after its own earlier save explains the 409, the latest save is said to be not stored, unless that save holds its edits.
      if (ours && !sameDraft(toDraft(outcome.value), before.checking.mine)) {
        reached.add("409 explained by an earlier lost save, latest not stored");
        const said = after.saveFailure;
        if (!said || said.unknown || !said.notStored || said.saveId !== latest?.body?.saveId) fail("rule 11", "the latest save that got the 409 is not said to be not stored");
      }
      if (!ours && sameDraft(toDraft(outcome.value), before.checking.mine)) reached.add("409 whose edits another save holds");
      if (after.checking) fail("rule 4", "a read did not decide the 409");
      if (ours && after.conflict) fail("rule 4", "this page's own lost save shown as a conflict");
      if (ours && !(after.draft && sameDraft(after.draft, before.checking.mine) && after.base?.revision === outcome.value.revision)) {
        fail("rule 10", "after this page's own lost save the edits are not on top of it");
      }
      if (!ours && !(after.conflict && sameDraft(after.conflict.mine, before.checking.mine) && after.draft && sameDraft(after.draft, toDraft(outcome.value)))) {
        fail("rule 4", "a 409 that is a conflict does not show the saved policy and offer the edits");
      }
    }
    if (delivered.kind === "get" && outcome.ok && before.saveFailure?.unknown && before.saveFailure.saveId) {
      // Rule 6, from ground truth: the save landed, can never land (compare-and-set), or may still land.
      const failed = flights.find((other) => other.body?.saveId === before.saveFailure!.saveId)!;
      const body = failed.body!;
      // Ground truth: the server's record of which save stored the revision read.
      const landed = storedBy.get(`${failed.domain}:${outcome.value.revision}`) === failed.id;
      const gone = !landed && outcome.value.revision > body.expectedRevision;
      if (!landed && !gone) reached.add("outcome still unknown at its revision");
      if (landed && after.saveFailure) fail("rule 6", "a failure is shown for a save the read shows landed");
      if (gone && after.saveFailure && (after.saveFailure.unknown || !after.saveFailure.notStored)) {
        fail("rule 11", "what is stored now doesn't have the edits, and the form doesn't say so");
      }
      if (!landed && !gone && after.saveFailure && !after.saveFailure.unknown) fail("rule 6", "said not saved while the save may still land");
    }
    // Rule 6: a read drops a failure only with the edits it was about, never while they are still unsaved.
    if (delivered.kind === "get" && before.saveFailure && !after.saveFailure && after.draft && isDirty(after) && sameDraft(after.draft, before.draft!)) {
      fail("rule 6", "a read dropped the failure of edits that are still unsaved");
    }
    if (delivered.kind === "get" && outcome.ok && after.saved?.revision === outcome.value.revision) {
      // Rule 6: a read showing the draft makes it the base (it confirms nothing by itself).
      if (after.draft && sameDraft(after.draft, toDraft(after.saved)) && isDirty(after)) fail("rule 6", "a read showing the draft did not adopt it");
    }
  };

  const ext = () => random.pick(POOL);
  const userActions: [string, () => void | Promise<unknown>][] = [
    ["setEnabled", () => controller.setEnabled(random.chance(0.5))],
    ["setUseDefaults", () => controller.setUseDefaults(random.chance(0.5))],
    ["setBlockEncrypted", () => controller.setBlockEncrypted(random.chance(0.5))],
    ["add", () => controller.add([ext()])],
    ["remove", () => controller.remove(ext())],
    ["resetToDefaults", () => controller.resetToDefaults()],
    ["reapply", () => controller.reapply()],
    ["discard", () => controller.discard()],
    ["refresh", () => controller.refresh()],
  ];

  controller.open(domain);
  trace.push(`open ${domain}`);
  await flush();
  always(controller.getState());

  for (let step = 0; step < steps && violations.length === 0; step += 1) {
    const before = controller.getState();
    getSentThisStep = false;
    confirmDue = 0;
    oursDue = 0;
    confirmWhy = "";
    liveAtStart = flights.filter(live);
    let kind: StepKind = "world";
    let delivered: Delivered | null = null;
    let sameDomain = true;
    let saveOutcome: Promise<SaveOutcome> | null = null;
    let savingBefore = false;
    let refusal: SaveOutcome | null = null;
    const wasStopped = stopped;
    const roll = random.int(100);
    const pending = flights.filter((flight) => (!flight.settled && !flight.lost) || !flight.acted);
    /** The page closes, or opens a domain (the same one: React's double mount). */
    const openOrStop = (when: string) => {
      kind = "user";
      if (random.chance(0.2)) {
        stopped = true;
        if (before.saving) reached.add("stopped while saving");
        trace.push(`${step}: stop${when}`);
        controller.stop();
      } else {
        const next = random.chance(0.6) ? domain : random.pick(DOMAINS);
        sameDomain = sameDomain && next === domain;
        // Another domain forgets the sends of this one (rule 10).
        if (next !== domain) {
          unanswered = [];
          latest = null;
        }
        if (next !== domain && before.saving) reached.add("domain changed while saving");
        domain = next;
        stopped = false;
        trace.push(`${step}: open ${next}${when}`);
        controller.open(next);
      }
    };
    if (roll < 8) {
      openOrStop("");
    } else if (roll < 22) {
      kind = "user";
      savingBefore = before.saving;
      trace.push(`${step}: save (dirty=${isDirty(before)}, saving=${before.saving})`);
      const sentBefore = flights.length;
      saveOutcome = controller.save();
      const watched = { flight: flights.length > sentBefore ? flights.at(-1)! : null, answered: false };
      saves.push(watched);
      saveOutcome.then(
        (outcome) => {
          watched.answered = true;
          refusal = outcome;
          trace.push(`   save #${step}: ${outcome}`);
        },
        (error: unknown) => fail("rule 7", `save threw ${String(error)}`),
      );
      if (savingBefore) reached.add("second save while saving");
      if (before.conflict && before.draft) reached.add("save while a conflict is open");
      if (savingBefore && flights.length !== sentBefore) fail("rule 2", "a save while one waits sent a request");
    } else if (roll < 45) {
      kind = "user";
      const [name, action] = random.pick(userActions);
      trace.push(`${step}: ${name}`);
      const draft = before.draft;
      if (name === "reapply" && before.conflict && before.draft) reached.add("reapplied");
      void action();
      const acted = controller.getState();
      if (!stopped) {
        // Rule 4, for user steps too: only discard and reapply end a conflict; nothing the user does ends a 409 being checked.
        if (before.conflict && name !== "discard" && name !== "reapply" && !(acted.conflict && sameDraft(acted.conflict.mine, before.conflict.mine))) {
          fail("rule 4", `${name} dropped the edits of a conflict`);
        }
        if (before.checking && !(acted.checking && exactDraft(acted.draft, before.checking.mine))) fail("rule 4", `${name} changed a 409 being checked`);
        if (before.checking) reached.add("edit while a 409 is checked");
      }
      // A failure was about the edits it was sent with: a new edit clears it.
      const edited = controller.getState();
      if (!stopped && draft && edited.draft && !exactDraft(draft, edited.draft) && edited.saveFailure) fail("rule 6", `${name} kept the failure of other edits`);
      if (before.saving && !exactDraft(controller.getState().draft, draft)) fail("rule 2", `${name} changed the draft while saving`);
    } else if (roll < 55) {
      const entry = random.pick(DOMAINS);
      const extensions = sorted(POOL.filter(() => random.chance(0.4)));
      // Now and then the content of one of this admin's saves (ABA): only the save id tells them apart.
      const copied = [...flights].reverse().find((flight) => flight.kind === "put" && flight.domain === entry);
      const next =
        copied && random.chance(0.4)
          ? { enabled: copied.body!.enabled, useDefaults: copied.body!.useDefaults, extensions: copied.body!.extensions, blockEncrypted: copied.body!.blockEncrypted }
          : { enabled: random.chance(0.8), useDefaults: random.chance(0.4), extensions, blockEncrypted: random.chance(0.5) };
      store(entry, next);
      trace.push(`${step}: another admin saves ${entry} r${server.get(entry)!.revision} ${JSON.stringify(next)}`);
    } else if (roll < 90 && pending.length > 0) {
      const flight = random.pick(pending);
      const fate = random.int(10);
      if (flight.settled) {
        // An aborted request reaching the server anyway.
        trace.push(`${step}: #${flight.id} reaches the server after its abort`);
        act(flight);
      } else if (fate < 7) {
        trace.push(`${step}: #${flight.id} answers`);
        // An answer to a request the controller gave up on (an abort the I/O ignored) is no answer to it.
        const waited = live(flight);
        deliver(flight);
        if (waited) delivered = { kind: flight.kind, outcome: flight.outcome!, cancelledRead: flight.cancelledRead };
        // The user acts in the same tick as the answer, now and then.
        const sameTick = random.int(20);
        if (sameTick < 2) {
          if (waited) reached.add("answer and page change in one tick");
          openOrStop(" in the same tick");
        } else if (sameTick < 3) {
          kind = "user";
          trace.push(`${step}: and save in the same tick`);
          controller.save().catch((error: unknown) => fail("rule 7", `save threw ${String(error)}`));
        } else if (sameTick < 5) {
          kind = "user";
          const [name, action] = random.pick(userActions);
          trace.push(`${step}: and ${name} in the same tick`);
          void action();
        }
        // A request the same-tick action cancelled (a stop, an open, a save cancelling a read): its answer is never seen.
        if (waited && !flight.signal.aborted) note(flight, flight.outcome!);
      } else if (fate < 8) {
        trace.push(`${step}: #${flight.id} is lost after the server acted`);
        act(flight);
        flight.lost = true;
      } else if (fate < 9) {
        trace.push(`${step}: #${flight.id} is lost before the server`);
        flight.lost = true;
        flight.acted = true;
      } else {
        trace.push(`${step}: #${flight.id} fails on the network`);
        const waited = live(flight);
        // The server may have acted before the connection broke.
        if (random.chance(0.5)) act(flight);
        flight.acted = true;
        flight.settled = true;
        const error = new NetworkError(new TypeError("Failed to fetch"));
        if (waited) {
          delivered = { kind: flight.kind, outcome: { ok: false, error }, cancelledRead: flight.cancelledRead };
          note(flight, delivered.outcome);
        }
        flight.reject(error);
      }
    } else if (timers.length > 0) {
      const timer = timers.reduce((first, candidate) => (candidate.at < first.at ? candidate : first));
      now = Math.max(now, timer.at);
      trace.push(`${step}: ${REQUEST_MS / 1000} s pass`);
      const waiting = flights.filter(live);
      timers = timers.filter((candidate) => candidate !== timer);
      timer.callback();
      // The request whose time limit passed failed for the controller.
      const expired = waiting.find((flight) => flight.signal.aborted);
      if (expired) {
        reached.add(`timeout ${expired.kind}`);
        delivered = { kind: expired.kind, outcome: { ok: false, error: new Error("timeout") }, cancelledRead: expired.cancelledRead };
        note(expired, delivered.outcome);
      }
    } else {
      continue;
    }
    await flush();
    const after = controller.getState();
    if (saveOutcome && savingBefore) {
      // A refusal answers at once; the model never waits for a save on its way.
      if (refusal !== "refused") fail("rule 2", `a save while one waits answered ${refusal ?? "nothing yet"}`);
    }
    if (kind === "user" && stopped) {
      // Rule 7: everything on its way is cancelled.
      if (flights.some(live)) fail("rule 7", "a request is still on its way after stop");
    }
    if (kind === "user" && !sameDomain) {
      if (flights.some((flight) => live(flight) && flight.domain !== domain)) fail("rule 1", "a request for the other domain is still on its way");
    }
    always(after);
    for (const watched of saves) {
      if (!watched.answered && (!watched.flight || !live(watched.flight))) fail("rule 7", `the save of #${watched.flight?.id} never answered`);
    }
    // Rule 7: after stop nothing changes, whatever arrives and whatever is clicked.
    if (stopped && before.domain !== null && wasStopped && after !== before) fail("rule 7", "the state changed after stop");
    if (kind === "world") worldStep(before, after, delivered, sameDomain);
    // Checks that hold after user steps too.
    if (!stopped && sameDomain && kind === "user" && before.saving && after.saving && !exactDraft(before.draft, after.draft)) {
      fail("rule 2", "the draft changed while saving");
    }
  }
  if (violations.length > 0) {
    throw new Error(`seed ${seed}: ${violations.join("; ")}\n${trace.slice(-80).join("\n")}`);
  }
}

function explain(error: unknown): string {
  if (error instanceof ProblemError) return `${error.status} ${error.code}`;
  return error instanceof Error ? error.name : String(error);
}

describe("attachments controller: model", () => {
  it("keeps every rule under random interleavings", async () => {
    const base = Number(process.env.MODEL_SEED ?? 1);
    const runs = Number(process.env.MODEL_RUNS ?? 300);
    for (let seed = base; seed < base + runs; seed += 1) await runModel(seed, 200);
  });

  // The model is only as good as what it reaches: each of these must happen in the runs above.
  it("reaches conflicts, adoptions, failures and abandoned saves", () => {
    for (const event of [
      "read",
      "read failed",
      "saved",
      "save while a conflict is open",
      "409 whose edits another save holds",
      "another save with a lost save's content",
      "read after a 409 failed",
      "outcome still unknown at its revision",
      "409 after this page's own lost save",
      "409 explained by an earlier lost save, latest not stored",
      "earlier lost save confirmed under a later save",
      "lost save confirmed by a read",
      "409 that is a conflict",
      "edit while a 409 is checked",
      "save failed 0",
      "save failed 409",
      "save failed 422",
      "save failed 500",
      "save failed 403",
      "answer and page change in one tick",
      "timeout get",
      "timeout put",
      "adopted",
      "reapplied",
      "stopped while saving",
      "domain changed while saving",
      "second save while saving",
    ]) {
      expect(reached, event).toContain(event);
    }
  });
});
