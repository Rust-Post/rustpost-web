import { Trans, useLingui } from "@lingui/react/macro";
import { plural } from "@lingui/core/macro";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import AlternateEmailIcon from "@mui/icons-material/AlternateEmail";
import PeopleOutlineIcon from "@mui/icons-material/PeopleOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import Skeleton from "@mui/material/Skeleton";
import { useTheme } from "@mui/material/styles";
import { CopyButton, PageHeader } from "@rustmail/ui";
import { useState } from "react";
import { adminApi } from "../api/admin.ts";
import { useSession } from "../auth/session.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { Surface } from "../components/Surface.tsx";
import { useLoad } from "../components/useLoad.ts";
import { formatDate } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { navigate, useLinkProps } from "../router.tsx";
import { NotFoundPage } from "../shell/SimplePages.tsx";
import { useToast } from "../shell/toasts.tsx";
import { DeleteDomainDialog } from "./DeleteDomainDialog.tsx";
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
  const dns = useLoad((signal) => adminApi.dns(name, signal), `dns:${name}`);
  const domain = can.serverAdmin ? domains.domains?.find((candidate) => candidate.name === name) : undefined;

  if (!can.manages(name)) return <NotFoundPage />;

  const BackIcon = rtl ? ArrowForwardIcon : ArrowBackIcon;
  const records = dns.data ?? [];
  const requiredCount = records.filter((record) => record.required).length;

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
      {dns.error ? <LoadError error={dns.error} onRetry={dns.reload} /> : null}
      <Surface
        title={t`DNS records`}
        description={
          <Trans>
            Publish these records at the DNS provider of {name}. The required ones make mail delivery work; the others
            help mail apps set themselves up. Changes can take a few hours to spread.
          </Trans>
        }
        actions={
          records.length > 0 && (
            <CopyButton
              value={zoneFile(name, records)}
              text={t`Copy all as zone file`}
              onCopied={() => toast(t`Zone file copied. Paste it into your DNS provider's import, or add the records one by one.`)}
              onFailed={() => toast(t`Couldn't copy. Select the text and copy it by hand.`)}
            />
          )
        }
      >
        {dns.loading && !dns.data ? (
          <Box sx={{ px: 3, pb: 2 }}>
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton key={index} height={44} />
            ))}
          </Box>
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
      {records.length > 0 && (
        <Surface title={t`What these records do`} padded>
          <DnsExplanations records={records} />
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
