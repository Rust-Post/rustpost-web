import { Trans } from "@lingui/react/macro";
import SearchOffIcon from "@mui/icons-material/SearchOff";
import Button from "@mui/material/Button";
import Paper from "@mui/material/Paper";
import { EmptyState } from "@rustpost/ui";
import { useLinkProps } from "../router.tsx";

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
