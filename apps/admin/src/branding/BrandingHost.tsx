import { setBranding } from "@rustpost/ui";
import { createContext, use, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { brandingApi } from "../api/branding.ts";
import { limited } from "../auth/limited.ts";
import { BrandingController, hasUnsaved, type BrandingIo } from "./controller.ts";
import { prepareImage } from "./image.ts";

/** Three images go up with a save: more time than other requests. */
const SAVE_MS = 60_000;

const io: BrandingIo = {
  get: (signal) => limited((inner) => brandingApi.get(inner), signal),
  update: (body) => limited((signal) => brandingApi.update(body, signal), undefined, SAVE_MS),
  prepare: prepareImage,
  show: setBranding,
};

const BrandingContext = createContext<BrandingController | null>(null);

/**
 * Keeps the branding's controller above the pages: a draft survives going
 * to another page and back, and leaving the console or signing out with one
 * asks first.
 */
export function BrandingHost({ children }: { children: ReactNode }) {
  const [controller] = useState(() => new BrandingController(io));
  useEffect(() => controller.attach(), [controller]);
  const unsaved = useSyncExternalStore(controller.subscribe, () => hasUnsaved(controller.getState()));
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
  return <BrandingContext value={controller}>{children}</BrandingContext>;
}

export function useBrandingController(): BrandingController {
  const controller = use(BrandingContext);
  if (!controller) throw new Error("useBrandingController outside BrandingHost");
  return controller;
}
