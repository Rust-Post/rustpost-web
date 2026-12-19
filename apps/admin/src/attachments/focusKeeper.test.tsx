import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vitest";
import { focusLoss, gate, useFocusKeeper } from "./focusKeeper.ts";

/** The rules of the focus keeper (focusKeeper.ts), on a card made of what it needs and nothing else. */

interface State {
  items: string[];
  outside: boolean;
  /** Something outside the card that takes focus when it appears (a dialog of the page). */
  grabber?: boolean;
  /** Something in the card that asks for focus when it appears (a conflict). */
  claimer?: boolean;
}

/** Takes focus as it mounts. */
function Grabber() {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <button type="button" ref={ref}>
      Grabber
    </button>
  );
}

/** Asks the keeper for focus as it mounts. */
function Claimer({ claim }: { claim: (element: HTMLElement | null) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    claim(ref.current);
  }, [claim]);
  return (
    <div ref={ref} tabIndex={-1} role="region" aria-label="Claimer">
      Claimer
    </div>
  );
}

function store(initial: State) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: (next: Partial<State>) => {
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function Card({ data }: { data: ReturnType<typeof store> }) {
  const state = useSyncExternalStore(data.subscribe, data.get);
  const { cardRef, saveRef, act: run, claim } = useFocusKeeper(data.get);
  return (
    <>
      {state.outside && <button type="button">Outside</button>}
      {state.grabber && <Grabber />}
      <div ref={cardRef}>
        {state.claimer && <Claimer claim={claim} />}
        <button type="button" data-focus-fallback="">
          First
        </button>
        {state.items.map((item, index) => (
          <button key={item} type="button" data-remove="" onClick={() => run({ kind: "remove", index }, () => data.set({ items: state.items.filter((other) => other !== item) }))}>
            {item}
          </button>
        ))}
        <input aria-label="Add types" data-add-types="" />
        {state.items.length > 0 && (
          // Goes away with what it clears, like Reapply with its conflict.
          <button type="button" onClick={() => run({ kind: "save" }, () => data.set({ items: [] }))}>
            Clear
          </button>
        )}
        <button type="button" onClick={() => run({ kind: "save" }, () => {})}>
          Nothing
        </button>
        <button type="button" onClick={() => run({ kind: "save" }, () => data.set({ items: state.items.slice(0, -1) }))}>
          Drop the last
        </button>
        <button type="button" ref={saveRef}>
          Save
        </button>
      </div>
    </>
  );
}

function setup(items = ["a", "b", "c"]) {
  const data = store({ items, outside: true });
  const view = render(<Card data={data} />);
  return { data, view, user: userEvent.setup(), first: screen.getByRole("button", { name: "First" }), button: (name: string) => screen.getByRole("button", { name }) };
}

/** Lets queued microtasks run (the keeper decides a loss of focus once it has settled). */
async function settled() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe("focus keeper", () => {
  it("moves focus to the first fallback when a change removes the focused control (rules 1 and 2)", () => {
    const { data, first, button } = setup();
    button("b").focus();
    act(() => data.set({ items: ["a", "c"] }));
    expect(first).toHaveFocus();
  });

  it("moves focus to the remove button that takes the removed one's place, then to the field (rule 2)", async () => {
    const { user, button } = setup();
    await user.click(button("b"));
    expect(button("c")).toHaveFocus();
    await user.click(button("c"));
    expect(button("a")).toHaveFocus();
    await user.click(button("a"));
    expect(screen.getByLabelText("Add types")).toHaveFocus();
  });

  it("moves focus to the target the action asked for (rule 2)", async () => {
    const { user, button } = setup();
    await user.click(button("Clear"));
    expect(button("Save")).toHaveFocus();
  });

  it("moves nothing while the focused control stays (rule 1)", async () => {
    const { data, button } = setup();
    button("a").focus();
    act(() => data.set({ items: ["a", "c"] }));
    expect(button("a")).toHaveFocus();
  });

  it("never lets an action that changed nothing move focus later (rule 3, review F2)", async () => {
    const { data, user, first, button } = setup();
    await user.click(button("Nothing"));
    button("b").focus();
    act(() => data.set({ items: ["a", "c"] }));
    expect(first).toHaveFocus();
  });

  it("forgets the target of an action once the change it made is rendered (rule 3)", async () => {
    const { data, user, first, button } = setup();
    // Changes the state but keeps its own focus: its target counts for nothing later.
    await user.click(button("Drop the last"));
    expect(button("Drop the last")).toHaveFocus();
    button("b").focus();
    act(() => data.set({ items: ["a"] }));
    expect(first).toHaveFocus();
  });

  it("leaves focus on the page after a press outside the card, even when the control it left goes away (rule 4, CodeRabbit 4985911401)", async () => {
    const { data, user, button } = setup();
    button("b").focus();
    // A press on page space that takes no focus: focus goes to <body>.
    await user.click(document.body);
    expect(document.activeElement).toBe(document.body);
    act(() => data.set({ items: ["a", "c"] }));
    expect(document.activeElement).toBe(document.body);
  });

  it("still keeps focus after a press outside that moved none, when Enter removes the focused button (rule 1, review 13)", async () => {
    const { user, button } = setup();
    button("b").focus();
    // A swipe outside the card to scroll: no focus moves.
    fireEvent.pointerDown(document.body);
    fireEvent.pointerCancel(document.body);
    expect(button("b")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(button("c")).toHaveFocus();
  });

  it("still keeps focus after a press outside that moved none, when a change removes the focused control (rule 1, review 13)", () => {
    const { data, first, button } = setup();
    button("b").focus();
    fireEvent.pointerDown(document.body);
    fireEvent.pointerCancel(document.body);
    // Some browsers say focus left a control as it is removed: focus on the page, no related target.
    act(() => {
      button("b").blur();
      data.set({ items: ["a", "c"] });
    });
    expect(first).toHaveFocus();
  });

  it("leaves alone focus that left the card, even when its control goes away (rule 4)", () => {
    const { data, button } = setup();
    button("b").focus();
    button("Outside").focus();
    act(() => data.set({ items: ["a", "c"], outside: false }));
    expect(document.activeElement).toBe(document.body);
  });
});

describe("focus keeper: what others do with focus", () => {
  it("leaves alone focus that something else took while the focused control went away (rule 4)", () => {
    const { data, button } = setup();
    button("b").focus();
    act(() => data.set({ items: ["a", "c"], grabber: true }));
    expect(button("Grabber")).toHaveFocus();
  });

  it("gives focus to what asks for it when focus is in the card or fell to the page (rule 5)", () => {
    const { data, button } = setup();
    button("b").focus();
    act(() => data.set({ claimer: true }));
    expect(screen.getByRole("region", { name: "Claimer" })).toHaveFocus();
    act(() => data.set({ claimer: false }));
    // Focus fell to the page with the claimer: the fallback takes it, and a new claimer takes it from there.
    act(() => data.set({ claimer: true }));
    expect(screen.getByRole("region", { name: "Claimer" })).toHaveFocus();
  });

  it("gives no focus to what asks for it after a click on page space took focus out of the card (rule 5, review 15)", async () => {
    const { data, user, button } = setup();
    button("b").focus();
    await user.click(document.body);
    expect(document.activeElement).toBe(document.body);
    act(() => data.set({ claimer: true }));
    expect(document.activeElement).toBe(document.body);
  });

  it("gives focus again to what asks for it once the administrator came back into the card (rule 5, review 15)", async () => {
    const { data, user, button } = setup();
    button("b").focus();
    await user.click(document.body);
    // Back in the card; then a change removes b and opens a conflict at once.
    button("c").focus();
    act(() => data.set({ items: ["a", "b"], claimer: true }));
    expect(screen.getByRole("region", { name: "Claimer" })).toHaveFocus();
  });

  it("gives no focus to what asks for it while focus is on a control outside the card (rule 5)", () => {
    const { data, button } = setup();
    button("Outside").focus();
    act(() => data.set({ claimer: true }));
    expect(button("Outside")).toHaveFocus();
  });

  it("gives focus to what asks for it when focus is on the page (rule 5)", () => {
    const { data } = setup();
    expect(document.activeElement).toBe(document.body);
    act(() => data.set({ claimer: true }));
    expect(screen.getByRole("region", { name: "Claimer" })).toHaveFocus();
  });
});

describe("focus keeper: did focus leave the card? (rule 4, review 14)", () => {
  it("forgets after a touch tap outside, whose compatibility mousedown moves focus after the pointer is up", async () => {
    const { data, button } = setup();
    button("b").focus();
    fireEvent.pointerDown(document.body, { pointerType: "touch" });
    fireEvent.pointerUp(document.body, { pointerType: "touch" });
    fireEvent.mouseDown(document.body);
    button("b").blur();
    await act(settled);
    act(() => data.set({ items: ["a", "c"] }));
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps the card's control after a press outside whose end never came, then Tab and a removal that says focus left", async () => {
    const { data, user, first, button } = setup();
    button("b").focus();
    fireEvent.pointerDown(document.body);
    await user.tab();
    expect(button("c")).toHaveFocus();
    act(() => {
      // As a browser that reports focus leaving a control as it is removed: focus on the page, no related
      // target, the control still there for the moment.
      button("c").blur();
      data.set({ items: ["a", "b"] });
    });
    await act(settled);
    expect(first).toHaveFocus();
  });

  it("keeps the card's control when it is removed during a press held outside", async () => {
    const { data, first, button } = setup();
    button("b").focus();
    fireEvent.pointerDown(document.body);
    act(() => {
      button("b").blur();
      data.set({ items: ["a", "c"] });
    });
    await act(settled);
    expect(first).toHaveFocus();
  });

  it("counts focus back in the card by the time a loss settles as not having left", async () => {
    const { data, first, button } = setup();
    button("b").focus();
    button("b").blur();
    // Focus is back in the card, on c, before the loss of b is decided.
    button("c").focus();
    await act(settled);
    act(() => data.set({ items: ["a", "b"] }));
    expect(first).toHaveFocus();
  });

  it("leaves nothing listening on the page once unmounted", () => {
    const added: [string, unknown][] = [];
    const removed: [string, unknown][] = [];
    const add = vi.spyOn(document, "addEventListener").mockImplementation(function (this: Document, type: string, listener: unknown) {
      added.push([type, listener]);
    } as never);
    const remove = vi.spyOn(document, "removeEventListener").mockImplementation(function (this: Document, type: string, listener: unknown) {
      removed.push([type, listener]);
    } as never);
    try {
      const { view } = setup();
      view.unmount();
      for (const [type, listener] of added) expect(removed).toContainEqual([type, listener]);
    } finally {
      add.mockRestore();
      remove.mockRestore();
    }
  });

  it("reads a loss of focus from the change itself", () => {
    const card = document.createElement("div");
    const inside = document.createElement("button");
    const other = document.createElement("button");
    const outside = document.createElement("button");
    card.append(inside, other);
    document.body.append(card, outside);
    try {
      expect(focusLoss(inside, card, outside, outside, document.body)).toBe("left");
      expect(focusLoss(inside, card, other, other, document.body)).toBe("within");
      // To nothing, the control still there: a click or tap on page space.
      expect(focusLoss(inside, card, null, document.body, document.body)).toBe("left");
      // To nothing, the control gone: a removal.
      const gone = document.createElement("button");
      expect(focusLoss(gone, card, null, document.body, document.body)).toBe("removed");
      // To nothing, but focus is in the card again by now.
      expect(focusLoss(inside, card, null, other, document.body)).toBe("within");
    } finally {
      card.remove();
      outside.remove();
    }
  });
});

describe("gate", () => {
  it("marks an unusable control and runs none of its handlers", () => {
    let runs = 0;
    const off = gate(true);
    off.run(() => (runs += 1))();
    expect(off.aria).toEqual({ "aria-disabled": true });
    const on = gate(false);
    on.run(() => (runs += 1))();
    expect(on.aria).toEqual({ "aria-disabled": false });
    expect(runs).toBe(1);
  });
});

/**
 * Model test of the keeper's rules 1 and 4: random interleavings of presses and clicks inside and outside
 * the card (with their ends lost or reordered, touch taps whose focus moves after the pointer is up),
 * Tab, script focus and blur, and changes that remove the focused control, with or without the browser
 * saying focus left as it goes. The model records where the administrator put focus; the keeper must
 * bring focus back into the card only when it was there and its control went away.
 */
describe("focus keeper: model", () => {
  function rng(seed: number) {
    let state = Math.imul(seed ^ (seed >>> 16), 0x85eb_ca6b) >>> 0 || 1;
    const next = () => {
      state ^= state << 13;
      state >>>= 0;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      return state / 0x1_0000_0000;
    };
    return { chance: (p: number) => next() < p, pick: <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]! };
  }

  async function run(seed: number, steps: number) {
    const random = rng(seed);
    const trace: string[] = [];
    const { data, view, button } = setup(["a", "b", "c", "d"]);
    const card = view.container.querySelector("[data-focus-fallback]")!.parentElement!;
    /** The administrator's focus is in the card (ground truth: what they last did with it). */
    let inside = false;
    /** The administrator moved focus out of the card, and has not brought it back (rules 4 and 5). */
    let left = false;
    /** A conflict appeared in this step, and whether it must take focus (rule 5). */
    let appeared = false;
    let claims = false;
    const enter = () => {
      inside = true;
      left = false;
    };
    const leave = () => {
      if (inside) left = true;
      inside = false;
    };
    let fresh = 0;
    const active = () => document.activeElement as HTMLElement | null;
    const label = (element: Element | null) => (!element || element === document.body ? "the page" : element.textContent);
    const inCard = (element: Element | null) => Boolean(element && element !== document.body && card.contains(element));
    const press = (target: Element, pointerType: string, end: "up" | "cancel" | "lost") => {
      fireEvent.pointerDown(target, { pointerType });
      if (end === "up") fireEvent.pointerUp(target, { pointerType });
      if (end === "cancel") fireEvent.pointerCancel(target, { pointerType });
    };
    const actions: [string, () => void][] = [
      ["focus an item", () => {
        const items = [...card.querySelectorAll<HTMLElement>("[data-remove]")];
        if (items.length === 0) return;
        random.pick(items).focus();
        enter();
      }],
      ["focus First", () => {
        button("First").focus();
        enter();
      }],
      ["Tab out", () => {
        const outside = view.container.ownerDocument.querySelector<HTMLElement>("body > div > button");
        if (!outside || card.contains(outside)) return;
        outside.focus();
        leave();
      }],
      ["click on the page", () => {
        press(document.body, "mouse", random.pick(["up", "lost"] as const));
        fireEvent.mouseDown(document.body);
        active()?.blur();
        leave();
      }],
      ["tap on the page", () => {
        press(document.body, "touch", "up");
        fireEvent.mouseDown(document.body);
        active()?.blur();
        leave();
      }],
      ["swipe on the page", () => press(document.body, "touch", random.pick(["cancel", "lost"] as const))],
      ["press held on the page", () => press(document.body, "mouse", "lost")],
      ["press inside, end lost", () => {
        const items = [...card.querySelectorAll<HTMLElement>("[data-remove]")];
        if (items.length === 0) return;
        const target = random.pick(items);
        press(target, "mouse", "lost");
        target.focus();
        enter();
      }],
      ["script blur", () => {
        if (!active() || active() === document.body) return;
        active()!.blur();
        leave();
      }],
      ["remove the focused item", () => {
        const focused = active();
        if (!focused?.hasAttribute("data-remove")) return;
        const says = random.chance(0.5);
        trace.push(`  (focusout as it goes: ${says})`);
        act(() => {
          // Focus on the page and no related target, the control still there for the moment.
          if (says) focused.blur();
          data.set({ items: data.get().items.filter((item) => item !== focused.textContent) });
        });
      }],
      ["remove another item", () => {
        const others = data.get().items.filter((item) => item !== active()?.textContent);
        if (others.length === 0) return;
        const gone = random.pick(others);
        act(() => data.set({ items: data.get().items.filter((item) => item !== gone) }));
      }],
      ["add an item", () => act(() => data.set({ items: [...data.get().items, `n${++fresh}`] }))],
      ["a conflict appears", () => {
        if (data.get().claimer) return;
        appeared = true;
        const now = active();
        // Rule 5: it takes focus from the card, or from a page the administrator never left; never from a
        // control outside, nor from a page they moved focus to.
        claims = inside || (!left && (now === null || now === document.body));
        act(() => data.set({ claimer: true }));
        if (claims) enter();
      }],
      ["the conflict goes", () => {
        if (!data.get().claimer) return;
        act(() => data.set({ claimer: false }));
      }],
    ];
    for (let step = 0; step < steps; step += 1) {
      const [name, action] = random.pick(actions);
      appeared = false;
      const before = active();
      const insideBefore = inside;
      trace.push(`${step}: ${name} (focus on ${label(before)}, inside ${inside})`);
      action();
      await act(settled);
      const after = active();
      const fail = (rule: string) => {
        throw new Error(`seed ${seed}: ${rule} (focus on ${label(after)})\n${trace.join("\n")}`);
      };
      if (name === "remove the focused item" && before?.hasAttribute("data-remove")) {
        // Rule 1: focus that was in the card stays in it; rule 4: focus the administrator took out stays out.
        if (insideBefore && !inCard(after)) fail("rule 1: focus fell out of the card");
        if (!insideBefore && inCard(after)) fail("rule 4: focus pulled back into the card");
      } else if (appeared && before !== after && !claims) {
        fail("rule 5: the conflict took focus the administrator had moved out of the card");
      } else if (appeared && claims && after?.getAttribute("aria-label") !== "Claimer") {
        fail("rule 5: the conflict did not take focus");
      } else if (name === "the conflict goes" && before?.getAttribute("aria-label") === "Claimer" && insideBefore && !inCard(after)) {
        fail("rule 1: focus fell out of the card with the conflict");
      } else if (name === "remove another item" || name === "add an item" || name.startsWith("swipe") || name.startsWith("press held")) {
        // Nothing the administrator did moved focus, and no control of theirs went away: focus stays put.
        if (after !== before) fail("focus moved though nothing took it");
      }
      if (!inside && inCard(after)) fail("rule 4: focus is in the card though the administrator left it");
    }
    view.unmount();
  }

  it("keeps rules 1, 4 and 5 under random interleavings", { timeout: 120_000 }, async () => {
    const base = Number(process.env.MODEL_SEED ?? 1);
    const runs = Number(process.env.KEEPER_RUNS ?? 50);
    for (let seed = base; seed < base + runs; seed += 1) await run(seed, 30);
  });
});
