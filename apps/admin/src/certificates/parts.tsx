import { Trans, useLingui } from "@lingui/react/macro";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import { MONO_STACK } from "@rustpost/ui";
import type { ReactNode } from "react";
import { CopyCell, mono } from "../domains/DnsRecords.tsx";
import { useLocale } from "../i18n/i18n.tsx";
import { problemDetail, tlsProblem } from "./text.ts";

/** A list of labelled values. */
export function Facts({ children }: { children: ReactNode }) {
  return (
    <Box
      component="dl"
      sx={{ m: 0, display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr)", sm: "minmax(140px, max-content) minmax(0, 1fr)" }, columnGap: 3, rowGap: { xs: 0.5, sm: 1.25 } }}
    >
      {children}
    </Box>
  );
}

export function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <>
      <Typography component="dt" color="text.secondary" sx={{ mt: { xs: 1, sm: 0 } }}>
        {label}
      </Typography>
      <Typography component="dd" sx={{ m: 0, minWidth: 0, overflowWrap: "anywhere" }}>
        {children}
      </Typography>
    </>
  );
}

/** A TLSA record's name and value, each with a copy button. */
export function RecordValue({ name, value, copyName, copyValue }: { name: string; value: string | null; copyName: string; copyValue: string }) {
  // Null or empty: the server couldn't read the key or the certificate.
  if (!value) {
    return (
      <Typography variant="body2" color="text.secondary">
        <Trans>The server can't tell this key's TLSA record yet. Reload the page later.</Trans>
      </Typography>
    );
  }
  return (
    <Box sx={{ display: "grid", columnGap: 3, rowGap: 1, gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "minmax(0, 2fr) minmax(0, 3fr)" } }}>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="caption" color="text.secondary" component="p">
          <Trans>Name</Trans>
        </Typography>
        <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
          <Box dir="ltr" sx={{ ...mono, flex: 1, pt: 0.5, textAlign: "start" }}>
            {name}
          </Box>
          <CopyCell value={name} label={copyName} />
        </Box>
      </Box>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="caption" color="text.secondary" component="p">
          <Trans>Value (TLSA record)</Trans>
        </Typography>
        <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
          <Box dir="ltr" sx={{ ...mono, flex: 1, pt: 0.5, textAlign: "start" }}>
            {value}
          </Box>
          <CopyCell value={value} label={copyValue} />
        </Box>
      </Box>
    </Box>
  );
}

/** A failed request: what it means, and the server's own words when it gave any. */
export function FailureAlert({ error, onClose, change = true, sx }: { error: unknown; onClose?: () => void; change?: boolean; sx?: object }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const detail = problemDetail(error);
  return (
    <Alert severity="error" role="alert" onClose={onClose} slotProps={{ closeButton: { "aria-label": t`Dismiss` } }} sx={sx}>
      {tlsProblem(error, i18n, intl, change)}
      {detail && (
        <Box component="pre" dir="ltr" sx={{ mt: 1, mb: 0, fontFamily: MONO_STACK, fontSize: 12, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {detail}
        </Box>
      )}
    </Alert>
  );
}
