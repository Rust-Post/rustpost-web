import { useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import IconButton from "@mui/material/IconButton";
import Snackbar from "@mui/material/Snackbar";
import { createContext, use, useCallback, useMemo, useState, type ReactNode } from "react";

interface Toast {
  key: number;
  message: string;
}

type ShowToast = (message: string) => void;

const ToastContext = createContext<ShowToast>(() => {});

export function useToast(): ShowToast {
  return use(ToastContext);
}

/** One toast at a time; repeats of the visible message are dropped. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  const [queue, setQueue] = useState<Toast[]>([]);
  const show = useCallback<ShowToast>((message) => {
    setQueue((current) =>
      current.some((toast) => toast.message === message) ? current : [...current, { key: Date.now() + Math.random(), message }],
    );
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
        autoHideDuration={6000}
        onClose={(_event, reason) => {
          if (reason !== "clickaway") close();
        }}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
        action={
          <IconButton size="small" color="inherit" aria-label={t`Dismiss`} onClick={close}>
            <CloseIcon fontSize="small" />
          </IconButton>
        }
      />
    </ToastContext>
  );
}
