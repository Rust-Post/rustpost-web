import { Trans, useLingui } from "@lingui/react/macro";
import AddIcon from "@mui/icons-material/Add";
import AlternateEmailIcon from "@mui/icons-material/AlternateEmail";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import LinearProgress from "@mui/material/LinearProgress";
import Link from "@mui/material/Link";
import Skeleton from "@mui/material/Skeleton";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Tooltip from "@mui/material/Tooltip";
import { ProblemError } from "@rustpost/jmap-client";
import { ConfirmDialog, EmptyState, PageHeader } from "@rustpost/ui";
import { useState } from "react";
import { adminApi } from "../api/admin.ts";
import { problemMessage } from "../api/problems.ts";
import type { Alias } from "../api/types.ts";
import { useAuthLost } from "../auth/session.tsx";
import { DomainFilter, ListToolbar, SearchField, useDebounced } from "../components/ListToolbar.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { Pager } from "../components/Pager.tsx";
import { Surface } from "../components/Surface.tsx";
import { useCursorPages } from "../components/useCursorPages.ts";
import { useDomains } from "../domains/DomainsContext.tsx";
import { useLinkProps } from "../router.tsx";
import { useToast } from "../shell/toasts.tsx";
import { CreateAliasDialog } from "./CreateAliasDialog.tsx";

export function AliasesPage({ initialDomain = "" }: { initialDomain?: string }) {
  const { t, i18n } = useLingui();
  const { names } = useDomains();
  const authLost = useAuthLost();
  const toast = useToast();
  const link = useLinkProps();
  const [search, setSearch] = useState("");
  const [domain, setDomain] = useState(initialDomain);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Alias | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<unknown>(null);
  const q = useDebounced(search.trim());
  const pages = useCursorPages(
    (cursor, limit, signal) => adminApi.aliases({ q, domain: domain || undefined, cursor, limit }, signal),
    `${q}\u0000${domain}`,
  );
  const items = pages.page?.items ?? [];
  const address = deleting?.address ?? "";

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    setDeleteError(null);
    try {
      await adminApi.deleteAlias(deleting.address);
      toast(t`${address} removed.`);
      setDeleting(null);
      pages.reload();
    } catch (failure) {
      if (!authLost(failure)) setDeleteError(failure);
    } finally {
      setBusy(false);
    }
  };

  const primaryRefused = deleteError instanceof ProblemError && deleteError.code === "alias.primary";

  return (
    <>
      <PageHeader
        title={t`Aliases`}
        description={t`Extra addresses that deliver to a user's mailbox, such as sales@ or info@.`}
        actions={
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreating(true)} disabled={names.length === 0}>
            <Trans>Add alias</Trans>
          </Button>
        }
      />
      {pages.error ? <LoadError error={pages.error} onRetry={pages.reload} /> : null}
      <Surface>
        <Box sx={{ pt: 2.5 }}>
          <ListToolbar>
            <SearchField label={t`Search aliases`} value={search} onChange={setSearch} />
            <DomainFilter value={domain} onChange={setDomain} domains={names} />
          </ListToolbar>
        </Box>
        <Box sx={{ height: 4 }}>{pages.loading && pages.page && <LinearProgress aria-label={t`Loading`} sx={{ height: 4, borderRadius: 0 }} />}</Box>
        <TableContainer>
          <Table aria-label={t`Aliases`}>
            <TableHead>
              <TableRow>
                <TableCell>
                  <Trans>Alias</Trans>
                </TableCell>
                <TableCell>
                  <Trans>Delivers to</Trans>
                </TableCell>
                <TableCell align="right">
                  <Box component="span" sx={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)" }}>
                    <Trans>Actions</Trans>
                  </Box>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {pages.loading &&
                !pages.page &&
                Array.from({ length: 5 }, (_, index) => (
                  <TableRow key={index}>
                    <TableCell colSpan={3}>
                      <Skeleton />
                    </TableCell>
                  </TableRow>
                ))}
              {items.map((alias) => (
                <TableRow key={alias.address} hover>
                  <TableCell sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>
                    <span dir="ltr">{alias.address}</span>
                  </TableCell>
                  <TableCell sx={{ overflowWrap: "anywhere" }}>
                    <Link {...link({ page: "user", id: alias.userId })} underline="hover" dir="ltr">
                      {alias.userAddress}
                    </Link>
                  </TableCell>
                  <TableCell align="right" sx={{ py: 0.5 }}>
                    <Tooltip title={t`Remove ${alias.address}`}>
                      <IconButton aria-label={t`Remove ${alias.address}`} onClick={() => setDeleting(alias)}>
                        <DeleteOutlineIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        {!pages.loading && !pages.error && items.length === 0 && (
          <EmptyState
            icon={<AlternateEmailIcon />}
            title={q || domain ? <Trans>No aliases match</Trans> : <Trans>No aliases yet</Trans>}
            description={<Trans>An alias is an extra address for a mailbox, for example sales@ delivering to Ana.</Trans>}
          />
        )}
        {(items.length > 0 || pages.index > 0) && <Pager pages={pages} />}
      </Surface>
      <Alert severity="info" variant="outlined">
        <Trans>
          Users' primary addresses aren't listed here and can't be removed: they are how users sign in. To stop mail to
          one, disable or delete that user.
        </Trans>
      </Alert>
      <CreateAliasDialog
        open={creating}
        defaultDomain={domain || undefined}
        onClose={() => setCreating(false)}
        onCreated={(alias) => {
          setCreating(false);
          toast(t`${alias.address} now delivers to ${alias.userAddress}.`);
          pages.reload();
        }}
      />
      <ConfirmDialog
        open={Boolean(deleting)}
        title={t`Remove ${address}?`}
        confirmLabel={t`Remove alias`}
        destructive
        busy={busy}
        error={
          deleteError ? (
            <Alert severity={primaryRefused ? "warning" : "error"} role="alert">
              {primaryRefused && (
                <AlertTitle>
                  <Trans>This is a primary address</Trans>
                </AlertTitle>
              )}
              {i18n._(problemMessage(deleteError))}
              {primaryRefused && (
                <>
                  {" "}
                  <Trans>To stop mail to it, disable or delete the user.</Trans>
                </>
              )}
            </Alert>
          ) : null
        }
        onConfirm={() => void confirmDelete()}
        onClose={() => {
          setDeleting(null);
          setDeleteError(null);
        }}
      >
        <Trans>Mail sent to this address will be rejected. The user's mailbox and their other addresses stay as they are.</Trans>
      </ConfirmDialog>
    </>
  );
}
