import { useLingui } from "@lingui/react/macro";
import VisibilityOffOutlinedIcon from "@mui/icons-material/VisibilityOffOutlined";
import Avatar from "@mui/material/Avatar";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import LinearProgress from "@mui/material/LinearProgress";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { User } from "../api/types.ts";
import { formatBytes } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";

function hash(text: string): number {
  let value = 0;
  for (const char of text) value = (value * 31 + char.charCodeAt(0)) >>> 0;
  return value;
}

export function UserAvatar({ user, size = 36 }: { user: Pick<User, "address" | "displayName" | "disabled">; size?: number }) {
  const theme = useTheme();
  const [bg, fg] = theme.avatars[hash(user.address) % theme.avatars.length] ?? [theme.m3.primary, theme.m3.onPrimary];
  const words = (user.displayName.trim() || user.address).split(/[\s@._-]+/).filter(Boolean);
  const letters = (words.length > 1 ? `${words[0]![0]}${words[1]![0]}` : (words[0] ?? "?").slice(0, 2)).toLocaleUpperCase();
  return (
    <Avatar
      aria-hidden
      sx={{ width: size, height: size, fontSize: size * 0.4, fontWeight: 700, bgcolor: bg, color: fg, opacity: user.disabled ? 0.5 : 1 }}
    >
      {letters}
    </Avatar>
  );
}

export function StatusChip({ disabled }: { disabled: boolean }) {
  const { t } = useLingui();
  const c = useTheme().m3;
  return disabled ? (
    <Chip size="small" label={t`Disabled`} sx={{ backgroundColor: c.errorContainer, color: c.onErrorContainer, fontWeight: 600 }} />
  ) : (
    <Chip size="small" label={t`Active`} variant="outlined" sx={{ fontWeight: 600 }} />
  );
}

/** The user is left out of the directory (global address list). */
export function HiddenChip() {
  const { t } = useLingui();
  return <Chip size="small" variant="outlined" icon={<VisibilityOffOutlinedIcon />} label={t`Hidden from directory`} sx={{ fontWeight: 600 }} />;
}

/** Used storage, against the quota when there is one. */
export function UsageBar({ used, quota, compact = false }: { used: number; quota: number | null; compact?: boolean }) {
  const { t } = useLingui();
  const { intl } = useLocale();
  const c = useTheme().m3;
  const usedText = formatBytes(used, intl);
  const ratio = quota ? Math.min(1, used / Math.max(quota, 1)) : 0;
  const percent = new Intl.NumberFormat(intl, { style: "percent", maximumFractionDigits: 0 }).format(ratio);
  const quotaText = quota === null ? null : formatBytes(quota, intl);
  const label = quotaText ? t`${usedText} of ${quotaText} used (${percent})` : t`${usedText} used, no quota`;
  const color = ratio >= 0.9 ? c.error : ratio >= 0.75 ? "#b26a00" : c.primary;

  return (
    <Box sx={{ minWidth: compact ? 120 : undefined }}>
      {compact ? (
        <Typography variant="body2" sx={{ whiteSpace: "nowrap" }}>
          {quotaText ? t`${usedText} / ${quotaText}` : usedText}
        </Typography>
      ) : (
        <Typography sx={{ mb: 1 }}>{label}</Typography>
      )}
      {quota !== null && (
        <LinearProgress
          variant="determinate"
          value={ratio * 100}
          aria-label={label}
          sx={{ mt: compact ? 0.5 : 0, height: compact ? 4 : 8, "& .MuiLinearProgress-bar": { backgroundColor: color } }}
        />
      )}
    </Box>
  );
}
