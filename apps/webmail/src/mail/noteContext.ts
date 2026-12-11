import type { Id } from "@rustpost/jmap-client";
import { useEffect, useSyncExternalStore } from "react";
import type { NoteContext } from "./notes.ts";

/**
 * What the reading pane shows around the message it shows: the note banner
 * and sources when the message is a note, the card of the newest note about
 * it otherwise (docs/virtual-folders.md 7). It is extra: the message renders
 * without it, and a failure shows nothing.
 *
 * Rules, checked by noteContext.model.test.ts after every step:
 *
 * 1. The state names the message `open` named last (`null`: none). A context
 *    in it is the answer to the request made for that message after that
 *    `open`: never an answer for another message, nor for an earlier opening
 *    of this one.
 * 2. Opening the message already open asks nothing; opening another one, or
 *    the same one after it was closed, asks once. So one request per opening.
 * 3. At most one request is in flight: naming another message, or none,
 *    aborts the one before.
 * 4. Every request ends within `timeoutMs`. After that the request is aborted
 *    and the state says "failed"; an answer that still comes is ignored.
 * 5. An error, a time-out or an abort shows nothing of its own: "failed"
 *    carries no context. The pane may still show what it knows otherwise (the
 *    banner of a note the list already knows).
 */
export type NoteContextState =
  | { emailId: null; status: "idle" }
  | { emailId: Id; status: "loading" }
  | { emailId: Id; status: "ready"; context: NoteContext }
  | { emailId: Id; status: "failed" };

/** The request for one message; it must stop when `signal` aborts. */
export type FetchNoteContext = (emailId: Id, signal: AbortSignal) => Promise<NoteContext>;

/**
 * Starts the time limit of a request. Timers are not cleared: one that fires
 * after its request ended finds another flow, or none, and does nothing.
 */
export type StartTimer = (run: () => void, ms: number) => void;

const browserTimer: StartTimer = (run, ms) => void setTimeout(run, ms);

export const NOTE_CONTEXT_TIMEOUT_MS = 15_000;

interface Flow {
  controller: AbortController;
}

export class NoteContextController {
  readonly #fetch: FetchNoteContext;
  readonly #startTimer: StartTimer;
  readonly #timeoutMs: number;
  #state: NoteContextState = { emailId: null, status: "idle" };
  /** The request in flight, if any; an answer counts only while its flow is this one (rules 1 and 4). */
  #flow: Flow | null = null;
  #listeners = new Set<() => void>();

  constructor(fetch: FetchNoteContext, options: { startTimer?: StartTimer; timeoutMs?: number } = {}) {
    this.#fetch = fetch;
    this.#startTimer = options.startTimer ?? browserTimer;
    this.#timeoutMs = options.timeoutMs ?? NOTE_CONTEXT_TIMEOUT_MS;
  }

  getState = (): NoteContextState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(state: NoteContextState) {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }

  /** Ends the request in flight, if any (rule 3). */
  #stop() {
    const flow = this.#flow;
    if (!flow) return;
    this.#flow = null;
    flow.controller.abort();
  }

  /** Shows the context of `emailId`, or nothing for null. */
  open(emailId: Id | null): void {
    if (emailId === this.#state.emailId) return;
    this.#stop();
    if (emailId === null) {
      this.#set({ emailId: null, status: "idle" });
      return;
    }
    const flow: Flow = { controller: new AbortController() };
    this.#flow = flow;
    this.#startTimer(() => this.#finish(flow, { emailId, status: "failed" }), this.#timeoutMs);
    let answer: Promise<NoteContext>;
    try {
      answer = this.#fetch(emailId, flow.controller.signal);
    } catch (error) {
      answer = Promise.reject(error);
    }
    this.#set({ emailId, status: "loading" });
    answer.then(
      (context) => this.#finish(flow, { emailId, status: "ready", context }),
      () => this.#finish(flow, { emailId, status: "failed" }),
    );
  }

  /** Ends `flow` with `state`: its answer, its error or its time limit, whichever comes first (rules 1 and 4). */
  #finish(flow: Flow, state: NoteContextState) {
    if (this.#flow !== flow) return;
    this.#stop();
    this.#set(state);
  }

  /** What the server records changed: the open message is opened anew. */
  reload(): void {
    const { emailId } = this.#state;
    if (emailId === null) return;
    this.open(null);
    this.open(emailId);
  }

  /** The pane that showed `emailId` went away: nothing is open, unless another message was opened since. */
  close(emailId: Id): void {
    if (this.#state.emailId === emailId) this.open(null);
  }
}

/**
 * The context of message `id` for a component that shows it: opened when the
 * component shows it, closed when it goes, and null until the answer for `id` is in. The
 * controller may still hold the message shown before, on the render before
 * the effect opens this one: that is not shown either (rule 1).
 */
export function useNoteContext(controller: NoteContextController, id: Id): NoteContext | null {
  useEffect(() => {
    controller.open(id);
    return () => controller.close(id);
  }, [controller, id]);
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  return state.emailId === id && state.status === "ready" ? state.context : null;
}
