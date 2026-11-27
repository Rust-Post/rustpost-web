import { Trans, useLingui } from "@lingui/react/macro";
import AddIcon from "@mui/icons-material/Add";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import DnsOutlinedIcon from "@mui/icons-material/DnsOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Link from "@mui/material/Link";
import Skeleton from "@mui/material/Skeleton";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Tooltip from "@mui/material/Tooltip";
import { EmptyState, PageHeader } from "@rustmail/ui";
import { useMemo, useState } from "react";
import { adminApi } from "../api/admin.ts";
import type { Domain } from "../api/types.ts";
import { useSession } from "../auth/session.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { SearchField, ListToolbar } from "../components/ListToolbar.tsx";
import { Surface } from "../components/Surface.tsx";
import { useLoad } from "../components/useLoad.ts";
import { formatDate, formatNumber } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { navigate, useLinkProps } from "../router.tsx";
import { useToast } from "../shell/toasts.tsx";
import { AddDomainDialog } from "./AddDomainDialog.tsx";
import { DeleteDomainDialog } from "./DeleteDomainDialog.tsx";
import { useDomains } from "./DomainsContext.tsx";

/** Users and aliases per domain for a domain admin, from the list totals. */
function useScopedCounts(names: string[]) {
  return useLoad(
    async (signal) => {
      const counts = await Promise.all(
        names.map(async (name) => {
          const [users, aliases] = await Promise.all([
            adminApi.users({ domain: name, limit: 1 }, signal),
            adminApi.aliases({ domain: name, limit: 1 }, signal),
          ]);
          return { name, users: users.total, aliases: aliases.total, createdAt: "" } satisfies Domain;
        }),
      );
      return counts;
    },
    names.join(","),
  );
}

export function DomainsPage() {
  const { t } = useLingui();
  const { intl } = useLocale();
  const { can } = useSession();
  const toast = useToast();
  const link = useLinkProps();
  const all = useDomains();
  const scoped = useScopedCounts(can.serverAdmin ? [] : all.names);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<Domain | null>(null);

  const source = can.serverAdmin ? all.domains : scoped.data;
  const loading = can.serverAdmin ? all.loading && !all.domains : scoped.loading && !scoped.data;
  const error = can.serverAdmin ? all.error : scoped.error;
  const rows = useMemo(
    () => (source ?? []).filter((domain) => domain.name.includes(query.trim().toLowerCase())).sort((a, b) => a.name.localeCompare(b.name)),
    [source, query],
  );

  return (
    <>
      <PageHeader
        title={t`Domains`}
        description={
          can.serverAdmin
            ? t`The domains this server receives mail for. Each one needs a few DNS records.`
            : t`The domains you manage. A server administrator adds and removes domains.`
        }
        actions={
          can.canManageDomains && (
            <Button variant="contained" startIcon={<AddIcon />} onClick={() => setAdding(true)}>
              <Trans>Add domain</Trans>
            </Button>
          )
        }
      />
      {error ? <LoadError error={error} onRetry={can.serverAdmin ? () => void all.reload() : scoped.reload} /> : null}
      <Surface>
        <Box sx={{ pt: 2.5 }}>
          <ListToolbar>
            <SearchField label={t`Search domains`} value={query} onChange={setQuery} />
          </ListToolbar>
        </Box>
        <TableContainer>
          <Table aria-label={t`Domains`}>
            <TableHead>
              <TableRow>
                <TableCell>
                  <Trans>Domain</Trans>
                </TableCell>
                <TableCell align="right">
                  <Trans>Users</Trans>
                </TableCell>
                <TableCell align="right">
                  <Trans>Aliases</Trans>
                </TableCell>
                {can.serverAdmin && (
                  <TableCell sx={{ display: { xs: "none", sm: "table-cell" } }}>
                    <Trans>Added</Trans>
                  </TableCell>
                )}
                <TableCell align="right">
                  <Box component="span" sx={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)" }}>
                    <Trans>Actions</Trans>
                  </Box>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {loading &&
                Array.from({ length: 3 }, (_, index) => (
                  <TableRow key={index}>
                    <TableCell colSpan={5}>
                      <Skeleton />
                    </TableCell>
                  </TableRow>
                ))}
              {rows.map((domain) => (
                <TableRow key={domain.name} hover>
                  <TableCell>
                    <Link {...link({ page: "domain", name: domain.name })} underline="hover" sx={{ fontWeight: 600 }} dir="ltr">
                      {domain.name}
                    </Link>
                  </TableCell>
                  <TableCell align="right">{formatNumber(domain.users, intl)}</TableCell>
                  <TableCell align="right">{formatNumber(domain.aliases, intl)}</TableCell>
                  {can.serverAdmin && (
                    <TableCell sx={{ display: { xs: "none", sm: "table-cell" }, whiteSpace: "nowrap" }}>
                      {domain.createdAt ? formatDate(domain.createdAt, intl) : null}
                    </TableCell>
                  )}
                  <TableCell align="right" sx={{ whiteSpace: "nowrap", py: 0.5 }}>
                    <Tooltip title={t`DNS records for ${domain.name}`}>
                      <IconButton aria-label={t`DNS records for ${domain.name}`} {...link({ page: "domain", name: domain.name })}>
                        <DnsOutlinedIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                    {can.canManageDomains && (
                      <Tooltip title={t`Delete ${domain.name}`}>
                        <IconButton aria-label={t`Delete ${domain.name}`} onClick={() => setDeleting(domain)}>
                          <DeleteOutlineIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        {!loading && rows.length === 0 && (
          <EmptyState
            icon={<DnsOutlinedIcon />}
            title={query ? <Trans>No domains match your search</Trans> : <Trans>No domains yet</Trans>}
            description={query ? undefined : <Trans>Add the first domain to start receiving mail for it.</Trans>}
          />
        )}
      </Surface>
      <AddDomainDialog
        open={adding}
        onClose={() => setAdding(false)}
        onCreated={(domain) => {
          setAdding(false);
          void all.reload();
          toast(t`${domain.name} added. Publish its DNS records next.`);
          navigate({ page: "domain", name: domain.name });
        }}
      />
      <DeleteDomainDialog
        domain={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={(name) => {
          setDeleting(null);
          void all.reload();
          toast(t`${name} deleted.`);
        }}
      />
    </>
  );
}
