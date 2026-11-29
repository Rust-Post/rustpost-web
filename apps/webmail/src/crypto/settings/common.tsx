import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { CryptoKey, KeyStatus } from "@rustpost/jmap-client";
import { useId, useRef, type ReactNode } from "react";
import { intlLocale, useLocale } from "../../i18n/i18n.tsx";
import { relativeDays } from "../shortcuts.ts";

/** Key generation, import and export are full-screen on phones (section 7.9). */
export function FormDialog({ open, title, children, actions, onClose, wide }: { open: boolean; title: string; children: ReactNode; actions: ReactNode; onClose: () => void; wide?: boolean }) {
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const titleId = useId();
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId} fullScreen={narrow} fullWidth maxWidth={wide ? "md" : "sm"}>
      <DialogTitle id={titleId}>{title}</DialogTitle>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 2, pt: "8px !important" }}>{children}</DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, flexWrap: "wrap", gap: 1 }}>{actions}</DialogActions>
    </Dialog>
  );
}

export function useDates() {
  const { locale } = useLocale();
  const { t } = useLingui();
  const tag = intlLocale(locale);
  return {
    day: (value: string | null | undefined) => (value ? new Intl.DateTimeFormat(tag, { dateStyle: "medium" }).format(new Date(value)) : t`Never`),
    /** "in 12 days", through Intl.RelativeTimeFormat (section 7.8). */
    relative: (value: string) => {
      const days = Math.round((new Date(value).getTime() - Date.now()) / 86_400_000);
      return relativeDays(tag, days);
    },
  };
}

export const EXPIRES_SOON_MS = 30 * 86_400_000;

export function keyState(key: { status: KeyStatus; expiresAt: string | null }): "active" | "soon" | "expired" | "revoked" {
  if (key.status === "revoked") return "revoked";
  if (key.status === "expired") return "expired";
  if (key.expiresAt && new Date(key.expiresAt).getTime() - Date.now() < EXPIRES_SOON_MS) return "soon";
  return "active";
}

/** A file picker button; the file's bytes go to `onFile`. */
export function FileButton({ accept, label, onFile }: { accept: string; label: string; onFile: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button variant="outlined" onClick={() => input.current?.click()} sx={{ alignSelf: "flex-start" }}>
        {label}
      </Button>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        aria-hidden
        tabIndex={-1}
        data-testid="crypto-file-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onFile(file);
          event.target.value = "";
        }}
      />
    </>
  );
}

export function saveFile(name: string, type: string, data: Uint8Array | string): void {
  const url = URL.createObjectURL(new Blob([typeof data === "string" ? data : (data.slice() as Uint8Array<ArrayBuffer>)], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function readFile(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

export function Note({ children }: { children: ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary">
      {children}
    </Typography>
  );
}

export function Badges({ children }: { children: ReactNode }) {
  return <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5, alignItems: "center" }}>{children}</Box>;
}

export function primaryUserId(key: Pick<CryptoKey, "userIds" | "addresses" | "label">): string {
  return key.label || key.userIds[0] || key.addresses[0] || "";
}
