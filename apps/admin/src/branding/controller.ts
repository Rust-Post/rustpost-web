import { NetworkError, ProblemError } from "@rustpost/jmap-client";
import { DEFAULT_BRANDING, HEX_COLOR, type Branding, type BrandingImage } from "@rustpost/ui";
import { MAX_NAME, type StoredBranding, type UpdateBranding } from "../api/branding.ts";
import type { PreparedImage } from "./image.ts";

/**
 * The branding page's state: the stored branding, the draft and the requests.
 * One controller serves the console from the first visit to the page until
 * sign-out, so a draft survives other pages, and answers have one order.
 *
 * Rules:
 * 1. A save carries the revision its draft was made from, never a newer one.
 * 2. One request at a time. While one runs, or a picture is being read, the
 *    draft can't be saved; while a save runs, it can't be edited either.
 * 3. An edited draft is replaced only by the answer to its own save, or when
 *    the user discards it or loads the stored branding.
 * 4. A picture that finishes after a newer choice for its slot (another
 *    picture, a removal, a discard) is dropped.
 * 5. After a save whose outcome is unknown, or refused because the branding
 *    changed, nothing is saved until the stored branding was read again.
 * 6. The console's own look follows the server's answers, never the draft.
 *    That includes the answer to a save that comes after the page closed,
 *    but not one that comes after sign-out: a newer controller may have
 *    shown a newer look since.
 */

export const SLOTS = ["logo", "logoDark", "icon"] as const;
export type Slot = (typeof SLOTS)[number];

export interface Draft {
  name: string;
  /** As typed; empty is RustPost's own. */
  primaryColor: string;
  /** The palette has an accent of its own; while it is on, the colour is needed. */
  hasAccent: boolean;
  accentColor: string;
  images: Record<Slot, BrandingImage | null>;
}

export interface BrandingState {
  stored: StoredBranding | null;
  draft: Draft;
  loading: boolean;
  loadError: unknown;
  saving: boolean;
  saveError: unknown;
  /** Rule 5: the stored branding must be read before another save. */
  mustReload: boolean;
  /** The last thing that happened is a finished save. */
  justSaved: boolean;
  reading: Record<Slot, boolean>;
  imageErrors: Record<Slot, unknown>;
}

export interface BrandingIo {
  get(signal: AbortSignal): Promise<StoredBranding>;
  /** Rejects with a NetworkError when time runs out: the save may have landed. */
  update(body: UpdateBranding): Promise<StoredBranding>;
  prepare(file: Blob, slot: Slot): Promise<PreparedImage>;
  /** Gives the open console a look (rule 6). */
  show(branding: Branding): void;
}

const each = <T>(value: T): Record<Slot, T> => ({ logo: value, logoDark: value, icon: value });

export function draftOf(stored: Branding): Draft {
  return {
    name: stored.name ?? "",
    primaryColor: stored.primaryColor ?? "",
    hasAccent: stored.accentColor !== null,
    accentColor: stored.accentColor ?? "",
    images: { logo: stored.logo, logoDark: stored.logoDark, icon: stored.icon },
  };
}

const validColor = (color: string) => color.trim() === "" || HEX_COLOR.test(color.trim());
export const draftProblems = (draft: Draft) => ({
  name: [...draft.name.trim()].length > MAX_NAME || /\p{Cc}/u.test(draft.name.trim()),
  primaryColor: !validColor(draft.primaryColor),
  accentColor: draft.hasAccent && !HEX_COLOR.test(draft.accentColor.trim()),
});

/** The draft as a branding, for the preview; an unfinished colour is left out. */
export function brandingOf(draft: Draft): Branding {
  const color = (value: string) => (HEX_COLOR.test(value.trim()) ? value.trim().toLowerCase() : null);
  return {
    name: draft.name.trim() || null,
    primaryColor: color(draft.primaryColor),
    accentColor: draft.hasAccent ? color(draft.accentColor) : null,
    ...draft.images,
  };
}

export function isDirty({ stored, draft }: Pick<BrandingState, "stored" | "draft">): boolean {
  if (!stored) return false;
  const base = draftOf(stored);
  return (
    draft.name.trim() !== base.name ||
    draft.primaryColor.trim().toLowerCase() !== base.primaryColor ||
    draft.hasAccent !== base.hasAccent ||
    (draft.hasAccent && draft.accentColor.trim().toLowerCase() !== base.accentColor) ||
    SLOTS.some((slot) => draft.images[slot]?.url !== base.images[slot]?.url)
  );
}

/** Whether signing out now would lose something. */
export function hasUnsaved(state: BrandingState): boolean {
  return isDirty(state) || SLOTS.some((slot) => state.reading[slot]);
}

export function canSave(state: BrandingState): boolean {
  return (
    isDirty(state) &&
    !state.loading &&
    !state.saving &&
    !state.mustReload &&
    !SLOTS.some((slot) => state.reading[slot]) &&
    !Object.values(draftProblems(state.draft)).some(Boolean)
  );
}

export class BrandingController {
  #io: BrandingIo;
  #listeners = new Set<() => void>();
  /** The load in progress; another object once it is stale. */
  #load: AbortController | null = null;
  /** Rule 6: whether the console still has this controller. */
  #attached = true;
  /** Rule 4: a slot's newest choice. */
  #choices: Record<Slot, number> = each(0);
  #state: BrandingState = {
    stored: null,
    draft: draftOf(DEFAULT_BRANDING),
    loading: false,
    loadError: null,
    saving: false,
    saveError: null,
    mustReload: false,
    justSaved: false,
    reading: each(false),
    imageErrors: each(null),
  };

  constructor(io: BrandingIo) {
    this.#io = io;
  }

  getState = (): BrandingState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** The console has this controller until the returned function runs. */
  attach = (): (() => void) => {
    this.#attached = true;
    return () => {
      this.#attached = false;
    };
  };

  #set(change: Partial<BrandingState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /**
   * Loads when the page opens, unless there is unfinished work to keep; the
   * returned function ends the load when it closes.
   */
  start = (): (() => void) => {
    if (!hasUnsaved(this.#state)) void this.reload();
    return () => {
      if (!this.#load) return;
      this.#load.abort();
      this.#load = null;
      this.#set({ loading: false });
    };
  };

  /** Reads the stored branding and starts over from it: the draft is dropped. */
  reload = async (): Promise<void> => {
    if (this.#state.saving || this.#state.loading) return;
    const load = new AbortController();
    this.#load = load;
    this.#set({ loading: true, loadError: null });
    try {
      const stored = await this.#io.get(load.signal);
      if (this.#load !== load) return;
      this.#accept(stored, { loading: false, justSaved: false });
    } catch (error) {
      if (this.#load !== load) return;
      this.#set({ loading: false, loadError: error });
    } finally {
      if (this.#load === load) this.#load = null;
    }
  };

  #accept(stored: StoredBranding, change: Partial<BrandingState>): void {
    this.#dropPictures();
    this.#set({
      stored,
      draft: draftOf(stored),
      loadError: null,
      saveError: null,
      mustReload: false,
      ...change,
    });
    if (this.#attached) this.#io.show(brandingOf(this.#state.draft));
  }

  #dropPictures(): void {
    for (const slot of SLOTS) this.#choices[slot] += 1;
    this.#set({ reading: each(false), imageErrors: each(null) });
  }

  #editable(): boolean {
    return this.#state.stored !== null && !this.#state.saving && !this.#state.loading;
  }

  edit = (change: Partial<Omit<Draft, "images">>): void => {
    if (!this.#editable()) return;
    this.#set({ draft: { ...this.#state.draft, ...change }, justSaved: false });
  };

  #setImage(slot: Slot, image: BrandingImage | null): void {
    const { draft, reading, imageErrors } = this.#state;
    this.#set({
      draft: { ...draft, images: { ...draft.images, [slot]: image } },
      reading: { ...reading, [slot]: false },
      imageErrors: { ...imageErrors, [slot]: null },
      justSaved: false,
    });
  }

  removeImage = (slot: Slot): void => {
    if (!this.#editable()) return;
    this.#choices[slot] += 1;
    this.#setImage(slot, null);
  };

  chooseImage = async (slot: Slot, file: Blob): Promise<void> => {
    if (!this.#editable()) return;
    const choice = ++this.#choices[slot];
    this.#set({
      reading: { ...this.#state.reading, [slot]: true },
      imageErrors: { ...this.#state.imageErrors, [slot]: null },
      justSaved: false,
    });
    try {
      const image = await this.#io.prepare(file, slot);
      if (this.#choices[slot] === choice) this.#setImage(slot, image);
    } catch (error) {
      if (this.#choices[slot] !== choice) return;
      const { reading, imageErrors } = this.#state;
      this.#set({ reading: { ...reading, [slot]: false }, imageErrors: { ...imageErrors, [slot]: error } });
    }
  };

  /** Back to the stored branding as last read. */
  discard = (): void => {
    if (!this.#editable()) return;
    this.#dropPictures();
    this.#set({ draft: draftOf(this.#state.stored!), justSaved: false });
  };

  /** Puts RustPost's own look in the draft; saving it is up to the user. */
  useDefaults = (): void => {
    if (!this.#editable()) return;
    this.#dropPictures();
    this.#set({ draft: draftOf(DEFAULT_BRANDING), justSaved: false });
  };

  save = async (): Promise<void> => {
    if (!canSave(this.#state)) return;
    const { draft } = this.#state;
    const stored = this.#state.stored!;
    const { name, primaryColor, accentColor } = brandingOf(draft);
    const body: UpdateBranding = { name, primaryColor, accentColor, expectedRevision: stored.revision };
    for (const slot of SLOTS) {
      const image = draft.images[slot];
      if (image?.url === stored[slot]?.url) continue;
      body[slot] = image ? image.url.slice(image.url.indexOf(",") + 1) : null;
    }
    this.#set({ saving: true, saveError: null, justSaved: false });
    try {
      this.#accept(await this.#io.update(body), { saving: false, justSaved: true });
    } catch (error) {
      this.#set({ saving: false, saveError: error, mustReload: needsReload(error) });
    }
  };
}

/** Whether a failed save may have landed, or was made from an old revision (rule 5). */
function needsReload(error: unknown): boolean {
  if (error instanceof ProblemError) return error.status >= 500 || error.code === "branding.changed";
  return true;
}

/** Whether a failed save may have landed all the same. */
export function outcomeUnknown(error: unknown): boolean {
  return error instanceof NetworkError || !(error instanceof ProblemError) || error.status >= 500;
}
