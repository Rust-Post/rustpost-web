import { createContext, use, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { serverSettingsApi } from "../api/serverSettings.ts";
import { limited } from "../auth/limited.ts";
import { useSession } from "../auth/session.tsx";
import { ServerSettingsController, hasUnsaved, type ServerSettingsIo } from "./controller.ts";

const io: ServerSettingsIo = {
  get: (signal) => limited((inner) => serverSettingsApi.get(inner), signal),
  update: (body) => limited((signal) => serverSettingsApi.update(body, signal)),
};

const ServerSettingsContext = createContext<ServerSettingsController | null>(null);

/**
 * Keeps the settings' controller above the pages: a draft survives going to
 * another page and back, and leaving the console or signing out with one
 * asks first, as long as the user may still save it.
 */
export function ServerSettingsHost({ children }: { children: ReactNode }) {
  const [controller] = useState(() => new ServerSettingsController(io));
  const { can } = useSession();
  const unsaved = useSyncExternalStore(controller.subscribe, () => hasUnsaved(controller.getState())) && can.serverAdmin;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Chrome and Edge before 119 ask only when returnValue is set.
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);
  return <ServerSettingsContext value={controller}>{children}</ServerSettingsContext>;
}

export function useServerSettingsController(): ServerSettingsController {
  const controller = use(ServerSettingsContext);
  if (!controller) throw new Error("useServerSettingsController outside ServerSettingsHost");
  return controller;
}
