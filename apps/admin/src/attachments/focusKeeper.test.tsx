import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { describe, expect, it } from "vitest";
import { gate, useFocusKeeper } from "./focusKeeper.ts";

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
  render(<Card data={data} />);
  return { data, user: userEvent.setup(), first: screen.getByRole("button", { name: "First" }), button: (name: string) => screen.getByRole("button", { name }) };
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
    // Some browsers say focus left a control as it is removed, with no related target: no press is going on then.
    fireEvent.focusOut(button("b"), { relatedTarget: null });
    act(() => data.set({ items: ["a", "c"] }));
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
