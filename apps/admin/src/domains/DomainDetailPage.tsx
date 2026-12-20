import { Trans, useLingui } from "@lingui/react/macro";
import { plural } from "@lingui/core/macro";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import RefreshIcon from "@mui/icons-material/Refresh";
import AlternateEmailIcon from "@mui/icons-material/AlternateEmail";
import PeopleOutlineIcon from "@mui/icons-material/PeopleOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { CopyButton, PageHeader } from "@rustpost/ui";
import { useState } from "react";
import { adminApi } from "../api/admin.ts";
import { BlockedAttachments } from "../attachments/BlockedAttachments.tsx";
import { useSession } from "../auth/session.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { Surface } from "../components/Surface.tsx";
import { useLoad } from "../components/useLoad.ts";
import { formatDate } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { navigate, useLinkProps } from "../router.tsx";
import { DomainSpamPolicy } from "../antispam/quarantine/DomainSpamPolicy.tsx";
import { DomainFilters } from "../sieve/DomainFilters.tsx";
import { NotFoundPage } from "../shell/SimplePages.tsx";
import { useToast } from "../shell/toasts.tsx";
import { DeleteDomainDialog } from "./DeleteDomainDialog.tsx";
import { DkimKeys } from "./DkimKeys.tsx";
import { CheckedRecords, DnsSummary, groupRecords } from "./DnsCheck.tsx";
import { DnsExplanations, DnsRecordsTable } from "./DnsRecords.tsx";
import { useDomains } from "./DomainsContext.tsx";
import { zoneFile } from "./zone.ts";

export function DomainDetailPage({ name }: { name: string }) {
  const { t } = useLingui();
  const { intl } = useLocale();
  const { can } = useSession();
  const toast = useToast();
  const link = useLinkProps();
  const rtl = useTheme().direction === "rtl";
  const domains = useDomains();
  const [deleting, setDeleting] = useState(false);
  const check = useLoad((signal) => adminApi.dnsCheck(name, signal), `check:${name}`);
  // Without a check (an older server, a failure), the records still show.
  const checkFailed = Boolean(check.error) && !check.data;
  const plain = useLoad(async (signal) => (checkFailed ? adminApi.dns(name, signal) : null), `dns:${name}:${checkFailed}`);
  const domain = can.serverAdmin ? domains.domains?.find((candidate) => candidate.name === name) : undefined;

  if (!can.manages(name)) return <NotFoundPage />;

  const BackIcon = rtl ? ArrowForwardIcon : ArrowBackIcon;
  const checked = check.data;
  const records = checked?.records ?? plain.data ?? [];
  const requiredCount = records.filter((record) => record.required).length;
  const groups = groupRecords(checked?.records ?? []);
  const loading = (check.loading && !checked) || (checkFailed && plain.loading);

  return (
    <>
      <PageHeader
        before={
          <Button size="small" startIcon={<BackIcon />} {...link({ page: "domains" })} sx={{ marginInlineStart: -1 }}>
            <Trans>Domains</Trans>
          </Button>
        }
        title={<span dir="ltr">{name}</span>}
        description={
          domain ? (
            <Box component="span" sx={{ display: "inline-flex", flexWrap: "wrap", gap: 1, mt: 0.5 }}>
              <Chip
                component="a"
                clickable
                icon={<PeopleOutlineIcon />}
                label={plural(domain.users, { one: "# user", other: "# users" })}
                {...link({ page: "users", domain: name })}
              />
              <Chip
                component="a"
                clickable
                icon={<AlternateEmailIcon />}
                label={plural(domain.aliases, { one: "# alias", other: "# aliases" })}
                {...link({ page: "aliases", domain: name })}
              />
              <Chip variant="outlined" label={t`Added ${formatDate(domain.createdAt, intl)}`} />
            </Box>
          ) : undefined
        }
        actions={
          can.canManageDomains && (
            <Button color="error" variant="outlined" startIcon={<DeleteOutlineIcon />} onClick={() => setDeleting(true)} disabled={!domain}>
              <Trans>Delete domain</Trans>
            </Button>
          )
        }
      />
      {check.error ? <LoadError error={check.error} onRetry={check.reload} /> : null}
      <Surface
        title={t`DNS records`}
        description={
          <Trans>
            Publish these records at the DNS provider of {name}. Each one is looked up live and compared with what
            this server needs. Changes can take a few hours to spread.
          </Trans>
        }
        actions={
          <>
            {records.length > 0 && (
              <CopyButton
                value={zoneFile(name, records, t`sign the zone with DNSSEC and publish its DS record at your registrar`)}
                text={t`Copy all as zone file`}
                onCopied={() => toast(t`Zone file copied. Paste it into your DNS provider's import, or add the records one by one.`)}
                onFailed={() => toast(t`Couldn't copy. Select the text and copy it by hand.`)}
              />
            )}
            <Button
              variant="outlined"
              startIcon={check.loading ? <CircularProgress size={16} color="inherit" /> : <RefreshIcon />}
              disabled={check.loading}
              onClick={check.reload}
            >
              {check.loading ? <Trans>Checking…</Trans> : <Trans>Check again</Trans>}
            </Button>
          </>
        }
      >
        {loading ? (
          <Box sx={{ px: 3, pb: 2 }} role="status" aria-label={t`Checking the DNS records…`}>
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton key={index} height={44} />
            ))}
          </Box>
        ) : checked ? (
          <>
            <Box sx={{ px: { xs: 2, sm: 3 }, pb: 1 }}>
              <DnsSummary check={checked} />
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
                <Trans>
                  Names end with a dot: they are complete names, so don't add the domain again if your provider asks
                  only for the part before it.
                </Trans>
              </Typography>
            </Box>
            <CheckedRecords
              title={t`Required for mail`}
              description={<Trans>Where mail for the domain goes, and the proof that mail from it is genuine.</Trans>}
              records={groups.mail}
              busy={check.loading}
            />
            <CheckedRecords
              title={t`Optional: signed DNS (DNSSEC)`}
              description={
                <Trans>
                  DNSSEC proves that the domain's records are genuine, and lets mail servers that use DANE insist on
                  encrypted delivery. Mail works without it.
                </Trans>
              }
              records={groups.security}
              busy={check.loading}
            />
            <CheckedRecords
              title={t`Optional: setup for mail apps`}
              description={<Trans>These let mail apps find the server settings from just an address. Mail works without them.</Trans>}
              records={groups.optional}
              busy={check.loading}
            />
          </>
        ) : (
          <>
            {records.length > 0 && (
              <Box sx={{ px: { xs: 2, sm: 3 }, pb: 2 }}>
                <Alert severity="info" variant="outlined">
                  <Trans>
                    {requiredCount} of these records are required. Names end with a dot: they are complete names, so
                    don't add the domain again if your provider asks only for the part before it.
                  </Trans>
                </Alert>
              </Box>
            )}
            <DnsRecordsTable records={records} />
          </>
        )}
      </Surface>
      {can.serverAdmin && <DkimKeys domain={name} checked={checked?.records ?? null} onChanged={check.reload} />}
      <DomainFilters name={name} />
      <DomainSpamPolicy name={name} />
      <BlockedAttachments name={name} />
      {checked && checked.server.length > 0 && (
        <Surface
          title={t`The mail server itself`}
          description={
            <Trans>
              These checks are about this server's own name and addresses, not about {name}. They are the same for
              every domain, and the server's operator fixes them, usually with the hosting company.
            </Trans>
          }
        >
          <CheckedRecords title={t`Server checks`} records={checked.server} server busy={check.loading} />
        </Surface>
      )}
      {records.length > 0 && (
        <Surface title={t`What these records do`} padded>
          <DnsExplanations records={records} server={checked?.server ?? []} />
        </Surface>
      )}
      {domain && (
        <DeleteDomainDialog
          domain={deleting ? domain : null}
          onClose={() => setDeleting(false)}
          onDeleted={(deleted) => {
            setDeleting(false);
            void domains.reload();
            toast(t`${deleted} deleted.`);
            navigate({ page: "domains" }, { replace: true });
          }}
        />
      )}
    </>
  );
}
