import { NetworkError, ProblemError, type ProblemDocument } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import type { AttachmentPolicy, UpdateAttachmentPolicy } from "../api/attachments.ts";
import { AttachmentsController, conflictChanges, isDirty, isFrozen, outcomeView, REQUEST_MS, type AttachmentsState, type AttemptOutcome, type Clock, type OutcomeView, type SaveOutcome } from "./controller.ts";
import { changesOf, sameDraft, toDraft, toUpdate, type Changes, type Draft } from "./draft.ts";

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
  // Consecutive small seeds start xorshift32 on nearly the same bits, so their runs make nearly the same
  // first choices: the seed is mixed first (murmur3's finalizer) so that each seed starts somewhere else.
  let state = seed >>> 0;
  state = Math.imul(state ^ (state >>> 16), 0x85eb_ca6b) >>> 0;
  state = Math.imul(state ^ (state >>> 13), 0xc2b2_ae35) >>> 0;
  state = (state ^ (state >>> 16)) >>> 0 || 1;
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
  fault: "none" | "invalid" | "forbidden" | "unauthorized" | "notFound" | "server" | "serverActed";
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

/**
 * How often each thing happens. The calm profile is a page in use; the others are a bad network with
 * the page left open, each tuned so that a long chain happens often enough to be checked: a late save
 * landing after its domain was created again, or a 409 whose read fails before the edits change.
 */
interface Profile {
  /** Upper bounds of a roll out of 100: open or stop, save, user edit, another admin saves, domain created again, an answer; the rest is time passing. */
  rolls: [number, number, number, number, number, number];
  stopChance: number;
  sameDomainChance: number;
  /** Of 10: below the first an answer arrives, then lost after the server acted, lost before it; the rest fails on the network. */
  fates: [number, number, number];
  getFaults: readonly ("none" | "forbidden" | "server")[];
  putFaults: readonly Flight["fault"][];
  copyChance: number;
  /** The chance that an aborted request picked reaches the server now (else it stays in the network). */
  lateChance: number;
  /** The chance that another admin's save, or a domain created again, is about the domain open. */
  openDomainChance: number;
  /** How many of the user's edit actions are a refresh (Try again, Check again). */
  refreshes: number;
  /** Steps after another admin's save or a domain created again during which that domain changes no more from outside. */
  quietSteps: number;
  /** The chance, each step, that the world makes the move the page is most fragile to now (see `adversary`), when there is one. */
  adversary: number;
}
const CALM: Profile = {
  rolls: [8, 22, 45, 55, 57, 90],
  stopChance: 0.2,
  sameDomainChance: 0.6,
  fates: [7, 8, 9],
  getFaults: ["none", "none", "none", "none", "none", "none", "forbidden", "server"],
  putFaults: ["none", "none", "none", "none", "invalid", "forbidden", "unauthorized", "notFound", "server", "serverActed"],
  copyChance: 0.4,
  lateChance: 1,
  openDomainChance: 0.5,
  refreshes: 1,
  quietSteps: 0,
  adversary: 0,
};
/** Domains created again while saves are still in the network: late saves land on a revision 0 that came back. */
const RECREATED: Profile = {
  rolls: [3, 18, 36, 40, 48, 84],
  stopChance: 0.02,
  sameDomainChance: 1,
  fates: [5, 7, 8],
  getFaults: ["none", "none", "none", "none", "none", "none", "none", "none", "forbidden", "server"],
  putFaults: ["none", "none", "none", "none", "invalid", "forbidden", "unauthorized", "notFound", "server", "serverActed"],
  copyChance: 0.6,
  lateChance: 0.05,
  openDomainChance: 0.9,
  refreshes: 10,
  quietSteps: 25,
  adversary: 0.6,
};
/** Reads that fail and answers lost after the server acted, in a quiet domain: 409s caused by this page's own lost saves, checked by reads that fail. */
const FLAKY: Profile = {
  rolls: [3, 16, 42, 44, 45, 84],
  stopChance: 0.05,
  sameDomainChance: 0.95,
  fates: [5, 8, 9],
  getFaults: ["none", "none", "none", "forbidden", "server"],
  // Saves that are carried out without an answer saying so.
  putFaults: ["none", "none", "none", "serverActed", "serverActed", "serverActed", "server", "invalid", "forbidden"],
  copyChance: 0.4,
  lateChance: 0.3,
  openDomainChance: 0.9,
  refreshes: 4,
  quietSteps: 0,
  adversary: 0.6,
};

async function runModel(seed: number, steps: number, profile: Profile = CALM): Promise<void> {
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
  const server = new Map<string, { revision: number; stored: Stored; updatedAt: string | null; saveId: string | null; history: Map<number, Stored>; write: number }>();
  /**
   * Ground truth the controller never sees: every write the server made (a save, a domain created again)
   * has its own number, even when two of them have the same revision (a domain created again is at 0 again).
   */
  let writes = 0;
  const writeOf = new WeakMap<AttachmentPolicy, number>();
  for (const domain of DOMAINS) {
    const stored = { enabled: true, useDefaults: true, extensions: [], blockEncrypted: false };
    server.set(domain, { revision: 0, stored, updatedAt: null, saveId: null, history: new Map([[0, stored]]), write: ++writes });
  }
  /** One revision sequence for all domains, as the server has (docs/attachments.md section 6). */
  let sequence = 0;
  let others = 0;
  const policyOf = (domain: string): AttachmentPolicy => {
    const entry = server.get(domain)!;
    const { stored } = entry;
    const policy: AttachmentPolicy = {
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
    writeOf.set(policy, entry.write);
    return policy;
  };
  /** Ground truth: which save of this admin stored each revision, as `domain:revision` → flight id. */
  const storedBy = new Map<string, number>();
  const store = (domain: string, next: Stored, flight?: Flight) => {
    const entry = server.get(domain)!;
    entry.revision = ++sequence;
    entry.write = ++writes;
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
   * Rules 10 and 11, from the model's side: the save attempts of the open domain, with what the
   * controller could know of each, from ground truth (which save stored each revision) and the
   * answers it saw.
   */
  interface Truth {
    flight: Flight;
    outcome: AttemptOutcome;
    /** A 409 a read decided; with "mine", an earlier save of this page explained it. */
    decided: boolean;
    /** The answer the controller saw: ok, a 409, a definite refusal, or none (unknown). */
    answer: "ok" | "conflict" | "refused" | "unknown" | null;
    /** The policies the controller read after that answer, in order. */
    readsAfter: AttachmentPolicy[];
    /** The form held its edits when the read deciding a 409 arrived. */
    heldAtDecision: boolean;
    /** A 409 whose deciding read showed an earlier save of this page with exactly these edits (rule 11: counts as stored). */
    storedByEarlier: boolean;
    /** The server write the edits were made from (ground truth), and what the page could see of it. */
    baseWrite: number;
    base: { revision: number; saveId: string | null };
  }
  /** The draft of the last save refused here with too many extensions, while it is the form's draft. */
  let tooManyDue = false;
  let ledger: Truth[] = [];
  /** A read this step showed a revision stored by one of this page's saves (ground truth). */
  let oursDue = 0;
  /** The read of this step decided the latest 409, while the form held its edits: how. */
  let decision: "mine" | "conflict" | null = null;
  /** The read of this step opened a conflict for a lost save another save passed (review D3). */
  let passedConflict = false;
  /** The last policy the controller was given (a read or a save's answer), for the open domain. */
  let lastRead: AttachmentPolicy | null = null;
  /** The conflict the administrator must be offering, from the model's own record (rule 4). */
  let modelConflict: { fromRevision: number; mine: Draft; cause: "refused" | "passed" } | null = null;
  /** Until which step each domain changes no more from outside (`Profile.quietSteps`). */
  const quietUntil = new Map<string, number>(DOMAINS.map((name) => [name, 0]));
  /** The domains deleted and created again (their revision went back to 0). */
  const recreated = new Set<string>();
  const ourIds = () => new Set(ledger.map((truth) => truth.flight.id));
  /** Ground truth: the save of this page that stored this revision, if any. */
  const storedByUs = (target: string, revision: number) => {
    const id = storedBy.get(`${target}:${revision}`);
    return id !== undefined && ourIds().has(id) ? id : null;
  };
  /** What a policy read (or a save's own answer) tells of each attempt (rule 10): stored is ground truth. */
  const settleTruth = (value: AttachmentPolicy) => {
    for (const truth of ledger) {
      if (storedBy.get(`${truth.flight.domain}:${value.revision}`) === truth.flight.id) truth.outcome = "stored";
    }
  };
  /** Ground truth: the save stored something at some point of the run. */
  const everStored = (truth: Truth) => [...storedBy.values()].includes(truth.flight.id);
  /** Ground truth: never landed, and never will: not stored, and no copy of the request is left in the network. */
  const neverLanded = (truth: Truth) => truth.flight.acted && !everStored(truth);
  /** Ground truth at the time of the check: a policy the page saw was produced by this attempt. */
  const storedSeen = (truth: Truth) =>
    truth.answer === "ok" || truth.readsAfter.some((read) => storedBy.get(`${truth.flight.domain}:${read.revision}`) === truth.flight.id);
  /**
   * After an attempt without an answer, the page read what another write put there: a server write (ground
   * truth) other than the one its edits were made from, and not this attempt's. The one thing the page
   * can't see: a domain created again at revision 0 looks like the revision 0 it had (same revision, no
   * save id), so that read is no news to it.
   */
  const passed = (truth: Truth) =>
    truth.answer === "unknown" &&
    !storedSeen(truth) &&
    truth.readsAfter.some((read) => writeOf.get(read) !== truth.baseWrite && !(read.revision === truth.base.revision && read.saveId === truth.base.saveId));
  /** What a delivery the controller saw means for the ledger. */
  const note = (flight: Flight, outcome: Outcome) => {
    if (flight.kind === "put") {
      const truth = ledger.find((entry) => entry.flight === flight);
      if (!truth) return;
      if (outcome.ok) {
        truth.outcome = "stored";
        truth.answer = "ok";
        settleTruth(outcome.value);
        lastRead = outcome.value;
      } else {
        const status = statusOf(outcome.error);
        truth.outcome = status === 409 ? "conflict" : status !== 0 && status < 500 ? "refused" : "unknown";
        truth.answer = truth.outcome as Truth["answer"];
      }
      return;
    }
    if (!outcome.ok) return;
    const value = outcome.value;
    lastRead = value;
    const held = controller.getState().draft;
    const latestTruth = ledger.at(-1);
    const passedBefore = latestTruth ? passed(latestTruth) : false;
    if (latestTruth?.answer) latestTruth.readsAfter.push(value);
    settleTruth(value);
    const ours = storedByUs(flight.domain, value.revision) !== null;
    if (ours) {
      oursDue += 1;
      reached.add("read shows a save of this page");
    } else if (ledger.some((truth) => sameDraft(draftOf(truth.flight.body!), toDraft(value)))) {
      // ABA: another save with the content of one of this page's: only ids tell them apart.
      reached.add("another save with a lost save's content");
    }
    const latest = ledger.at(-1);
    // Rule 4 (review D3): a read showing another save past the base of a lost save whose edits the form
    // holds opens the conflict, unless what is stored is those edits.
    if (latest && latest.answer === "unknown" && !passedBefore && passed(latest) && !ours && held && sameDraft(held, draftOf(latest.flight.body!)) && !sameDraft(toDraft(value), draftOf(latest.flight.body!))) {
      modelConflict = { fromRevision: latest.flight.body!.expectedRevision, mine: draftOf(latest.flight.body!), cause: "passed" };
      passedConflict = true;
      // Ground truth: the save went through, and another replaced it. The page can't tell (rule 10).
      if (everStored(latest)) reached.add("a lost save that was saved, then passed, opens a conflict");
      reached.add("lost save passed by another save: conflict");
    }
    if (latestTruth && passedBefore && storedSeen(latestTruth)) reached.add("a read names a save a read had passed");
    if (latest && latest.outcome === "conflict" && !latest.decided) {
      if (ours && !(held && sameDraft(held, draftOf(latest.flight.body!)))) reached.add("409 decided by a read naming an earlier save, after an edit");
      latest.decided = true;
      latest.heldAtDecision = Boolean(held && sameDraft(held, draftOf(latest.flight.body!)));
      if (held && sameDraft(held, draftOf(latest.flight.body!))) {
        decision = ours ? "mine" : "conflict";
        if (!ours) modelConflict = { fromRevision: latest.flight.body!.expectedRevision, mine: draftOf(latest.flight.body!), cause: "refused" };
        if (ours && sameDraft(toDraft(value), draftOf(latest.flight.body!))) {
          latest.outcome = "stored";
          latest.storedByEarlier = true;
        }
      }
    }
  };
  /** What the form must say (rule 11), computed from the ledger, the network and ground truth. */
  /** A save on its way, from the network. */
  const savingNow = () => flights.some((flight) => flight.kind === "put" && live(flight));
  /** Unsaved edits: the form holds something else than the last policy the controller was given. */
  const dirtyNow = (state: AttachmentsState) => Boolean(state.draft && lastRead && !sameDraft(state.draft, toDraft(lastRead)));
  /**
   * The spec of what the form says about saving (rule 11), as a table: the first row whose facts hold
   * gives the message. The facts come from the model's own records and ground truth at the time of the
   * check (the network, `storedBy`, the conflict the model expects); nothing but the form's draft is
   * taken from the controller.
   */
  interface Facts {
    saving: boolean;
    tooMany: boolean;
    /** The form holds the latest attempt's edits. */
    holds: boolean;
    answer: Truth["answer"];
    stored: boolean;
    passed: boolean;
    /** A read was seen since a 409. */
    decided: boolean;
    conflictOpen: boolean;
    reading: boolean;
    dirty: boolean;
    by: "mine" | "other";
  }
  const SPEC: [string, (facts: Facts) => boolean, (facts: Facts) => string][] = [
    ["a save on its way", (f) => f.saving, () => "saving"],
    ["too many extensions to send", (f) => f.tooMany, () => "tooMany"],
    ["the form holds other edits, or none were sent", (f) => !f.holds, () => "none"],
    ["the latest save is stored", (f) => f.stored, () => "none"],
    ["refused outright", (f) => f.answer === "refused", () => "refused"],
    ["a 409 no read has decided yet", (f) => f.answer === "conflict" && !f.decided, (f) => (f.reading ? "checking" : "notStoredUnchecked")],
    ["a 409 decided, or a lost save passed: the conflict shows itself", (f) => (f.answer === "conflict" || f.passed) && f.conflictOpen, () => "none"],
    ["a 409 decided, or a lost save passed, with nothing unsaved", (f) => (f.answer === "conflict" || f.passed) && !f.dirty, () => "none"],
    ["a 409 decided, or a lost save passed: not stored, saying who", (f) => f.answer === "conflict" || f.passed, (f) => `notStored:${f.by}`],
    ["no answer, nothing seen past it", (f) => f.answer === "unknown", (f) => (f.reading ? "checking" : "unconfirmed")],
    ["anything else", () => true, () => "none"],
  ];
  const factsOf = (state: AttachmentsState): Facts => {
    const latest = ledger.at(-1);
    return {
      saving: savingNow(),
      tooMany: tooManyDue,
      holds: Boolean(latest && state.draft && sameDraft(state.draft, draftOf(latest.flight.body!))),
      answer: latest?.answer ?? null,
      stored: latest ? storedSeen(latest) || latest.storedByEarlier : false,
      passed: latest ? passed(latest) : false,
      decided: Boolean(latest && latest.readsAfter.length > 0),
      conflictOpen: modelConflict !== null,
      reading: flights.some((flight) => flight.kind === "get" && live(flight)),
      dirty: dirtyNow(state),
      by: lastRead && storedByUs(domain, lastRead.revision) !== null ? "mine" : "other",
    };
  };
  const expectedView = (state: AttachmentsState): string => {
    const facts = factsOf(state);
    // "Not stored" is said from what the page could see; ground truth tells whether the save is gone for good.
    const latest = ledger.at(-1);
    if (latest && facts.passed && facts.holds) reached.add(neverLanded(latest) ? "passed, and never landed" : "passed, still in the network");
    const row = SPEC.find(([, when]) => when(facts))!;
    reached.add(`spec: ${row[0]}`);
    return row[2](facts);
  };
  const viewOf = (view: OutcomeView) => (view.kind === "notStored" ? `notStored:${view.by}` : view.kind);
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
      if (state.conflict || isFrozen(state)) fail("rule 4", "a save while a conflict is open or a 409 is checked");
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
        fault:
          kind === "put"
            ? random.pick(profile.putFaults)
            : random.pick(profile.getFaults),
        // Rule 5: the read this save cancelled (on its way when the step began, aborted now).
        cancelledRead: kind === "put" && liveAtStart.some((other) => other.kind === "get" && other.signal.aborted),
        honoursAbort: random.chance(0.8),
        resolve,
        reject,
      };
      flights.push(flight);
      if (kind === "put") {
        const baseWrite = state.base ? writeOf.get(state.base) : undefined;
        if (baseWrite === undefined) fail("model", "a save from a base the server never answered");
        ledger.push({ flight, outcome: "pending", decided: false, answer: null, readsAfter: [], heldAtDecision: false, storedByEarlier: false, baseWrite: baseWrite ?? -1, base: { revision: state.base?.revision ?? -1, saveId: state.base?.saveId ?? null } });
      }
      // More than 500 extensions are never sent.
      if (kind === "put" && body!.extensions.length > 500) fail("rule 8", `${body!.extensions.length} extensions sent`);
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
      // Reads fail too: a role taken away (403), a server error (503).
      flight.outcome =
        flight.fault === "forbidden"
          ? { ok: false, error: new ProblemError(403, { code: "admin.forbidden" }) }
          : flight.fault === "server"
            ? { ok: false, error: new ProblemError(503, { code: "server.error" }) }
            : { ok: true, value: policyOf(flight.domain) };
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
        [],
      ]);
      flight.outcome = { ok: false, error: new ProblemError(422, { code: "request.invalid", errors } as ProblemDocument) };
    } else if (flight.fault === "forbidden" || flight.fault === "unauthorized" || flight.fault === "notFound") {
      // A definite refusal (a role taken away, the session gone, the domain deleted): nothing stored.
      const [status, code] = flight.fault === "forbidden" ? [403, "admin.forbidden"] : flight.fault === "unauthorized" ? [401, "auth.required"] : [404, "not_found"];
      flight.outcome = { ok: false, error: new ProblemError(status as number, { code: code as string }) };
    } else {
      if (flight.fault !== "server") {
        const truth = ledger.find((entry) => entry.flight === flight);
        // Its revision is back (0), but not the write its edits were made from.
        if (truth && truth.baseWrite !== entry.write) reached.add("save from revision 0 lands after its domain was created again");
        store(flight.domain, { ...body }, flight);
      }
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
    const reported = state.attempts.at(-1)?.error ?? state.loadError;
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
    // Rule 4: a 409 being checked is no conflict yet.
    if (isFrozen(state) && state.conflict) fail("rule 4", "a conflict and a 409 being checked at once");
    // The controller's own views agree with the model's records: saving, unsaved edits, and the conflict offered.
    if (state.saving !== savingNow()) fail("rule 2", `saving is ${state.saving}, the network says ${savingNow()}`);
    if (state.draft && lastRead && isDirty(state) !== dirtyNow(state)) fail("rule 9", `unsaved edits disagree with the last policy read: dirty ${isDirty(state)}, base r${state.base?.revision}, saved r${state.saved?.revision}, last read r${lastRead.revision}, draft ${JSON.stringify(state.draft)}, last ${JSON.stringify(toDraft(lastRead))}`);
    if (Boolean(state.conflict) !== Boolean(modelConflict)) fail("rule 4", `a conflict is ${state.conflict ? "" : "not "}offered, the record says otherwise`);
    // Rule 4: a conflict lists only what the policy stored now doesn't have yet.
    if (state.conflict && lastRead) {
      const listed = conflictChanges(state)!;
      const inForce = lastRead.extensions;
      const stale =
        (listed.enabled !== undefined && listed.enabled === lastRead.enabled) ||
        (listed.useDefaults !== undefined && listed.useDefaults === lastRead.useDefaults) ||
        (listed.blockEncrypted !== undefined && listed.blockEncrypted === lastRead.blockEncrypted) ||
        listed.added.some((extension) => inForce.includes(extension)) ||
        listed.removed.some((extension) => !inForce.includes(extension));
      if (stale) fail("rule 4", `the conflict lists ${JSON.stringify(listed)}, some of it already in what is stored`);
    }
    // Rule 4: while a conflict is open the form shows what is stored now.
    if (state.conflict && lastRead && (!state.draft || !sameDraft(state.draft, toDraft(lastRead)))) fail("rule 4", "a conflict is open and the form shows something else than what is stored");
    if (state.conflict && modelConflict) {
      if (state.conflict.from.revision !== modelConflict.fromRevision) fail("rule 4", `the conflict is from r${state.conflict.from.revision}, its edits from r${modelConflict.fromRevision}`);
      if (!sameDraft(state.conflict.mine, modelConflict.mine)) fail("rule 4", "the conflict offers other edits than the save that got the 409");
      // Rule 10: a conflict says how it came: refused by a 409 (not saved), or passed (saved or not).
      if (state.conflict.cause !== modelConflict.cause) fail("rule 10", `a conflict ${modelConflict.cause} says it was ${state.conflict.cause}`);
      // The changes listed are the administrator's own: from the policy their edits were made from, as the server had it.
      const was = historical(domain, modelConflict.fromRevision)!;
      const from = { ...state.conflict.from, enabled: was.enabled, useDefaults: was.useDefaults, blockEncrypted: was.blockEncrypted, extensions: was.useDefaults ? [...DEFAULTS] : [...was.extensions] };
      if (JSON.stringify(changesOf(state.conflict.from, state.conflict.mine)) !== JSON.stringify(changesOf(from, modelConflict.mine))) fail("rule 4", "the conflict lists other changes than the administrator made");
    }
    // Rule 11: what the form says, from ground truth.
    const said = viewOf(outcomeView(state));
    const due = expectedView(state);
    if (said !== due) fail("rule 11", `the form says ${said}, the facts call for ${due}`);
    else reached.add(`says ${said}`);
    // Rule 9: without unsaved edits, the form shows the latest policy read.
    if (state.draft && state.saved && !isDirty(state)) {
      if (!sameDraft(state.draft, toDraft(state.saved)) || state.base?.revision !== state.saved.revision) {
        fail("rule 9", `a clean draft on r${state.base?.revision} while r${state.saved.revision} was read`);
      }
    }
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
    // Rule 5: never back in time (a domain created again starts at 0 again).
    if (before.saved && after.saved && after.saved.revision < before.saved.revision && !(after.saved.revision === 0 && recreated.has(domain))) {
      fail("rule 5", `saved went back from r${before.saved.revision} to r${after.saved.revision}`);
    }
    // Rule 2: the draft being saved stays as sent.
    if (before.saving && after.saving && !exactDraft(before.draft, after.draft)) fail("rule 2", "the draft changed while saving");
    // Rule 4: unsaved edits stay in the form, or are kept in the conflict.
    if (isDirty(before)) {
      const kept =
        (after.draft !== null && sameDraft(after.draft, before.draft!)) ||
        (after.conflict !== null && sameDraft(after.conflict.mine, before.draft!));
      if (!kept) fail("rule 4", "unsaved edits were dropped");
      // Rule 3: base moves under unsaved edits only when the server has them: they are saved, a read
      // confirmed this page's own save (rule 10), or the read deciding a 409 moved them to the conflict.
      if (decision !== "conflict" && !passedConflict && oursDue === 0 && after.base && before.base && after.base.revision !== before.base.revision && after.draft && !(sameDraft(after.draft, before.draft!) && !isDirty(after))) {
        fail("rule 3", `base moved from r${before.base.revision} to r${after.base.revision} under unsaved edits`);
      }
    }
    // Rule 9: what arrives never makes unsaved edits: a form without them follows what is read.
    if (before.draft && !isDirty(before) && isDirty(after)) fail("rule 9", "unsaved edits the administrator never made");
    // Rule 9: a read never replaces a draft of the same meaning: what only the form holds (the custom list
    // kept while the default list is chosen) stays (CodeRabbit 4985911396).
    if (delivered?.kind === "get" && delivered.outcome.ok && before.draft && sameDraft(before.draft, toDraft(delivered.outcome.value))) {
      if (!after.draft || !exactDraft(after.draft, before.draft)) fail("rule 9", `a read of the same meaning replaced the draft ${JSON.stringify(before.draft)} with ${JSON.stringify(after.draft)}`);
      if (before.draft.useDefaults && !sameList(sorted(before.draft.custom), sorted(DEFAULTS))) {
        reached.add("inactive custom list kept by a read");
        if (storedByUs(domain, delivered.outcome.value.revision) !== null) reached.add("inactive custom list kept by a read naming a save of this page");
      }
    }
    // Rule 4: a conflict ends only by reapply or discard (user steps), whatever is read.
    if (before.conflict && after.conflict !== before.conflict) fail("rule 4", "a conflict changed or ended without the administrator");
    // Rule 10: a read naming one of this page's saves moves base to it.
    if (delivered?.kind === "get" && delivered.outcome.ok && after.draft && storedByUs(domain, delivered.outcome.value.revision) !== null) {
      if (after.base?.revision !== delivered.outcome.value.revision) fail("rule 10", `a read named a save of this page (r${delivered.outcome.value.revision}), base stayed r${after.base?.revision}`);
    }
    // Rule 4: a failed read unfreezes the edits a 409 froze.
    if (delivered?.kind === "get" && !delivered.outcome.ok && isFrozen(after)) fail("rule 4", "the edits stay frozen after the read failed");
    // Rule 4: a failed read leaves the edits and their base as they were.
    if (delivered?.kind === "get" && !delivered.outcome.ok) {
      if (!exactDraft(after.draft, before.draft) || after.base !== before.base) fail("rule 4", "a failed read changed the edits or their base");
      if (isFrozen(before)) reached.add("read after a 409 failed");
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
      // Rule 6: read again when the outcome is unknown, or after a 409.
      if ((status === 409 || status === 0 || status >= 500) && !getSentThisStep) fail("rule 6", `no read after ${explain(outcome.error)}`);
      // Rule 5: the read the save cancelled is sent again.
      if (delivered.cancelledRead && !getSentThisStep) fail("rule 5", "the read the save cancelled was not sent again");
      // Rule 4: a 409 is checked before it is a conflict, its edits frozen meanwhile.
      if (status === 409 && (!isFrozen(after) || !exactDraft(after.draft, before.draft) || after.conflict)) fail("rule 4", "a 409 was not checked first");
      // Rule 8.
      if (status === 422) {
        const fields = ((outcome.error as ProblemError).problem as { errors: { field: string }[] }).errors;
        const listed = fields.some((field) => field.field.startsWith("extensions"));
        const other = fields.some((field) => !field.field.startsWith("extensions"));
        const view = outcomeView(after);
        const invalid = view.kind === "refused" ? view.invalid : null;
        // The index names the extension as sent.
        const indexed = fields.find((field) => /^extensions\[\d+\]$/.test(field.field));
        const sentBody = ledger.at(-1)?.flight.body;
        if (indexed && sentBody && invalid?.list?.extension !== (sentBody.extensions[Number(/\d+/.exec(indexed.field)![0])] ?? null)) fail("rule 8", "a 422 names another extension than the one sent at its index");
        if (listed !== Boolean(invalid?.list)) fail("rule 8", "a list error is not under the list");
        // Said for the whole form: a field the list doesn't hold, or nothing named for the list.
        if ((other || !listed) !== Boolean(invalid?.form)) fail("rule 8", "a form error is not said, or one is said that wasn't");
      }
    }
    if (delivered.kind === "get" && outcome.ok && after.saved === null) fail("rule 6", "a read's answer was not shown");
    // Rule 6: a successful read or save clears a read's failure.
    if (outcome.ok && after.loadError !== null) fail("rule 6", "a failed read is still shown after a successful answer");
    if (delivered.kind === "get" && outcome.ok && decision) {
      // Rule 4: the read decides the 409 by the save that stored what it shows, never by content.
      const latest = ledger.at(-1)!;
      const edits = draftOf(latest.flight.body!);
      reached.add(decision === "mine" ? "409 after this page's own lost save" : "409 that is a conflict");
      if (decision === "conflict" && sameDraft(toDraft(outcome.value), edits)) reached.add("409 whose edits another save holds");
      if (isFrozen(after)) fail("rule 4", "a read did not decide the 409");
      if (decision === "mine" && (after.conflict || !after.draft || !sameDraft(after.draft, edits) || after.base?.revision !== outcome.value.revision)) {
        fail("rule 10", "after this page's own save the edits are not on top of it");
      }
      if (decision === "conflict" && !(after.conflict && sameDraft(after.conflict.mine, edits) && after.draft && sameDraft(after.draft, toDraft(outcome.value)))) {
        fail("rule 4", "a 409 that is a conflict does not show the saved policy and offer the edits");
      }
    }
    if (delivered.kind === "get" && outcome.ok && after.saved?.revision === outcome.value.revision) {
      // Rule 6: a read showing the draft makes it the base (it confirms nothing by itself).
      if (after.draft && sameDraft(after.draft, toDraft(after.saved)) && isDirty(after)) fail("rule 6", "a read showing the draft did not adopt it");
    }
  };

  /** A save asked for with too many extensions is refused here, when nothing else stops it (rule 8). */
  const expectTooMany = (state: AttachmentsState) => {
    const latestTruth = ledger.at(-1);
    const frozenModel = Boolean(
      latestTruth &&
        latestTruth.answer === "conflict" &&
        latestTruth.readsAfter.length === 0 &&
        state.draft &&
        sameDraft(state.draft, draftOf(latestTruth.flight.body!)) &&
        flights.some((flight) => flight.kind === "get" && live(flight)),
    );
    const tooMany = Boolean(state.draft && !state.draft.useDefaults && state.draft.custom.length > 500);
    if (tooMany && !stopped && !savingNow() && !modelConflict && !frozenModel && dirtyNow(state)) {
      tooManyDue = true;
      reached.add("too many extensions");
    }
  };
  /**
   * The spec of Reapply (rule 4), written here apart from draft.ts: each setting the administrator
   * changed from the policy their edits were made from (as the server had it) takes their value; of the
   * types they added or removed, those the policy stored now doesn't block yet, or still blocks, are
   * added to or removed from its list in force, which makes it a custom list; when there are none, the
   * list stays as stored (the default one included); anything else stays as stored now.
   */
  const reapplied = (stored: Draft, offered: { fromRevision: number; mine: Draft }): Draft => {
    const was = historical(domain, offered.fromRevision)!;
    const { mine } = offered;
    const next: Draft = { ...stored, custom: [...stored.custom] };
    if (mine.enabled !== was.enabled) next.enabled = mine.enabled;
    if (mine.blockEncrypted !== was.blockEncrypted) next.blockEncrypted = mine.blockEncrypted;
    if (mine.useDefaults !== was.useDefaults) next.useDefaults = mine.useDefaults;
    if (!mine.useDefaults) {
      const before = was.useDefaults ? DEFAULTS : was.extensions;
      const inForce = stored.useDefaults ? DEFAULTS : stored.custom;
      const added = mine.custom.filter((extension) => !before.includes(extension) && !inForce.includes(extension));
      const removed = before.filter((extension) => !mine.custom.includes(extension) && inForce.includes(extension));
      if (added.length > 0 || removed.length > 0) {
        next.custom = sorted([...inForce.filter((extension) => !removed.includes(extension)), ...added]);
        next.useDefaults = false;
      }
    }
    return next;
  };
  /** What tells a draft from the policy stored: each setting that differs, and the types blocked or not. */
  const difference = (stored: AttachmentPolicy, result: Draft): Changes => {
    const changes: Changes = { added: [], removed: [] };
    if (result.enabled !== stored.enabled) changes.enabled = result.enabled;
    if (result.useDefaults !== stored.useDefaults) changes.useDefaults = result.useDefaults;
    if (result.blockEncrypted !== stored.blockEncrypted) changes.blockEncrypted = result.blockEncrypted;
    if (!result.useDefaults) {
      changes.added = result.custom.filter((extension) => !stored.extensions.includes(extension));
      changes.removed = stored.extensions.filter((extension) => !result.custom.includes(extension));
    }
    return changes;
  };
  /** Changes in one shape, to compare them. */
  const normalized = (changes: Changes) => ({
    enabled: changes.enabled ?? null,
    useDefaults: changes.useDefaults ?? null,
    blockEncrypted: changes.blockEncrypted ?? null,
    added: sorted(changes.added),
    removed: sorted(changes.removed),
  });
  /** The stored policy with exactly these changes on it, as the model reads a list of changes. */
  const withChanges = (stored: Draft, changes: Changes): Draft => {
    const next: Draft = { ...stored, custom: [...stored.custom] };
    if (changes.enabled !== undefined) next.enabled = changes.enabled;
    if (changes.blockEncrypted !== undefined) next.blockEncrypted = changes.blockEncrypted;
    if (changes.useDefaults !== undefined) next.useDefaults = changes.useDefaults;
    if (changes.added.length > 0 || changes.removed.length > 0) {
      const inForce = stored.useDefaults ? DEFAULTS : stored.custom;
      next.custom = sorted([...inForce.filter((extension) => !changes.removed.includes(extension)), ...changes.added]);
      next.useDefaults = false;
    }
    return next;
  };
  /** The domain is deleted and created again: its revision goes back to 0 (review D). */
  const recreate = (entry: string, step: number) => {
    const fresh = { enabled: true, useDefaults: true, extensions: [], blockEncrypted: false };
    const record = server.get(entry)!;
    record.revision = 0;
    record.stored = fresh;
    record.saveId = null;
    record.updatedAt = null;
    record.history.set(0, fresh);
    record.write = ++writes;
    recreated.add(entry);
    reached.add("domain created again");
    trace.push(`${step}: ${entry} is deleted and created again (r0)`);
  };
  /**
   * An adversarial scheduler: one of the moves the page is most fragile to now, if there is one. Each
   * is something that happens anyway, at the worst time: another admin saving while a save made from
   * revision 0 is in the network; the domain created again while that save is still there and a read
   * has shown another save past it; that save reaching the server once the revision it expects is
   * back; a save carried out with its answer lost; the read after it, or the read deciding a 409,
   * failing; the administrator pressing Check again after their save went through unseen, or after
   * editing what a failed read left unfrozen. Returns what it did, or null.
   */
  const adversary = (state: AttachmentsState, step: number): string | null => {
    if (stopped) return null;
    const latest = ledger.at(-1);
    const record = server.get(domain)!;
    const gets = flights.filter((flight) => flight.kind === "get" && live(flight));
    const puts = flights.filter((flight) => flight.kind === "put" && live(flight));
    const moves: [string, () => void][] = [];
    if (latest && !latest.flight.acted && latest.answer !== "ok" && record.write === latest.baseWrite && latest.flight.body!.expectedRevision === 0) {
      moves.push(["another admin saves under a save from revision 0", () => otherSaves(domain, step)]);
    }
    if (latest && passed(latest) && !latest.flight.acted && latest.flight.body!.expectedRevision === 0 && record.revision !== 0) {
      moves.push(["created again under a late save", () => recreate(domain, step)]);
    }
    if (latest && !latest.flight.acted && !live(latest.flight) && latest.flight.body!.expectedRevision === record.revision && record.write !== latest.baseWrite) {
      moves.push([
        "late save lands",
        () => {
          trace.push(`${step}: #${latest.flight.id} reaches the server after its abort`);
          act(latest.flight);
        },
      ]);
    }
    const carried = puts.find((flight) => !flight.acted && flight.body!.expectedRevision === record.revision);
    if (carried) {
      moves.push([
        "a save is carried out, its answer lost",
        () => {
          carried.fault = "none";
          trace.push(`${step}: #${carried.id} is lost after the server acted`);
          act(carried);
          carried.lost = true;
        },
      ]);
    }
    const readable = gets.find((flight) => !flight.acted && flight.fault === "none");
    if (readable && (isFrozen(state) || (latest && latest.answer === "unknown" && everStored(latest) && !storedSeen(latest)))) {
      moves.push([
        isFrozen(state) ? "the read deciding a 409 will fail" : "the read after an unseen save will fail",
        () => {
          readable.fault = "server";
          trace.push(`${step}: #${readable.id} will fail`);
        },
      ]);
    }
    const unseen = latest && everStored(latest) && !storedSeen(latest);
    const editedAfterFailedRead = latest && latest.answer === "conflict" && latest.readsAfter.length === 0 && state.draft && !sameDraft(state.draft, draftOf(latest.flight.body!));
    if ((unseen || editedAfterFailedRead) && gets.length === 0 && puts.length === 0) {
      moves.push([
        "check again",
        () => {
          trace.push(`${step}: refresh`);
          controller.refresh();
        },
      ]);
    }
    if (moves.length === 0) return null;
    const [name, run] = random.pick(moves);
    run();
    return name;
  };
  /** Another administrator saves the domain: now and then with the content of one of this admin's saves (ABA). */
  const otherSaves = (entry: string, step: number) => {
    const extensions = sorted(POOL.filter(() => random.chance(0.4)));
    // Only the save id tells them apart.
    const copied = [...flights].reverse().find((flight) => flight.kind === "put" && flight.domain === entry);
    const next =
      copied && random.chance(profile.copyChance)
        ? { enabled: copied.body!.enabled, useDefaults: copied.body!.useDefaults, extensions: copied.body!.extensions, blockEncrypted: copied.body!.blockEncrypted }
        : { enabled: random.chance(0.8), useDefaults: random.chance(0.4), extensions, blockEncrypted: random.chance(0.5) };
    store(entry, next);
    trace.push(`${step}: another admin saves ${entry} r${server.get(entry)!.revision} ${JSON.stringify(next)}`);
  };
  const ext = () => random.pick(POOL);
  const userActions: [string, () => void | Promise<unknown>][] = [
    ["setEnabled", () => controller.setEnabled(random.chance(0.5))],
    ["setUseDefaults", () => controller.setUseDefaults(random.chance(0.5))],
    ["setBlockEncrypted", () => controller.setBlockEncrypted(random.chance(0.5))],
    ["add", () => controller.add([ext()])],
    ["remove", () => controller.remove(ext())],
    ["addDefaults", () => controller.addDefaults()],
    // More than the 500 a list may hold (rule 8): refused here, never sent.
    ["addMany", () => controller.add(Array.from({ length: 501 }, (_, index) => `x${index}`))],
    [
      "reapply",
      () => {
        const offered = modelConflict;
        const stored = lastRead;
        // What the card lists for this conflict.
        const listed = conflictChanges(controller.getState());
        if (!stopped) modelConflict = null;
        controller.reapply();
        // Rule 4: what Reapply makes, from the model's own record of the conflict and the policy stored now.
        if (!stopped && offered && stored) {
          const due = reapplied(toDraft(stored), offered);
          const now = controller.getState().draft;
          if (!now || !sameDraft(now, due)) fail("rule 4", `reapply made ${JSON.stringify(now)}, the edits on the form call for ${JSON.stringify(due)}`);
          // And exactly the changes listed, on the policy stored now: nothing listed is left out, nothing else is done.
          if (!listed || !now || !sameDraft(now, withChanges(toDraft(stored), listed))) fail("rule 4", `reapply made ${JSON.stringify(now)}, not the changes listed ${JSON.stringify(listed)}`);
          // And every change it made, read off the result here (not from draft.ts): exactly the changes listed,
          // a custom list replacing the default one included (review 12).
          if (listed && now && JSON.stringify(normalized(difference(stored, now))) !== JSON.stringify(normalized(listed))) {
            fail("rule 4", `reapply changed ${JSON.stringify(difference(stored, now))}, the conflict listed ${JSON.stringify(listed)}`);
          }
          if (listed?.useDefaults === false && stored.useDefaults && (listed.added.length > 0 || listed.removed.length > 0)) reached.add("reapply lists the custom list it makes");
          reached.add("reapply checked");
          // Custom-list edits whose types the default list stored now already has: it stays the default list (review M1).
          if (!offered.mine.useDefaults && stored.useDefaults && now?.useDefaults) reached.add("reapply keeps the default list");
        }
      },
    ],
    [
      "discard",
      () => {
        if (!stopped) modelConflict = null;
        controller.discard();
      },
    ],
    ...Array.from({ length: profile.refreshes }, (): [string, () => void] => ["refresh", () => controller.refresh()]),
  ];

  controller.open(domain);
  trace.push(`open ${domain}`);
  await flush();
  always(controller.getState());

  for (let step = 0; step < steps && violations.length === 0; step += 1) {
    const before = controller.getState();
    getSentThisStep = false;
    oursDue = 0;
    decision = null;
    passedConflict = false;
    const latestAtStart = ledger.at(-1) ?? null;
    const latestOutcomeAtStart = latestAtStart?.outcome;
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
      if (random.chance(profile.stopChance)) {
        stopped = true;
        if (before.saving) reached.add("stopped while saving");
        trace.push(`${step}: stop${when}`);
        controller.stop();
      } else {
        const next = random.chance(profile.sameDomainChance) ? domain : random.pick(DOMAINS);
        sameDomain = sameDomain && next === domain;
        // Another domain starts a new ledger, and nothing read or offered yet (rule 10).
        if (next !== domain) {
          ledger = [];
          lastRead = null;
          modelConflict = null;
          tooManyDue = false;
        }
        if (next !== domain && before.saving) reached.add("domain changed while saving");
        domain = next;
        stopped = false;
        trace.push(`${step}: open ${next}${when}`);
        controller.open(next);
      }
    };
    const [openRoll, saveRoll, editRoll, otherRoll, recreateRoll, answerRoll] = profile.rolls;
    const move = profile.adversary > 0 && random.chance(profile.adversary) ? adversary(before, step) : null;
    if (move) {
      reached.add(`adversary: ${move}`);
      if (move === "check again") kind = "user";
    } else if (roll < openRoll) {
      openOrStop("");
    } else if (roll < saveRoll) {
      kind = "user";
      savingBefore = before.saving;
      trace.push(`${step}: save (dirty=${isDirty(before)}, saving=${before.saving})`);
      const sentBefore = flights.length;
      expectTooMany(before);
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
      // Rule 4: no save while a 409 waits for the read that decides it (checked here: the save clears loading first).
      if (isFrozen(before) && flights.length !== sentBefore) fail("rule 4", "a save while a 409 is checked");
      if (isFrozen(before)) reached.add("save while a 409 is checked");
    } else if (roll < editRoll) {
      kind = "user";
      const [name, action] = random.pick(userActions);
      trace.push(`${step}: ${name}`);
      const draft = before.draft;
      if (name === "reapply" && before.conflict && before.draft) reached.add("reapplied");
      void action();
      const acted = controller.getState();
      if (!exactDraft(acted.draft, draft)) tooManyDue = false;
      if (!stopped) {
        // Rule 4, for user steps too: only discard and reapply end a conflict; nothing the user does ends a 409 being checked.
        if (before.conflict && name !== "discard" && name !== "reapply" && !(acted.conflict && sameDraft(acted.conflict.mine, before.conflict.mine))) {
          fail("rule 4", `${name} dropped the edits of a conflict`);
        }
        if (isFrozen(before) && !exactDraft(acted.draft, before.draft)) fail("rule 4", `${name} changed a 409 being checked`);
        // Rule 4: while a conflict is open the form takes no edits; it shows what is stored.
        if (before.conflict && name !== "discard" && name !== "reapply" && !exactDraft(acted.draft, before.draft)) fail("rule 4", `${name} edited the form while a conflict is open`);
        if (before.conflict && name !== "discard" && name !== "reapply" && name !== "refresh") reached.add("edit while a conflict is open");
        if (isFrozen(before)) reached.add("edit while a 409 is checked");
      }
      if (before.saving && !exactDraft(controller.getState().draft, draft)) fail("rule 2", `${name} changed the draft while saving`);
    } else if (roll < recreateRoll && roll >= otherRoll) {
      // The domain is deleted and created again: its revision goes back to 0 (review D).
      const entry = random.chance(profile.openDomainChance) ? domain : DOMAINS.find((other) => other !== domain)!;
      if (step < quietUntil.get(entry)!) continue;
      quietUntil.set(entry, step + profile.quietSteps);
      recreate(entry, step);
    } else if (roll < otherRoll) {
      const entry = random.chance(profile.openDomainChance) ? domain : DOMAINS.find((other) => other !== domain)!;
      if (step < quietUntil.get(entry)!) continue;
      quietUntil.set(entry, step + profile.quietSteps);
      otherSaves(entry, step);
    } else if (roll < answerRoll && pending.length > 0) {
      // Aborted requests still in the network reach the server now, or stay there for later.
      const waiting = pending.filter((candidate) => !candidate.settled);
      const flight = profile.lateChance < 1 && waiting.length > 0 && !random.chance(profile.lateChance) ? random.pick(waiting) : random.pick(pending);
      const fate = random.int(10);
      if (flight.settled) {
        // An aborted request reaching the server anyway.
        trace.push(`${step}: #${flight.id} reaches the server after its abort`);
        act(flight);
      } else if (fate < profile.fates[0]) {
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
          expectTooMany(controller.getState());
          const frozen = isFrozen(controller.getState());
          const sentBefore = flights.length;
          controller.save().catch((error: unknown) => fail("rule 7", `save threw ${String(error)}`));
          if (frozen && flights.length !== sentBefore) fail("rule 4", "a save while a 409 is checked");
        } else if (sameTick < 5) {
          kind = "user";
          const [name, action] = random.pick(userActions);
          trace.push(`${step}: and ${name} in the same tick`);
          const draftBefore = controller.getState().draft;
          void action();
          if (!exactDraft(controller.getState().draft, draftBefore)) tooManyDue = false;
        }
        // A request the same-tick action cancelled (a stop, an open, a save cancelling a read): its answer is never seen.
        if (waited && !flight.signal.aborted) note(flight, flight.outcome!);
      } else if (fate < profile.fates[1]) {
        trace.push(`${step}: #${flight.id} is lost after the server acted`);
        act(flight);
        flight.lost = true;
      } else if (fate < profile.fates[2]) {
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
    // A save the page cancelled (a stop, or the same domain opened again) may still land: unknown (rule 10).
    for (const truth of ledger) {
      if (truth.outcome === "pending" && truth.flight.signal.aborted && !live(truth.flight)) {
        truth.outcome = "unknown";
        truth.answer = "unknown";
      }
    }
    await flush();
    const after = controller.getState();
    // Rule 11: "saved" once, when the latest attempt became stored while the form holds its edits; nothing else counts.
    if (!stopped && sameDomain && before.domain === after.domain) {
      const latest = ledger.at(-1) ?? null;
      // Never while a conflict is open: it offers those edits as not stored (rules 4 and 11).
      const open = modelConflict !== null;
      const due = !open && latest && latest === latestAtStart && latestOutcomeAtStart !== "stored" && latest.outcome === "stored" && after.draft && sameDraft(after.draft, draftOf(latest.flight.body!)) ? 1 : 0;
      const dueNew = !open && latest && latest !== latestAtStart && latest.outcome === "stored" && after.draft && sameDraft(after.draft, draftOf(latest.flight.body!)) ? 1 : 0;
      if (open && after.confirmed > before.confirmed) fail("rule 11", "says saved while a conflict offers the edits as not stored");
      if (open && latest && latest.outcome === "stored" && latestOutcomeAtStart !== "stored") reached.add("late save stored while a conflict is open");
      if (after.confirmed - before.confirmed !== due + dueNew) fail("rule 11", `confirmed went from ${before.confirmed} to ${after.confirmed}, expected +${due + dueNew}`);
      if (due + dueNew > 0) reached.add(latest!.flight.kind === "put" && delivered?.kind === "get" ? "lost save confirmed by a read" : "saved");
    }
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
  /** The campaigns, each run once: by its own test, or by the coverage test when run on its own. */
  const CAMPAIGNS: [string, number, Profile][] = [
    ["calm", 200, CALM],
    ["recreated", 400, RECREATED],
    ["flaky", 400, FLAKY],
  ];
  const ran = new Set<string>();
  const campaign = async (name: string) => {
    const [, steps, profile] = CAMPAIGNS.find(([candidate]) => candidate === name)!;
    const base = Number(process.env.MODEL_SEED ?? 1);
    const runs = Number(process.env.MODEL_RUNS ?? 300);
    for (let seed = base; seed < base + runs; seed += 1) await runModel(seed, steps, profile);
    ran.add(name);
  };

  it("keeps every rule under random interleavings", { timeout: 120_000 }, () => campaign("calm"));

  it("keeps every rule while domains are created again under late saves", { timeout: 120_000 }, () => campaign("recreated"));

  it("keeps every rule on a flaky network", { timeout: 120_000 }, () => campaign("flaky"));

  it("reaches conflicts, adoptions, failures and abandoned saves", { timeout: 360_000 }, async () => {
    // Run on its own, it runs the campaigns it is about (CodeRabbit 4990393253).
    for (const [name] of CAMPAIGNS) if (!ran.has(name)) await campaign(name);
    for (const event of [
      "read",
      "read failed",
      "saved",
      "save while a conflict is open",
      "409 whose edits another save holds",
      "another save with a lost save's content",
      "read after a 409 failed",
      "409 after this page's own lost save",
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
      "says checking",
      "too many extensions",
      "says tooMany",
      "lost save passed by another save: conflict",
      "save while a 409 is checked",
      "says unconfirmed",
      "says notStored:mine",
      "says notStored:other",
      "says notStoredUnchecked",
      "says refused",
      "says saving",
      "domain created again",
      "read shows a save of this page",
      "save from revision 0 lands after its domain was created again",
      "a read names a save a read had passed",
      "409 decided by a read naming an earlier save, after an edit",
      "inactive custom list kept by a read",
      "inactive custom list kept by a read naming a save of this page",
      "a lost save that was saved, then passed, opens a conflict",
      "reapply checked",
      "reapply keeps the default list",
      "reapply lists the custom list it makes",
      "passed, and never landed",
      "late save stored while a conflict is open",
      "passed, still in the network",
      "edit while a conflict is open",
      "adversary: created again under a late save",
      "adversary: the read deciding a 409 will fail",
      "adversary: a save is carried out, its answer lost",
    ]) {
      expect(reached, event).toContain(event);
    }
  });
});
