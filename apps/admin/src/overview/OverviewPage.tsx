import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import AlternateEmailIcon from "@mui/icons-material/AlternateEmail";
import DnsOutlinedIcon from "@mui/icons-material/DnsOutlined";
import InventoryOutlinedIcon from "@mui/icons-material/Inventory2Outlined";
import PeopleOutlineIcon from "@mui/icons-material/PeopleOutlined";
import PersonAddOutlinedIcon from "@mui/icons-material/PersonAddOutlined";
import StorageOutlinedIcon from "@mui/icons-material/StorageOutlined";
import AddIcon from "@mui/icons-material/Add";
import MailOutlineIcon from "@mui/icons-material/MailOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { SvgIconComponent } from "@mui/icons-material";
import { PageHeader } from "@rustpost/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { adminApi } from "../api/admin.ts";
import { tlsApi } from "../api/tls.ts";
import { useSession } from "../auth/session.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { Surface } from "../components/Surface.tsx";
import { useLoad } from "../components/useLoad.ts";
import { useNow } from "../components/useNow.ts";
import { daysLeft, expiryLevel, type ExpiryLevel } from "../certificates/expiry.ts";
import { formatBytes, formatDate, formatDateTime, formatDuration, formatNumber } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { WEBMAIL_URL } from "../links.ts";
import { useLinkProps } from "../router.tsx";

function StatCard({ label, value, icon: Icon, href }: { label: string; value: ReactNode; icon: SvgIconComponent; href?: ReturnType<ReturnType<typeof useLinkProps>> }) {
  const c = useTheme().m3;
  return (
    <Box
      component={href ? "a" : "div"}
      {...href}
      sx={{
        display: "flex",
        flexDirection: "column",
        gap: 1.5,
        p: 2.5,
        borderRadius: "20px",
        border: `1px solid ${c.outlineVariant}`,
        backgroundColor: c.surfaceContainerLowest,
        color: "inherit",
        textDecoration: "none",
        transition: "background-color 120ms, border-color 120ms",
        ...(href ? { "&:hover": { backgroundColor: c.surfaceContainerLow, borderColor: c.outline } } : {}),
      }}
    >
      <Box
        aria-hidden
        sx={{ width: 40, height: 40, borderRadius: 3, display: "grid", placeItems: "center", backgroundColor: c.primaryContainer, color: c.onPrimaryContainer }}
      >
        <Icon fontSize="small" />
      </Box>
      <Box>
        <Typography component="p" sx={{ fontSize: 30, fontWeight: 650, lineHeight: 1.1, letterSpacing: "-0.02em" }}>
          {value}
        </Typography>
        <Typography component="p" color="text.secondary" sx={{ mt: 0.5, fontWeight: 500 }}>
          {label}
        </Typography>
      </Box>
    </Box>
  );
}

function InfoRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <Box sx={{ display: "flex", justifyContent: "space-between", gap: 2, py: 1.25, borderBottom: 1, borderColor: "divider", "&:last-of-type": { borderBottom: 0 } }}>
      <Typography color="text.secondary">{label}</Typography>
      <Typography sx={{ fontWeight: 600, textAlign: "end" }}>{children}</Typography>
    </Box>
  );
}

const NO_ALERT: ExpiryLevel = "ok";

/**
 * A warning or an error as the served certificate nears its end (see
 * `expiryLevel`: late renewal for automatic ones, 21 and 7 days for the
 * others). Server admins only.
 *
 * Rules:
 * 1. A level is shown only as a read confirmed it: the level at the time of
 *    the last successful read. When the level due now is another one (a
 *    threshold passed since), the page reads again at once (at most once a
 *    minute) before it says so.
 * 2. While a warning or an error shows, the page reads again every 5, 10,
 *    20 … 30 minutes (visible page only), so a renewal that succeeds later
 *    clears it.
 * 3. A failed read is tried again after 1, 2, 4 … 30 minutes; meanwhile what
 *    is shown says it is what was known at the last successful read.
 */
function CertificateExpiry() {
  const { intl } = useLocale();
  const link = useLinkProps();
  const now = useNow(60_000);
  const tls = useLoad((signal) => tlsApi.get(signal), "tls");
  const data = tls.data;
  const { error: loadError, loading, reload } = tls;
  // When the data shown was read (to the minute of the page's clock).
  const [read, setRead] = useState<{ data: typeof data; at: number }>({ data: null, at: 0 });
  if (data !== read.data) setRead({ data, at: now });
  const certificate = data?.certificate ?? null;
  const confirmed = data && certificate ? expiryLevel(certificate, read.at, data) : NO_ALERT;
  const current = data && certificate ? expiryLevel(certificate, now, data) : NO_ALERT;
  const attempts = useRef(0);
  const lastAttempt = useRef(0);
  /** When the read that failed failed (the clock of `now` may be up to a minute old). */
  const failedAt = useRef<number | null>(null);
  useEffect(() => {
    if (loading) return;
    const at = Date.now();
    if (!loadError) failedAt.current = null;
    else failedAt.current ??= at;
    if (document.visibilityState === "hidden") return;
    // A failed first read is tried again too; until one succeeds, nothing shows.
    if (!data && !loadError) return;
    let wait: number | null = null;
    if (loadError) wait = Math.min(2 ** attempts.current, 30) * 60_000;
    else if (current !== confirmed) wait = at - lastAttempt.current >= 60_000 ? 0 : null;
    else if (confirmed !== "ok") wait = Math.min(5 * 2 ** attempts.current, 30) * 60_000;
    if (wait === null) {
      if (confirmed === "ok" && current === "ok") attempts.current = 0;
      return;
    }
    const since = loadError ? (failedAt.current ?? at) : wait === 0 ? 0 : read.at;
    if (at - since >= wait) {
      attempts.current += 1;
      lastAttempt.current = at;
      failedAt.current = null;
      reload();
    }
  }, [data, loadError, loading, now, current, confirmed, read.at, reload]);
  if (!data || !certificate) return null;
  const level = confirmed;
  if (level === "ok") return null;
  const stale = Boolean(loadError);
  const readTime = formatDateTime(new Date(read.at).toISOString(), intl);
  const date = formatDate(certificate.notAfter, intl);
  const days = daysLeft(certificate, now);
  const automatic = data.source === "acme";
  return (
    <Alert
      severity={level === "warning" ? "warning" : "error"}
      role={level === "warning" ? "status" : "alert"}
      sx={{ mb: 3 }}
      action={
        <Button color="inherit" size="small" {...link({ page: "certificates" })}>
          <Trans>Open Certificates</Trans>
        </Button>
      }
    >
      {level === "expired" ? (
        <Trans>The server's certificate expired on {date}. Mail apps and other mail servers can't connect to it securely.</Trans>
      ) : (
        plural(days, {
          one: `The server's certificate expires in # day, on ${date}.`,
          other: `The server's certificate expires in # days, on ${date}.`,
        })
      )}{" "}
      {level !== "expired" &&
        (automatic ? (
          <Trans>Automatic renewal should have replaced it by now: see what went wrong.</Trans>
        ) : (
          <Trans>Renew or replace it before then.</Trans>
        ))}
      {stale && (
        <>
          {" "}
          <Trans>The latest check of the certificate failed: this is what was known at {readTime}.</Trans>
        </>
      )}
    </Alert>
  );
}

export function OverviewPage() {
  const { t } = useLingui();
  const { intl } = useLocale();
  const { me, can } = useSession();
  const link = useLinkProps();
  const overview = useLoad((signal) => adminApi.overview(signal), "overview");
  const data = overview.data;
  const name = me.displayName || me.username;
  const value = (format: (data: NonNullable<typeof overview.data>) => string) =>
    data ? format(data) : <Skeleton width={80} />;
  const domainsList = can.domains ?? [];

  return (
    <>
      <PageHeader
        title={t`Overview`}
        description={
          can.serverAdmin
            ? t`Welcome back, ${name}. Here is how this server is doing.`
            : t`Welcome back, ${name}. These numbers cover the domains you manage.`
        }
      />
      {can.serverAdmin && <CertificateExpiry />}
      {overview.error ? <LoadError error={overview.error} onRetry={overview.reload} /> : null}
      <Box
        component="section"
        aria-label={t`Statistics`}
        sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr 1fr", lg: "repeat(4, 1fr)" }, mb: 3 }}
      >
        <StatCard label={t`Domains`} icon={DnsOutlinedIcon} value={value((d) => formatNumber(d.domains, intl))} href={link({ page: "domains" })} />
        <StatCard label={t`Users`} icon={PeopleOutlineIcon} value={value((d) => formatNumber(d.users, intl))} href={link({ page: "users" })} />
        <StatCard label={t`Messages stored`} icon={InventoryOutlinedIcon} value={value((d) => formatNumber(d.messages, intl))} />
        <StatCard label={t`Storage used`} icon={StorageOutlinedIcon} value={value((d) => formatBytes(d.storageBytes, intl))} />
      </Box>
      <Box sx={{ display: "grid", columnGap: 3, gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" }, alignItems: "start" }}>
        <Surface title={t`Server`} padded>
          <InfoRow label={<Trans>Version</Trans>}>{data ? <span dir="ltr">{data.version}</span> : <Skeleton width={90} />}</InfoRow>
          <InfoRow label={<Trans>Running for</Trans>}>{data ? formatDuration(data.uptimeSeconds, intl) : <Skeleton width={140} />}</InfoRow>
          {!can.serverAdmin && (
            <InfoRow label={<Trans>Your domains</Trans>}>
              <span dir="ltr">{domainsList.join(", ")}</span>
            </InfoRow>
          )}
        </Surface>
        <Surface title={t`Shortcuts`} padded>
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
            {can.canManageDomains && (
              <Button variant="outlined" startIcon={<AddIcon />} {...link({ page: "domains" })}>
                <Trans>Add a domain</Trans>
              </Button>
            )}
            <Button variant="outlined" startIcon={<PersonAddOutlinedIcon />} {...link({ page: "users" })}>
              <Trans>Add a user</Trans>
            </Button>
            <Button variant="outlined" startIcon={<AlternateEmailIcon />} {...link({ page: "aliases" })}>
              <Trans>Manage aliases</Trans>
            </Button>
            <Button variant="outlined" startIcon={<MailOutlineIcon />} href={WEBMAIL_URL}>
              <Trans>Open webmail</Trans>
            </Button>
          </Box>
        </Surface>
      </Box>
    </>
  );
}
