import { Trans, useLingui } from "@lingui/react/macro";
import ConstructionOutlinedIcon from "@mui/icons-material/ConstructionOutlined";
import SearchOffIcon from "@mui/icons-material/SearchOff";
import Button from "@mui/material/Button";
import Paper from "@mui/material/Paper";
import { EmptyState, PageHeader } from "@rustpost/ui";
import { useLinkProps } from "../router.tsx";
import { Surface } from "../components/Surface.tsx";

export function SettingsPage() {
  const { t } = useLingui();
  return (
    <>
      <PageHeader title={t`Settings`} description={t`Server-wide settings will live here.`} />
      <Surface>
        <EmptyState
          icon={<ConstructionOutlinedIcon />}
          title={<Trans>Coming soon</Trans>}
          description={
            <Trans>
              Server settings such as the hostname, TLS certificates, DKIM keys and limits are configured in the
              server's configuration file for now. They will be editable here in a later version.
            </Trans>
          }
        />
      </Surface>
    </>
  );
}

export function NotFoundPage() {
  const link = useLinkProps();
  return (
    <Paper elevation={0} sx={{ backgroundColor: "transparent" }}>
      <EmptyState
        icon={<SearchOffIcon />}
        title={<Trans>Page not found</Trans>}
        description={<Trans>The address may be mistyped, or the item was deleted.</Trans>}
        action={
          <Button variant="contained" {...link({ page: "overview" })}>
            <Trans>Go to the overview</Trans>
          </Button>
        }
      />
    </Paper>
  );
}
