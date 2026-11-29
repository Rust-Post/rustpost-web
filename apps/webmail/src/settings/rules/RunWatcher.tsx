import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef } from "react";
import { useToast } from "../../shell/toasts.tsx";
import { useIntlLocale, useScriptsStore } from "./hooks.ts";
import { formatNumber } from "./labels.ts";
import { useScripts } from "./store.ts";

/**
 * Lives in the shell: when a run started from this window ends (seen by the
 * next poll), a toast says so, even after its dialog was closed (sieve.md 7.6).
 */
export function RunWatcher() {
  const { t } = useLingui();
  const toast = useToast();
  const locale = useIntlLocale();
  const store = useScriptsStore();
  const runs = useScripts(store, (state) => state.runs);
  const announced = useRef(new Set<string>());

  useEffect(() => {
    for (const run of Object.values(runs)) {
      if (!store.watched.has(run.id) || announced.current.has(run.id)) continue;
      if (run.state === "done") {
        announced.current.add(run.id);
        const name = run.name;
        const count = formatNumber(run.matched, locale);
        toast(t`Rule “${name}” finished: ${count} messages`);
      } else if (run.state === "failed") {
        announced.current.add(run.id);
        const name = run.name;
        toast(t`Rule “${name}” could not finish on the folder.`);
      }
    }
  }, [runs, store, toast, t, locale]);
  return null;
}
