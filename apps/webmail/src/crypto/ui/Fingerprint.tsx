import Box from "@mui/material/Box";
import { groupFingerprint } from "../mime/bytes.ts";

/**
 * A fingerprint (or key id) as a left-to-right isolate in a monospace font,
 * read in groups of four (docs/crypto.md 7.7, 7.8). `tail` shows only the
 * last 16 hex digits.
 */
export function Fingerprint({ value, tail = false, size = 13 }: { value: string; tail?: boolean; size?: number }) {
  const shown = tail ? value.slice(-16) : value;
  const grouped = groupFingerprint(shown);
  return (
    <Box
      component="bdi"
      dir="ltr"
      aria-label={grouped}
      sx={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontSize: size, letterSpacing: 0.2, fontVariantNumeric: "tabular-nums", wordBreak: "break-word" }}
    >
      {grouped}
    </Box>
  );
}

/** Addresses, armor and commands: left-to-right isolates inside any text. */
export function Ltr({ children, mono = false }: { children: string; mono?: boolean }) {
  return (
    <Box component="bdi" dir="ltr" sx={mono ? { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontSize: "0.92em" } : undefined}>
      {children}
    </Box>
  );
}
