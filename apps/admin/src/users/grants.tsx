import { Trans, useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormGroup from "@mui/material/FormGroup";
import FormHelperText from "@mui/material/FormHelperText";
import Switch from "@mui/material/Switch";
import Typography from "@mui/material/Typography";
import { useCallback, useId } from "react";
import type { Grant } from "../api/types.ts";

/** "Server admin" or "Domain admin · example.org". */
export function useRoleLabel(): (grant: Grant) => string {
  const { t } = useLingui();
  return useCallback(
    (grant: Grant) => (grant.role === "server_admin" ? t`Server admin` : t`Domain admin · ${grant.scope}`),
    [t],
  );
}

export function sameGrants(a: readonly Grant[], b: readonly Grant[]): boolean {
  const key = (grants: readonly Grant[]) => grants.map((grant) => `${grant.role}:${grant.scope}`).sort().join(",");
  return key(a) === key(b);
}

/**
 * Edits a user's grants: server admin (everything) and domain admin per
 * domain. Only server admins see this editor.
 */
export function GrantsEditor({
  value,
  onChange,
  domains,
  disabled = false,
  error,
}: {
  value: Grant[];
  onChange: (grants: Grant[]) => void;
  domains: string[];
  disabled?: boolean;
  error?: string | null;
}) {
  const { t } = useLingui();
  const groupId = useId();
  const serverAdmin = value.some((grant) => grant.role === "server_admin");
  const scoped = new Set(value.filter((grant) => grant.role === "domain_admin").map((grant) => grant.scope));
  const allDomains = [...new Set([...domains, ...scoped])].sort();

  const setServerAdmin = (on: boolean) => {
    const rest = value.filter((grant) => grant.role !== "server_admin");
    onChange(on ? [{ role: "server_admin", scope: "*" }, ...rest] : rest);
  };
  const setDomain = (domain: string, on: boolean) => {
    const rest = value.filter((grant) => !(grant.role === "domain_admin" && grant.scope === domain));
    onChange(on ? [...rest, { role: "domain_admin", scope: domain }] : rest);
  };

  return (
    <Box>
      <FormControlLabel
        control={<Switch checked={serverAdmin} onChange={(event) => setServerAdmin(event.target.checked)} disabled={disabled} />}
        label={
          <Box>
            <Typography sx={{ fontWeight: 600 }}>{t`Server administrator`}</Typography>
            <Typography variant="body2" color="text.secondary">
              <Trans>Full access: every domain, user and alias, and the admin roles of others.</Trans>
            </Typography>
          </Box>
        }
        sx={{ alignItems: "flex-start", m: 0, gap: 1, "& .MuiSwitch-root": { mt: -0.5 } }}
      />
      <Typography id={groupId} sx={{ fontWeight: 600, mt: 2, mb: 0.5 }}>
        {t`Domain administrator of`}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        <Trans>Manages the users and aliases of these domains and sees their DNS records.</Trans>
      </Typography>
      <FormGroup aria-labelledby={groupId} sx={{ maxHeight: 220, overflow: "auto", flexWrap: "nowrap" }}>
        {allDomains.map((domain) => (
          <FormControlLabel
            key={domain}
            control={<Checkbox checked={scoped.has(domain)} onChange={(event) => setDomain(domain, event.target.checked)} disabled={disabled} />}
            label={<span dir="ltr">{domain}</span>}
          />
        ))}
      </FormGroup>
      {error && <FormHelperText error>{error}</FormHelperText>}
    </Box>
  );
}
