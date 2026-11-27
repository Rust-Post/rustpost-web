import { useCallback, useMemo, useState } from "react";
import type { Page } from "../api/types.ts";
import { useLoad } from "./useLoad.ts";

export interface CursorPages<T> {
  page: Page<T> | null;
  error: unknown;
  loading: boolean;
  /** Zero-based index of the current page. */
  index: number;
  limit: number;
  setLimit: (limit: number) => void;
  hasPrevious: boolean;
  hasNext: boolean;
  next: () => void;
  previous: () => void;
  reload: () => void;
}

/**
 * Cursor pagination (docs/admin-api.md, "Lists"): the server hands out an
 * opaque `nextCursor`; going back re-uses the cursors already seen. Changing
 * `filterKey` (search, domain) starts again from the first page.
 */
export function useCursorPages<T>(
  load: (cursor: string | null, limit: number, signal: AbortSignal) => Promise<Page<T>>,
  filterKey: string,
  initialLimit = 25,
): CursorPages<T> {
  const [limit, setLimitState] = useState(initialLimit);
  const [position, setPosition] = useState<{ key: string; cursors: (string | null)[] }>({ key: "", cursors: [null] });
  // A new filter resets the position during render (no extra request).
  const stateKey = `${filterKey}\u0000${limit}`;
  const cursors = useMemo(() => (position.key === stateKey ? position.cursors : [null]), [position, stateKey]);
  if (position.key !== stateKey) setPosition({ key: stateKey, cursors: [null] });
  const index = cursors.length - 1;
  const cursor = cursors[index] ?? null;

  const loaded = useLoad((signal) => load(cursor, limit, signal), `${stateKey}\u0000${cursor ?? ""}`);
  const page = loaded.data;

  const next = useCallback(() => {
    const nextCursor = page?.nextCursor;
    if (nextCursor) setPosition({ key: stateKey, cursors: [...cursors, nextCursor] });
  }, [page, stateKey, cursors]);
  const previous = useCallback(() => {
    if (cursors.length > 1) setPosition({ key: stateKey, cursors: cursors.slice(0, -1) });
  }, [stateKey, cursors]);

  return {
    page,
    error: loaded.error,
    loading: loaded.loading,
    index,
    limit,
    setLimit: setLimitState,
    hasPrevious: index > 0,
    hasNext: Boolean(page?.nextCursor) && !loaded.loading,
    next,
    previous,
    reload: loaded.reload,
  };
}
