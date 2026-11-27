import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Skeleton from "@mui/material/Skeleton";

/** Shown while the session is checked and the shell code loads. */
export function ShellSkeleton() {
  const { t } = useLingui();
  return (
    <Box role="progressbar" aria-label={t`Loading`} sx={{ height: "100%", display: "flex", flexDirection: "column", p: 1, gap: 1 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, px: 1, height: 48 }}>
        <Skeleton variant="rounded" width={28} height={28} />
        <Skeleton variant="text" width={110} />
        <Skeleton variant="rounded" height={40} sx={{ flex: 1, maxWidth: 640, mx: "auto", borderRadius: 999 }} />
      </Box>
      <Box sx={{ flex: 1, display: "flex", gap: 1 }}>
        <Box sx={{ width: 240, display: { xs: "none", md: "flex" }, flexDirection: "column", gap: 1, p: 1 }}>
          {Array.from({ length: 7 }, (_, index) => (
            <Skeleton key={index} variant="rounded" height={36} sx={{ borderRadius: 999 }} />
          ))}
        </Box>
        <Skeleton variant="rounded" sx={{ flex: 1, height: "100%", borderRadius: 4 }} />
      </Box>
    </Box>
  );
}
