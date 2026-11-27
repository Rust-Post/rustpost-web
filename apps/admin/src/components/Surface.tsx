import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useId, type ReactNode } from "react";

/** A bordered card that groups a table or a section of a page. */
export function Surface({
  children,
  title,
  description,
  actions,
  padded = false,
  tone = "default",
}: {
  children: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  padded?: boolean;
  tone?: "default" | "danger";
}) {
  const c = useTheme().m3;
  const titleId = useId();
  return (
    <Paper
      component="section"
      aria-labelledby={title ? titleId : undefined}
      elevation={0}
      sx={{
        border: `1px solid ${tone === "danger" ? c.error : c.outlineVariant}`,
        borderRadius: "20px",
        backgroundColor: c.surfaceContainerLowest,
        overflow: "hidden",
        mb: 3,
      }}
    >
      {(title || actions) && (
        <Box sx={{ display: "flex", alignItems: "flex-start", flexWrap: "wrap", gap: 1.5, px: { xs: 2, sm: 3 }, pt: 2.5, pb: padded ? 0 : 2 }}>
          <Box sx={{ flex: "1 1 240px", minWidth: 0 }}>
            {title && (
              <Typography id={titleId} variant="h3" component="h2" sx={{ fontSize: 17, color: tone === "danger" ? c.error : undefined }}>
                {title}
              </Typography>
            )}
            {description && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                {description}
              </Typography>
            )}
          </Box>
          {actions && <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", alignItems: "center" }}>{actions}</Box>}
        </Box>
      )}
      <Box sx={padded ? { px: { xs: 2, sm: 3 }, py: 2.5 } : undefined}>{children}</Box>
    </Paper>
  );
}
