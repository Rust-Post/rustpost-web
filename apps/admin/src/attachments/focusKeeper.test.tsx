import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSyncExternalStore } from "react";
import { describe, expect, it } from "vitest";
import { gate, useFocusKeeper } from "./focusKeeper.ts";

/** The rules of the focus keeper (focusKeeper.ts), on a card made of what it needs and nothing else. */

interface State {
  items: string[];
  outside: boolean;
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
  const { cardRef, statusRef, saveRef, act: run } = useFocusKeeper(data.get);
  return (
    <>
      {state.outside && <button type="button">Outside</button>}
      <div ref={cardRef}>
        <div role="status" tabIndex={-1} ref={statusRef} />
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
  return { data, user: userEvent.setup(), status: screen.getByRole("status"), button: (name: string) => screen.getByRole("button", { name }) };
}

describe("focus keeper", () => {
  it("moves focus to the status region when a change removes the focused control (rules 1 and 2)", () => {
    const { data, status, button } = setup();
    button("b").focus();
    act(() => data.set({ items: ["a", "c"] }));
    expect(status).toHaveFocus();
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
    const { data, user, status, button } = setup();
    await user.click(button("Nothing"));
    button("b").focus();
    act(() => data.set({ items: ["a", "c"] }));
    expect(status).toHaveFocus();
  });

  it("forgets the target of an action once the change it made is rendered (rule 3)", async () => {
    const { data, user, status, button } = setup();
    // Changes the state but keeps its own focus: its target counts for nothing later.
    await user.click(button("Drop the last"));
    expect(button("Drop the last")).toHaveFocus();
    button("b").focus();
    act(() => data.set({ items: ["a"] }));
    expect(status).toHaveFocus();
  });

  it("leaves alone focus that left the card, even when its control goes away (rule 4)", () => {
    const { data, button } = setup();
    button("b").focus();
    button("Outside").focus();
    act(() => data.set({ items: ["a", "c"], outside: false }));
    expect(document.activeElement).toBe(document.body);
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
