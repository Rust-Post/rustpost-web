import { useEffect, useRef } from "react";

/**
 * One guard for every control of the card: a control that can't be used now is aria-disabled (never
 * `disabled`, which would drop the focus it holds to the page), and its handlers do nothing at all.
 */
export function gate(unusable: boolean) {
  return {
    aria: { "aria-disabled": unusable },
    run:
      <A extends unknown[]>(handler: (...args: A) => void) =>
      (...args: A) => {
        if (!unusable) handler(...args);
      },
  };
}

/** Where focus goes when an action removes the control that had it. */
export type FocusTarget = { kind: "save" } | { kind: "remove"; index: number };

/**
 * The card's focus keeper. Rules:
 *
 * 1. Focus inside the card never falls to the page: after every render, if the control last focused
 *    in the card is gone and focus is on <body>, focus moves into the card.
 * 2. It moves to the target the action that removed the control asked for (Save; the remove button
 *    that took the removed one's place, else the field to add types), else to the status region,
 *    which is always there.
 * 3. An action asks for a target only when it changed the state, and the target counts for the render
 *    of that change only (every render forgets it): an action refused, or long past, never moves focus.
 * 4. Focus that left the card for a control outside it is left alone, even when that control goes away.
 *
 * It runs after every render of the component that uses it, which renders on every change of the
 * state `current` reads. `cardRef` is the box the keeper watches, `statusRef` the status region, `saveRef` the Save button;
 * remove buttons carry `data-remove`, the field to add types `data-add-types`.
 */
export function useFocusKeeper<S>(current: () => S) {
  const cardRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  /** The control last focused inside the card; forgotten when focus goes to a control outside (rule 4). */
  const last = useRef<Element | null>(null);
  /** The target the action of the render to come asked for (rule 3). */
  const intent = useRef<FocusTarget | null>(null);
  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const onIn = (event: FocusEvent) => {
      last.current = event.target as Element;
    };
    const onOut = (event: FocusEvent) => {
      const next = event.relatedTarget as Node | null;
      if (next && !card.contains(next)) last.current = null;
    };
    card.addEventListener("focusin", onIn);
    card.addEventListener("focusout", onOut);
    return () => {
      card.removeEventListener("focusin", onIn);
      card.removeEventListener("focusout", onOut);
    };
  }, []);
  useEffect(() => {
    const asked = intent.current;
    intent.current = null;
    const was = last.current;
    const active = document.activeElement;
    const fell = active === null || active === document.body || !active.isConnected;
    if (!was || was.isConnected || !fell) return;
    const card = cardRef.current;
    let target: HTMLElement | null = null;
    if (asked?.kind === "save") target = saveRef.current;
    else if (asked?.kind === "remove") {
      const buttons = card?.querySelectorAll<HTMLElement>("[data-remove]") ?? [];
      target = buttons[Math.min(asked.index, buttons.length - 1)] ?? card?.querySelector<HTMLElement>("[data-add-types]") ?? null;
    }
    (target ?? statusRef.current)?.focus();
  });
  /** Runs an action; if it changed the state and removes the focused control, focus goes to `target` (rules 2 and 3). */
  const act = (target: FocusTarget, action: () => void) => {
    const before = current();
    action();
    const after = current();
    intent.current = after === before ? null : target;
  };
  return { cardRef, statusRef, saveRef, act };
}
