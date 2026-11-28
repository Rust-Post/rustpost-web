import { Trans, useLingui } from "@lingui/react/macro";
import PersonAddOutlinedIcon from "@mui/icons-material/PersonAddOutlined";
import PeopleOutlineIcon from "@mui/icons-material/PeopleOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import LinearProgress from "@mui/material/LinearProgress";
import Link from "@mui/material/Link";
import Skeleton from "@mui/material/Skeleton";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import { EmptyState, PageHeader } from "@rustpost/ui";
import { useId, useState } from "react";
import { adminApi } from "../api/admin.ts";
import { useSession } from "../auth/session.tsx";
import { DomainFilter, ListToolbar, SearchField, useDebounced } from "../components/ListToolbar.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { Pager } from "../components/Pager.tsx";
import { Surface } from "../components/Surface.tsx";
import { useCursorPages } from "../components/useCursorPages.ts";
import { useDomains } from "../domains/DomainsContext.tsx";
import { formatRelative } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { navigate, useLinkProps } from "../router.tsx";
import { useToast } from "../shell/toasts.tsx";
import { CreateUserDialog } from "./CreateUserDialog.tsx";
import { useRoleLabel } from "./grants.tsx";
import { hideBelow } from "../components/styles.ts";
import { HiddenChip, StatusChip, UsageBar, UserAvatar } from "./UserBits.tsx";

type DirectoryChoice = "" | "visible" | "hidden";

/** All users, or only those shown in (hidden from) the directory. */
function DirectoryFilter({ value, onChange }: { value: DirectoryChoice; onChange: (value: DirectoryChoice) => void }) {
  const { t } = useLingui();
  const labelId = useId();
  return (
    <FormControl size="small" sx={{ flex: { xs: "1 1 100%", sm: "0 1 220px" }, minWidth: 180 }}>
      <InputLabel id={labelId} shrink>
        {t`Directory`}
      </InputLabel>
      <Select labelId={labelId} label={t`Directory`} notched displayEmpty value={value} onChange={(event) => onChange(event.target.value as DirectoryChoice)}>
        <MenuItem value="">{t`All users`}</MenuItem>
        <MenuItem value="visible">{t`Shown in directory`}</MenuItem>
        <MenuItem value="hidden">{t`Hidden from directory`}</MenuItem>
      </Select>
    </FormControl>
  );
}

export function UsersPage({ initialDomain = "" }: { initialDomain?: string }) {
  const { t } = useLingui();
  const { intl } = useLocale();
  const { can } = useSession();
  const { names } = useDomains();
  const toast = useToast();
  const link = useLinkProps();
  const roleLabel = useRoleLabel();
  const [search, setSearch] = useState("");
  const [domain, setDomain] = useState(initialDomain);
  const [directory, setDirectory] = useState<DirectoryChoice>("");
  const [creating, setCreating] = useState(false);
  const q = useDebounced(search.trim());
  const pages = useCursorPages(
    (cursor, limit, signal) => adminApi.users({ q, domain: domain || undefined, directory: directory || undefined, cursor, limit }, signal),
    `${q}\u0000${domain}\u0000${directory}`,
  );
  const items = pages.page?.items ?? [];
  const firstLoad = pages.loading && !pages.page;

  return (
    <>
      <PageHeader
        title={t`Users`}
        description={
          can.serverAdmin ? t`Everyone with a mailbox on this server.` : t`Everyone with a mailbox in the domains you manage.`
        }
        actions={
          <Button variant="contained" startIcon={<PersonAddOutlinedIcon />} onClick={() => setCreating(true)} disabled={names.length === 0}>
            <Trans>Add user</Trans>
          </Button>
        }
      />
      {pages.error ? <LoadError error={pages.error} onRetry={pages.reload} /> : null}
      <Surface>
        <Box sx={{ pt: 2.5 }}>
          <ListToolbar>
            <SearchField label={t`Search by name or address`} value={search} onChange={setSearch} />
            <DomainFilter value={domain} onChange={setDomain} domains={names} />
            <DirectoryFilter value={directory} onChange={setDirectory} />
          </ListToolbar>
        </Box>
        <Box sx={{ height: 4 }}>{pages.loading && pages.page && <LinearProgress aria-label={t`Loading`} sx={{ height: 4, borderRadius: 0 }} />}</Box>
        <TableContainer>
          <Table aria-label={t`Users`}>
            <TableHead>
              <TableRow>
                <TableCell>
                  <Trans>User</Trans>
                </TableCell>
                <TableCell sx={hideBelow("sm")}>
                  <Trans>Status</Trans>
                </TableCell>
                <TableCell sx={hideBelow("lg")}>
                  <Trans>Admin roles</Trans>
                </TableCell>
                <TableCell sx={hideBelow("md")}>
                  <Trans>Storage</Trans>
                </TableCell>
                <TableCell sx={hideBelow("lg")}>
                  <Trans>Last sign-in</Trans>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {firstLoad &&
                Array.from({ length: 6 }, (_, index) => (
                  <TableRow key={index}>
                    <TableCell colSpan={5}>
                      <Skeleton height={36} />
                    </TableCell>
                  </TableRow>
                ))}
              {items.map((user) => (
                <TableRow
                  key={user.id}
                  hover
                  onClick={(event) => {
                    if ((event.target as HTMLElement).closest("a")) return;
                    navigate({ page: "user", id: user.id });
                  }}
                  sx={{ cursor: "pointer" }}
                >
                  <TableCell>
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, minWidth: 0 }}>
                      <UserAvatar user={user} />
                      <Box sx={{ minWidth: 0 }}>
                        <Link {...link({ page: "user", id: user.id })} underline="hover" color="inherit" sx={{ fontWeight: 600, display: "block" }} noWrap>
                          {user.displayName || user.address}
                        </Link>
                        <Typography variant="body2" color="text.secondary" dir="ltr" noWrap sx={{ textAlign: "start" }}>
                          {user.address}
                        </Typography>
                        {(user.disabled || user.directory.hidden) && (
                          <Box sx={{ display: { xs: "flex", sm: "none" }, flexWrap: "wrap", gap: 0.5, mt: 0.5 }}>
                            {user.disabled && <StatusChip disabled />}
                            {user.directory.hidden && <HiddenChip />}
                          </Box>
                        )}
                      </Box>
                    </Box>
                  </TableCell>
                  <TableCell sx={hideBelow("sm")}>
                    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5 }}>
                      <StatusChip disabled={user.disabled} />
                      {user.directory.hidden && <HiddenChip />}
                    </Box>
                  </TableCell>
                  <TableCell sx={hideBelow("lg")}>
                    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5 }}>
                      {user.grants.map((grant) => (
                        <Chip key={`${grant.role}:${grant.scope}`} size="small" color={grant.role === "server_admin" ? "primary" : "default"} label={roleLabel(grant)} />
                      ))}
                    </Box>
                  </TableCell>
                  <TableCell sx={hideBelow("md")}>
                    <UsageBar used={user.usedBytes} quota={user.quotaBytes} compact />
                  </TableCell>
                  <TableCell sx={{ ...hideBelow("lg"), whiteSpace: "nowrap", color: "text.secondary" }}>
                    {user.lastLoginAt ? formatRelative(user.lastLoginAt, intl) : t`Never`}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        {!pages.loading && !pages.error && items.length === 0 && (
          <EmptyState
            icon={<PeopleOutlineIcon />}
            title={q || domain || directory ? <Trans>No users match</Trans> : <Trans>No users yet</Trans>}
            description={q || domain || directory ? <Trans>Try another search or filter.</Trans> : <Trans>Add the first user to give them a mailbox.</Trans>}
          />
        )}
        {(items.length > 0 || pages.index > 0) && <Pager pages={pages} />}
      </Surface>
      <CreateUserDialog
        open={creating}
        defaultDomain={domain || undefined}
        onClose={() => setCreating(false)}
        onCreated={(user) => {
          setCreating(false);
          toast(t`${user.address} created.`);
          navigate({ page: "user", id: user.id });
        }}
      />
    </>
  );
}
