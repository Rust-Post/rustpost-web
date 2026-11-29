import { useLingui } from "@lingui/react/macro";
import DrawOutlinedIcon from "@mui/icons-material/DrawOutlined";
import GppMaybeIcon from "@mui/icons-material/GppMaybe";
import VerifiedUserIcon from "@mui/icons-material/VerifiedUser";
import Tooltip from "@mui/material/Tooltip";
import { useTheme } from "@mui/material/styles";
import { cachedRead } from "./cache.ts";
import { useReadCacheVersion } from "./useDecrypted.ts";

/**
 * Next to the sender's name in the reading pane (the AddressChip
 * adornment): whether the checked signature proves this sender. Drawn by the
 * app from the read result, never from message content.
 */
export function SignerBadge({ emailId }: { emailId: string }) {
  const { t } = useLingui();
  const theme = useTheme();
  useReadCacheVersion();
  const signature = cachedRead(emailId)?.signature;
  if (!signature || (signature.status !== "valid" && signature.status !== "untrusted")) return null;
  const [Icon, label, color] = !signature.matchesFrom
    ? [GppMaybeIcon, t`Signed by a different address`, theme.palette.warning.main]
    : signature.verified
      ? [VerifiedUserIcon, t`Signature verified`, theme.palette.success.main]
      : [DrawOutlinedIcon, t`Signed, key not verified`, theme.m3.onSurfaceVariant];
  return (
    <Tooltip title={label}>
      <Icon role="img" aria-label={label} data-signer-badge="" sx={{ fontSize: 16, color, verticalAlign: "middle", marginInlineStart: 0.5 }} />
    </Tooltip>
  );
}
