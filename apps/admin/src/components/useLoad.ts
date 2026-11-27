import { useCallback, useEffect, useRef, useState } from "react";
import { useAuthLost } from "../auth/session.tsx";

export interface Loaded<T> {
  /** The latest data; while a new key loads, the previous data stays. */
  data: T | null;
  error: unknown;
  loading: boolean;
  reload: () => void;
  setData: (data: T) => void;
}

interface Result<T> {
  key: string;
  data: T | null;
  error: unknown;
}

/**
 * Loads data for a page and reloads when `key` changes. Stale answers are
 * dropped; `auth.required` ends the session instead of showing an error.
 */
export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>, key: string): Loaded<T> {
  const authLost = useAuthLost();
  const [generation, setGeneration] = useState(0);
  const [result, setResult] = useState<Result<T>>({ key: "", data: null, error: null });
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  const wanted = `${generation}\u0000${key}`;

  useEffect(() => {
    const controller = new AbortController();
    loadRef
      .current(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setResult({ key: wanted, data, error: null });
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        const error = authLost(failure) ? null : failure;
        setResult((previous) => ({ key: wanted, data: previous.data, error }));
      });
    return () => controller.abort();
  }, [wanted, authLost]);

  const reload = useCallback(() => setGeneration((value) => value + 1), []);
  const setData = useCallback((data: T) => setResult((previous) => ({ ...previous, data, error: null })), []);
  const loading = result.key !== wanted;
  return { data: result.data, error: loading ? null : result.error, loading, reload, setData };
}
