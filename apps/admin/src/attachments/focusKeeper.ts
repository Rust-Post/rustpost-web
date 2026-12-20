import { useCallback, useEffect, useRef } from "react";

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

/**
 * What a control of the card losing focus means, once the change has settled (rule 4 of the keeper):
 * "left" when the administrator moved focus out of the card (to a control outside it, or to the page with
 * the control still there); "removed" when the control is gone; "within" when focus is still in the card.
 */
export function focusLoss(left: Node, card: Node, related: Node | null, active: Element | null, body: Element): "left" | "removed" | "within" {
  if (related) return card.contains(related) ? "within" : "left";
  if (!left.isConnected) return "removed";
  if (active && active !== body && card.contains(active)) return "within";
  return "left";
}

/** Where focus goes when an action removes the control that had it. */
export type FocusTarget = { kind: "save" } | { kind: "remove"; index: number };

/**
 * The card's focus keeper. Rules:
 *
 * 1. Focus inside the card never falls to the page: after every render, if the control last focused
 *    in the card is gone and focus is on <body>, focus moves into the card.
 * 2. It moves to the target the action that removed the control asked for (Save; the remove button
 *    that took the removed one's place, else the field to add types), else to the first fallback of
 *    the card (`data-focus-fallback`): a control with a name a screen reader reads and a focus ring.
 * 3. An action asks for a target only when it changed the state, and the target counts for the render
 *    of that change only (every render forgets it): an action refused, or long past, never moves focus.
 * 4. Focus the administrator moved out of the card is left alone, even when the control it left goes
 *    away: to a control outside the card, or to the page (a click or tap on page space). Whether focus
 *    left or its control was removed is read from the focus change itself, once it has settled
 *    (`focusLoss`): a control still on the page that lost focus to nothing in the card was left; one no
 *    longer on the page was removed. Pointer events tell nothing (a press may move no focus, and its
 *    end may never come). Focus that something else took meanwhile is left alone too.
 * 5. An element that appears and asks for focus (`claim`, a conflict) gets it when focus is in the card,
 *    when it fell to the page with a control of the card that went away, or when it was never in the card
 *    (the page just loaded: the administrator chose nothing else). It never takes focus the administrator
 *    moved out of the card (rule 4): from a control outside, or from the page after a click or tap on page
 *    space. `claim` says whether it took focus, so that what appeared can be announced another way.
 *
 * It runs after every render of the component that uses it, which renders on every change of the
 * state `current` reads. `cardRef` is the box the keeper watches, `saveRef` the Save button; remove
 * buttons carry `data-remove`, the field to add types `data-add-types`, the fallbacks `data-focus-fallback`.
 */
export function useFocusKeeper<S>(current: () => S) {
  const cardRef = useRef<HTMLDivElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  /** The control last focused inside the card; forgotten when focus goes to a control outside (rule 4). */
  const last = useRef<Element | null>(null);
  /** The target the action of the render to come asked for (rule 3). */
  const intent = useRef<FocusTarget | null>(null);
  /** The administrator moved focus out of the card, and it has not come back (rules 4 and 5). */
  const left = useRef(false);
  /**
   * Decides a loss of focus (rule 4): forgets the card's control when the administrator left. Run once the
   * change has settled; a restore before then finds the control still there, or gone, which is a removal.
   */
  const settle = useCallback((control: Element, related: Node | null) => {
    const card = cardRef.current;
    if (card && focusLoss(control, card, related, document.activeElement, document.body) === "left") {
      last.current = null;
      left.current = true;
    }
  }, []);
  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const onIn = (event: FocusEvent) => {
      last.current = event.target as Element;
      left.current = false;
    };
    const onOut = (event: FocusEvent) => {
      const control = event.target as Element;
      const related = event.relatedTarget as Node | null;
      // A control outside the card is known at once; to nothing, only once the change has settled (a removal
      // may say focus left before its control is gone). Once unmounted, the card is gone: nothing is decided.
      if (related) settle(control, related);
      else queueMicrotask(() => settle(control, related));
    };
    card.addEventListener("focusin", onIn);
    card.addEventListener("focusout", onOut);
    return () => {
      card.removeEventListener("focusin", onIn);
      card.removeEventListener("focusout", onOut);
    };
  }, [settle]);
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
    (target ?? card?.querySelector<HTMLElement>("[data-focus-fallback]"))?.focus();
  });
  /** Runs an action; if it changed the state and removes the focused control, focus goes to `target` (rules 2 and 3). */
  const act = useCallback(
    (target: FocusTarget, action: () => void) => {
      const before = current();
      action();
      const after = current();
      intent.current = after === before ? null : target;
    },
    [current],
  );
  /** Rule 5: focus for an element that appears, unless focus is on a control outside the card; says whether it got it. */
  const claim = useCallback((element: HTMLElement | null): boolean => {
    const active = document.activeElement;
    const card = cardRef.current;
    const onPage = active === null || active === document.body || !active.isConnected;
    const free = Boolean(card?.contains(active)) || (onPage && !left.current);
    if (!element || !free) return false;
    element.focus();
    return true;
  }, []);
  return { cardRef, saveRef, act, claim };
}
