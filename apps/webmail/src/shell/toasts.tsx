import { useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Snackbar from "@mui/material/Snackbar";
import { useTheme } from "@mui/material/styles";
import { createContext, use, useCallback, useMemo, useState, type ReactNode } from "react";

export interface ToastOptions {
  /** A button in the toast, such as "Undo". Clicking it also closes the toast. */
  action?: { label: string; onClick: () => void };
  /** Milliseconds before it hides; defaults to 6 s (10 s with an action). */
  duration?: number;
  /** Stays until it is dismissed, also when a toast with an action comes. */
  lasting?: boolean;
}

interface Toast extends ToastOptions {
  key: number;
  message: string;
}

export type ShowToast = (message: string, options?: ToastOptions) => void;

const ToastContext = createContext<ShowToast>(() => {});

export function useToast(): ShowToast {
  return use(ToastContext);
}

/**
 * One toast at a time; repeats of the visible message are dropped. A toast
 * with an action replaces whatever is showing, since it refers to the latest
 * change (undo must never act on an older one); a lasting one is shown
 * again after it.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  const theme = useTheme();
  const [queue, setQueue] = useState<Toast[]>([]);
  const show = useCallback<ShowToast>((message, options = {}) => {
    const toast: Toast = { key: Date.now() + Math.random(), message, ...options };
    setQueue((current) => {
      if (options.action) return [toast, ...current.filter((item, index) => item.lasting || (index > 0 && !item.action))];
      return current.some((item) => item.message === message) ? current : [...current, toast];
    });
  }, []);
  const current = queue[0];
  const close = () => setQueue((items) => items.slice(1));
  const value = useMemo(() => show, [show]);

  return (
    <ToastContext value={value}>
      {children}
      <Snackbar
        key={current?.key}
        open={Boolean(current)}
        message={current?.message}
        autoHideDuration={current?.lasting ? null : (current?.duration ?? (current?.action ? 10_000 : 6000))}
        onClose={(_event, reason) => {
          if (reason !== "clickaway") close();
        }}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
        action={
          <>
            {current?.action && (
              <Button
                size="small"
                sx={{ color: theme.m3.inversePrimary, fontWeight: 700 }}
                onClick={() => {
                  current.action?.onClick();
                  close();
                }}
              >
                {current.action.label}
              </Button>
            )}
            <IconButton size="small" color="inherit" aria-label={t`Dismiss`} onClick={close}>
              <CloseIcon fontSize="small" />
            </IconButton>
          </>
        }
      />
    </ToastContext>
  );
}
