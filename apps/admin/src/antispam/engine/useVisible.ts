import { useEffect } from "react";

/** Tells `target` whether the page is visible, now and whenever that changes. */
export function useVisibility(target: { setVisible(visible: boolean): void } | null): void {
  useEffect(() => {
    if (!target) return;
    const update = () => target.setVisible(document.visibilityState !== "hidden");
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [target]);
}
