import { Trans, useLingui } from "@lingui/react/macro";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutlined";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutlined";
import WarningAmberIcon from "@mui/icons-material/WarningAmberOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import Typography from "@mui/material/Typography";
import { tlsaName, type TlsState } from "../api/tls.ts";
import { Surface } from "../components/Surface.tsx";
import { useNow } from "../components/useNow.ts";
import { Badge, useToneColor, type Tone } from "../domains/dnsStatus.tsx";
import { formatDateTime, formatRelativeDays } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { expiryLevel, type ExpiryLevel } from "./expiry.ts";
import { Fact, Facts, RecordValue } from "./parts.tsx";
import { KEY_TYPES, SOURCES } from "./text.ts";

const LEVEL_TONE: Record<ExpiryLevel, Tone> = { ok: "success", warning: "warning", error: "error", expired: "error" };
const LEVEL_ICON = { ok: CheckCircleOutlineIcon, warning: WarningAmberIcon, error: ErrorOutlineIcon, expired: ErrorOutlineIcon };

function ExpiryBadge({ level }: { level: ExpiryLevel }) {
  const { t } = useLingui();
  const color = useToneColor();
  const Icon = LEVEL_ICON[level];
  const label = { ok: t`Valid`, warning: t`Expires soon`, error: t`Expires very soon`, expired: t`Expired` }[level];
  return <Badge icon={<Icon aria-hidden sx={{ fontSize: 16, color: color(LEVEL_TONE[level]) }} />}>{label}</Badge>;
}

/** What the server presents now, and where it comes from. */
export function ServedCertificate({ tls }: { tls: TlsState }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const now = useNow(60_000);
  const certificate = tls.certificate;
  const source = SOURCES[tls.source] ? i18n._(SOURCES[tls.source]!) : tls.source;

  return (
    <Surface title={t`Served certificate`} padded>
      {tls.source === "files" && (
        <Alert severity="info" role="note" sx={{ mb: 2 }}>
          <Trans>
            The server's configuration file names this certificate's files (the cert and key lines of its [tls]
            section), so it is managed there, for example by certbot, and can't be changed here. To let the server
            get and renew its certificate itself, replace those two lines with managed = true and restart the server.
          </Trans>
        </Alert>
      )}
      {tls.pendingGeneration != null && (
        <Alert severity="info" role="status" sx={{ mb: 2 }}>
          <Trans>A new certificate is being loaded. Until it is, the server presents the one below.</Trans>
        </Alert>
      )}
      {!certificate ? (
        <Alert severity="error" role="status">
          <Trans>No certificate is served. Mail apps and other servers can't connect securely until one is set up below.</Trans>
        </Alert>
      ) : (
        <>
          {certificate.selfSigned && (
            <Alert severity={tls.source === "acme" ? "info" : "warning"} role="status" sx={{ mb: 2 }}>
              {tls.source === "acme" ? (
                <Trans>Waiting for the first certificate from the authority. Until it arrives, the server presents a self-signed one.</Trans>
              ) : (
                <Trans>This certificate is self-signed: browsers and mail apps warn about it, and other servers may refuse it. Replace it with one from a certificate authority.</Trans>
              )}
            </Alert>
          )}
          <Facts>
            <Fact label={<Trans>Names</Trans>}>
              <Box component="span" sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
                {certificate.names.map((name) => (
                  <Chip key={name} size="small" variant="outlined" label={<span dir="ltr">{name}</span>} />
                ))}
              </Box>
            </Fact>
            <Fact label={<Trans>Expires</Trans>}>
              <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                <ExpiryBadge level={expiryLevel(certificate, now, tls)} />
                <span>
                  {formatDateTime(certificate.notAfter, intl)} ({formatRelativeDays(certificate.notAfter, intl, now)})
                </span>
              </Box>
            </Fact>
            <Fact label={<Trans>Valid from</Trans>}>{formatDateTime(certificate.notBefore, intl)}</Fact>
            <Fact label={<Trans>Issuer</Trans>}>
              <span dir="ltr">{certificate.issuer}</span>
            </Fact>
            <Fact label={<Trans>Key</Trans>}>
              {certificate.keyType && KEY_TYPES[certificate.keyType] ? i18n._(KEY_TYPES[certificate.keyType]!) : <Trans>Another kind of key</Trans>}
            </Fact>
            <Fact label={<Trans>Source</Trans>}>{source}</Fact>
          </Facts>
          <Typography component="h3" sx={{ fontWeight: 700, mt: 3, mb: 0.5 }}>
            <Trans>DANE record of this key</Trans>
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            <Trans>
              If the server's name is signed with DNSSEC, publish this TLSA record, so that mail servers that use DANE
              always encrypt mail to this one. It names the key, so it stays the same when the certificate is renewed.
            </Trans>
          </Typography>
          <RecordValue
            name={tlsaName(tls.hostname)}
            value={certificate.tlsa}
            copyName={t`Copy the name of the TLSA record`}
            copyValue={t`Copy the value of the TLSA record`}
          />
        </>
      )}
    </Surface>
  );
}
