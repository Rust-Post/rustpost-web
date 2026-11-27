import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Skeleton from "@mui/material/Skeleton";

/** Shown while the session is checked and the shell code loads. */
export function Loading() {
  const { t } = useLingui();
  return (
    <Box role="progressbar" aria-label={t`Loading`} sx={{ height: "100%", display: "flex", flexDirection: "column", p: 1, gap: 1 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, px: 1, height: 56 }}>
        <Skeleton variant="rounded" width={28} height={28} />
        <Skeleton variant="text" width={160} />
        <Box sx={{ flex: 1 }} />
        <Skeleton variant="circular" width={32} height={32} />
      </Box>
      <Box sx={{ flex: 1, display: "flex", gap: 1 }}>
        <Box sx={{ width: 256, display: { xs: "none", md: "flex" }, flexDirection: "column", gap: 1, p: 1 }}>
          {Array.from({ length: 5 }, (_, index) => (
            <Skeleton key={index} variant="rounded" height={44} sx={{ borderRadius: 999 }} />
          ))}
        </Box>
        <Skeleton variant="rounded" sx={{ flex: 1, height: "100%", borderRadius: 4 }} />
      </Box>
    </Box>
  );
}

/** A placeholder for a page's content while it loads. */
export function PageLoading() {
  const { t } = useLingui();
  return (
    <Box role="progressbar" aria-label={t`Loading`} sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
      <Skeleton variant="text" width="40%" height={40} />
      <Skeleton variant="rounded" height={56} />
      {Array.from({ length: 6 }, (_, index) => (
        <Skeleton key={index} variant="rounded" height={44} />
      ))}
    </Box>
  );
}
