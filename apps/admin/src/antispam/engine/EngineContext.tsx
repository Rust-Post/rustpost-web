import { createContext, use, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { engineApi, type EngineDocument } from "../../api/engine.ts";
import { useAuthLost } from "../../auth/session.tsx";
import { useMounted } from "./mounted.ts";
import { draftOf, EngineSettingsController, isDirty, type EngineState } from "./settingsController.ts";

interface EngineContextValue {
  controller: EngineSettingsController;
}

const EngineContext = createContext<EngineContextValue | null>(null);

/**
 * One settings controller for the whole Antispam page, so edits in one
 * section survive switching to another and one save sends them all.
 */
export function EngineProvider({ children }: { children: ReactNode }) {
  const { controller } = useMounted<EngineSettingsController, EngineState>(
    () =>
      new EngineSettingsController({
        load: (signal) => engineApi.settings(signal),
        save: (settings, expectedVersion, signal) => engineApi.saveSettings(settings, expectedVersion, signal),
        resetWeights: (expectedVersion, signal) => engineApi.resetWeights(expectedVersion, signal),
      }),
    (created) => void created.load(),
  );
  if (!controller) return null;
  return <EngineContext value={{ controller }}>{children}</EngineContext>;
}

/** Asks the browser to confirm leaving the console with unsaved content filter settings. */
function LeaveGuard() {
  const { state } = useEngine();
  const dirty = isDirty(state);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  return null;
}

/**
 * Keeps the content filter's settings for the whole console session from
 * the first visit to the Antispam page, so unsaved edits survive going to
 * another page and back (they are lost only when the console is left, and
 * the browser asks first).
 */
export function EngineHost({ wanted, children }: { wanted: boolean; children: ReactNode }) {
  const [started, setStarted] = useState(false);
  if (wanted && !started) setStarted(true);
  if (!started) return children;
  return (
    <EngineProvider>
      <LeaveGuard />
      {children}
    </EngineProvider>
  );
}

export interface Engine {
  controller: EngineSettingsController;
  state: EngineState;
  draft: EngineDocument | null;
}

export function useEngine(): Engine {
  const context = use(EngineContext);
  if (!context) throw new Error("useEngine outside EngineProvider");
  const { controller } = context;
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const authLost = useAuthLost();
  useEffect(() => {
    if (state.loadError) authLost(state.loadError);
    if (state.saveError) authLost(state.saveError);
  }, [state.loadError, state.saveError, authLost]);
  return { controller, state, draft: draftOf(state) };
}

/** The engine when the Antispam page provides one (null elsewhere). */
export function useOptionalEngine(): EngineSettingsController | null {
  return use(EngineContext)?.controller ?? null;
}
