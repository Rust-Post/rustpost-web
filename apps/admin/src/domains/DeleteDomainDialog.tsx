import { Trans, useLingui } from "@lingui/react/macro";
import { plural } from "@lingui/core/macro";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import { ProblemError } from "@rustmail/jmap-client";
import { ConfirmDialog } from "@rustmail/ui";
import { useState } from "react";
import { adminApi } from "../api/admin.ts";
import { problemMessage } from "../api/problems.ts";
import type { Domain } from "../api/types.ts";
import { useAuthLost } from "../auth/session.tsx";

/**
 * Deletes an empty domain. The server refuses while it has users or aliases
 * (409 `domain.not_empty`); the dialog then says what is left and what to do.
 */
export function DeleteDomainDialog({ domain, onClose, onDeleted }: { domain: Domain | null; onClose: () => void; onDeleted: (name: string) => void }) {
  const { t, i18n } = useLingui();
  const authLost = useAuthLost();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const name = domain?.name ?? "";

  const close = () => {
    setError(null);
    onClose();
  };

  const confirm = async () => {
    if (!domain) return;
    setBusy(true);
    setError(null);
    try {
      await adminApi.deleteDomain(domain.name);
      onDeleted(domain.name);
    } catch (failure) {
      if (!authLost(failure)) setError(failure);
    } finally {
      setBusy(false);
    }
  };

  let errorView = null;
  if (error instanceof ProblemError && error.code === "domain.not_empty") {
    const problem = error.problem as { users?: unknown; aliases?: unknown };
    const users = typeof problem.users === "number" ? problem.users : (domain?.users ?? 0);
    const aliases = typeof problem.aliases === "number" ? problem.aliases : (domain?.aliases ?? 0);
    const usersText = plural(users, { one: "# user", other: "# users" });
    const aliasesText = plural(aliases, { one: "# alias", other: "# aliases" });
    errorView = (
      <Alert severity="warning" role="alert">
        <AlertTitle>
          <Trans>{name} isn't empty</Trans>
        </AlertTitle>
        <Trans>
          It still has {usersText} and {aliasesText}. A domain can only be deleted when nothing uses it, so no mail is
          lost by accident. Delete those users and aliases first, then try again.
        </Trans>
      </Alert>
    );
  } else if (error) {
    errorView = (
      <Alert severity="error" role="alert">
        {i18n._(problemMessage(error))}
      </Alert>
    );
  }

  return (
    <ConfirmDialog
      open={Boolean(domain)}
      title={t`Delete ${name}?`}
      confirmLabel={t`Delete domain`}
      destructive
      busy={busy}
      error={errorView}
      onConfirm={() => void confirm()}
      onClose={close}
    >
      <Trans>The server will stop accepting mail for this domain. Its DNS records can then be removed.</Trans>
    </ConfirmDialog>
  );
}
