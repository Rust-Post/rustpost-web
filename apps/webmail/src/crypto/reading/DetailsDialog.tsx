import { useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useId, type ReactNode } from "react";
import { intlLocale, useLocale } from "../../i18n/i18n.tsx";
import { DEFAULT_KIND, KIND_NAMES } from "../shortcuts.ts";
import { Fingerprint, Ltr } from "../ui/Fingerprint.tsx";
import { useBannerText } from "./SecurityBanner.tsx";
import type { BannerModel } from "./banner.ts";
import type { ReadReport } from "./pipeline.ts";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box sx={{ display: "contents" }}>
      <Typography component="dt" variant="body2" color="text.secondary" sx={{ fontWeight: 600 }}>
        {label}
      </Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0, minWidth: 0, overflowWrap: "anywhere" }}>
        {children}
      </Typography>
    </Box>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <Box component="section" aria-labelledby={id} sx={{ mb: 2.5 }}>
      <Typography id={id} variant="subtitle2" component="h3" sx={{ mb: 1 }}>
        {title}
      </Typography>
      <Box component="dl" sx={{ m: 0, display: "grid", gridTemplateColumns: { xs: "1fr", sm: "minmax(120px, auto) 1fr" }, columnGap: 2, rowGap: 0.75 }}>
        {children}
      </Box>
    </Box>
  );
}

export interface DetailsActions {
  markVerified?: () => void;
  trust?: () => void;
  lookUp?: () => void;
  downloadKey?: () => void;
}

/**
 * Security details (docs/crypto.md 7.3): each layer, the key or certificate,
 * the S/MIME chain with each certificate's status and the revocation
 * result, and the protected and obscured header fields. Full screen on phones.
 */
export function DetailsDialog({ open, report, model, onClose, actions, busy }: { open: boolean; report: ReadReport; model: BannerModel | null; onClose: () => void; actions: DetailsActions; busy?: boolean }) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const titleId = useId();
  const text = useBannerText();
  const date = (value: string | null | undefined) => (value ? new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : t`Unknown`);
  const day = (value: string | null | undefined) => (value ? new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium" }).format(new Date(value)) : t`Never`);
  const signature = report.signature;
  const sourceLabel: Record<string, string> = {
    local: t`A user of this server`,
    peer: t`Your saved keys`,
    contact: t`Your contacts`,
    directory: t`The directory`,
    wkd: t`The sender's domain (WKD)`,
    vks: t`keys.openpgp.org`,
  };
  const statusLabel: Record<string, string> = {
    valid: t`Valid`,
    invalid: t`Not valid`,
    unknownKey: t`Unknown key`,
    revoked: t`Key revoked`,
    expired: t`Key expired`,
    untrusted: t`Not trusted`,
    badCertificate: t`Not an email certificate`,
  };
  const revocationLabel: Record<string, string> = {
    good: t`Not revoked`,
    revoked: t`Revoked`,
    unknown: t`Could not be checked`,
    notChecked: t`Not checked`,
  };
  const protectedFields = report.innerHeaders.filter((header) => ["subject", "from", "to", "cc", "date", "reply-to"].includes(header.key.toLowerCase()));

  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId} fullScreen={narrow} fullWidth maxWidth="sm">
      <DialogTitle id={titleId} sx={{ display: "flex", alignItems: "center", gap: 1, pe: 1 }}>
        <Box component="span" sx={{ flex: 1 }}>
          {t`Security details`}
        </Box>
        <IconButton aria-label={t`Close`} onClick={onClose} edge="end">
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent>
        {model && (
          <Typography variant="body1" sx={{ fontWeight: 600, mb: 2 }} dir="auto">
            {text(model, report.failure).full}
          </Typography>
        )}
        <Section title={t`Encryption`}>
          <Row label={t`Status`}>{report.encrypted ? t`Encrypted end to end; decrypted in this browser` : t`Not encrypted`}</Row>
          {report.encrypted && <Row label={t`Standard`}>{KIND_NAMES[report.type ?? DEFAULT_KIND]}</Row>}
        </Section>
        <Section title={t`Signature`}>
          {!signature && <Row label={t`Status`}>{t`Not signed`}</Row>}
          {signature && (
            <>
              <Row label={t`Status`}>{statusLabel[signature.status] ?? signature.status}</Row>
              <Row label={t`Standard`}>{KIND_NAMES[signature.type]}</Row>
              {signature.signerAddress && (
                <Row label={t`Signed by`}>
                  {signature.signerName ? `${signature.signerName} ` : ""}
                  <Ltr>{`<${signature.signerAddress}>`}</Ltr>
                </Row>
              )}
              <Row label={t`Signed on`}>{date(signature.created)}</Row>
              {signature.fingerprint && (
                <Row label={signature.type === "smime" ? t`Certificate fingerprint` : t`Key fingerprint`}>
                  <Fingerprint value={signature.fingerprint} />
                </Row>
              )}
              {!signature.fingerprint && signature.keyId && (
                <Row label={t`Key ID`}>
                  <Fingerprint value={signature.keyId} />
                </Row>
              )}
              {signature.userIds.length > 0 && <Row label={t`User IDs`}>{signature.userIds.map((id) => <Box key={id} component="div" dir="auto">{id}</Box>)}</Row>}
              {signature.source && <Row label={t`Key from`}>{sourceLabel[signature.source] ?? signature.source}</Row>}
              {signature.type === "openpgp" && signature.status === "valid" && <Row label={t`Verified`}>{signature.verified ? t`Yes` : t`No — compare the fingerprint with the sender`}</Row>}
              {signature.certificate && (
                <>
                  <Row label={t`Subject`}><Ltr>{signature.certificate.subject}</Ltr></Row>
                  <Row label={t`Issuer`}><Ltr>{signature.certificate.issuer}</Ltr></Row>
                  <Row label={t`Valid`}>{`${day(signature.certificate.notBefore)} – ${day(signature.certificate.notAfter)}`}</Row>
                </>
              )}
              {signature.chain && (
                <>
                  <Row label={t`Revocation`}>{revocationLabel[signature.chain.revocation] ?? signature.chain.revocation}</Row>
                  <Row label={t`Chain`}>
                    <Box component="ol" sx={{ m: 0, paddingInlineStart: 2.5 }}>
                      {signature.chain.path.map((entry, index) => (
                        <Box component="li" key={entry.info.fingerprint} sx={{ mb: 0.5 }}>
                          <Ltr>{entry.info.commonName ?? entry.info.subject}</Ltr>{" "}
                          <Chip size="small" variant="outlined" label={index === signature.chain!.path.length - 1 && signature.chain!.trusted ? t`Trusted root` : signature.chain!.trusted ? t`Valid` : index === 0 ? t`Not trusted` : t`Unverified`} sx={{ ms: 0.5 }} />
                        </Box>
                      ))}
                    </Box>
                  </Row>
                </>
              )}
            </>
          )}
        </Section>
        {(protectedFields.length > 0 || report.hpOuter.length > 0) && (
          <Section title={t`Protected header fields`}>
            {protectedFields.map((header) => (
              <Row key={`${header.key}:${header.value}`} label={header.key}>
                <Box component="span" dir="auto">{header.value}</Box>
              </Row>
            ))}
            {report.hpOuter.length > 0 && (
              <Row label={t`Shown outside`}>
                {report.hpOuter.map((line) => (
                  <Box key={line} component="div" dir="auto">
                    {line}
                  </Box>
                ))}
              </Row>
            )}
          </Section>
        )}
        {report.partial && (
          <Typography variant="body2" color="text.secondary">
            {t`Parts of this message outside the protected part are shown separately and are not covered by the signature or the encryption.`}
          </Typography>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, flexWrap: "wrap", gap: 1 }}>
        {actions.lookUp && <Button onClick={actions.lookUp} disabled={busy}>{t`Look up key`}</Button>}
        {actions.downloadKey && <Button onClick={actions.downloadKey}>{t`Download public key`}</Button>}
        {actions.trust && signature?.signerAddress && <Button onClick={actions.trust} disabled={busy}>{t`Trust this certificate for ${signature.signerAddress}`}</Button>}
        {actions.markVerified && (
          <Button variant="contained" onClick={actions.markVerified} disabled={busy}>
            {t`Mark as verified`}
          </Button>
        )}
        <Button onClick={onClose}>{t`Close`}</Button>
      </DialogActions>
    </Dialog>
  );
}
