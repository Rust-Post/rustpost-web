import type { Id } from "@rustpost/jmap-client";
import type { DraftController } from "./draft.ts";

/** A composer on screen, folded or not. */
export interface Session {
  key: string;
  controller: DraftController;
  initialHtml: string;
  minimized: boolean;
  focus: "to" | "body";
  /** Marked `$answered` or `$forwarded` once sent. */
  original?: { id: Id; keyword: "$answered" | "$forwarded" };
  /** The original was encrypted: Encrypt starts on (crypto.md 7.2). */
  encryptedOriginal?: boolean;
}

/** How many composers are open at most, while the ones before them can be closed. */
export const MAX_OPEN = 3;

let counter = 0;

/**
 * The composers of the page, whichever module it shows.
 *
 * 1. A composer goes away when its message was sent, discarded, or closed, and
 *    closing is up to `DraftController.close`. Nothing else takes it away: not
 *    another module, not another composer.
 * 2. Opening one more than `MAX_OPEN` closes the oldest one that is folded. One
 *    that refuses to close, or is unfolded meanwhile, stays, and the next one is
 *    tried: the one the person is writing in never goes away by itself.
 * 3. A draft is open once at most, even when opening it takes a while. One that
 *    is being discarded is not opened again.
 * 4. After `dispose`, at the end of the mailbox, nothing is saved any more: the
 *    next one can be another account's.
 */
export class ComposeSessions {
  #list: Session[] = [];
  #listeners = new Set<() => void>();
  #opening = new Set<Id>();
  /** Off the screen, but their drafts are still being destroyed. */
  #leaving = new Set<DraftController>();

  getState = (): Session[] => this.#list;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(list: Session[]) {
    this.#list = list;
    for (const listener of this.#listeners) listener();
  }

  /** Opens a composer; the ones before fold away so that it has room. `onSaved` is called when that closed one, whose draft is saved. */
  async add(session: Omit<Session, "key" | "minimized">, onSaved: () => void = () => {}): Promise<void> {
    const added: Session = { ...session, key: `s${++counter}`, minimized: false };
    this.#set([...this.#list.map((other) => ({ ...other, minimized: true })), added]);
    for (const { key, controller } of this.#list.slice(0, -1)) {
      // Asked for again after each wait: composers come, go and unfold meanwhile.
      if (this.#list.length <= MAX_OPEN) return;
      if (!this.#find(key)?.minimized) continue;
      const outcome = await controller.closeWhile(() => Boolean(this.#find(key)?.minimized));
      if (!outcome.ok) continue;
      this.remove(key);
      if (!outcome.sent && controller.getState().draftId) onSaved();
    }
  }

  #find(key: string): Session | undefined {
    return this.#list.find((session) => session.key === key);
  }

  /** Takes a composer that is over off the screen. `settled`: when discarding it is done, or failed. */
  remove(key: string, settled?: Promise<unknown>): void {
    const session = this.#find(key);
    if (!session) return;
    if (settled) {
      const release = () => void this.#leaving.delete(session.controller);
      this.#leaving.add(session.controller);
      settled.then(release, release);
    }
    session.controller.releasePreviews();
    this.#set(this.#list.filter((other) => other !== session));
  }

  /** Folds or unfolds one; one is unfolded at a time. */
  toggle(key: string): void {
    const opening = this.#find(key)?.minimized ?? false;
    this.#set(this.#list.map((session) => (session.key === key ? { ...session, minimized: !session.minimized } : opening ? { ...session, minimized: true } : session)));
  }

  /** Runs `open` for a stored draft, unless it is open already (then it unfolds) or on its way. */
  async openDraft(id: Id, open: () => Promise<void>): Promise<void> {
    const existing = this.#list.find((session) => session.controller.holds(id));
    if (existing) {
      if (existing.minimized) this.toggle(existing.key);
      return;
    }
    if (this.#opening.has(id) || [...this.#leaving].some((controller) => controller.holds(id))) return;
    this.#opening.add(id);
    try {
      await open();
    } finally {
      this.#opening.delete(id);
    }
  }

  /** Whether leaving the page now would lose something. */
  unsaved(): boolean {
    return this.#list.some((session) => session.controller.unsaved);
  }

  dispose(): void {
    for (const session of this.#list) session.controller.dispose();
  }
}
