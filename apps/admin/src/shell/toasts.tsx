import { useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import IconButton from "@mui/material/IconButton";
import Snackbar from "@mui/material/Snackbar";
import { createContext, use, useCallback, useState, type ReactNode } from "react";

interface Toast {
  key: number;
  message: string;
}

type ShowToast = (message: string) => void;

const ToastContext = createContext<ShowToast>(() => {});

export function useToast(): ShowToast {
  return use(ToastContext);
}

/** One toast at a time; a new message replaces the one on screen. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  const [current, setCurrent] = useState<Toast | null>(null);
  const show = useCallback<ShowToast>((message) => setCurrent({ key: Date.now() + Math.random(), message }), []);
  const close = () => setCurrent(null);

  return (
    <ToastContext value={show}>
      {children}
      <Snackbar
        key={current?.key}
        open={Boolean(current)}
        message={current?.message}
        autoHideDuration={5000}
        onClose={(_event, reason) => {
          if (reason !== "clickaway") close();
        }}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
        slotProps={{ content: { role: "status" } }}
        action={
          <IconButton size="small" color="inherit" aria-label={t`Dismiss`} onClick={close}>
            <CloseIcon fontSize="small" />
          </IconButton>
        }
      />
    </ToastContext>
  );
}
