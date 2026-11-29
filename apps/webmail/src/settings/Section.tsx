import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import type { ReactNode } from "react";

/** A titled group of controls on a settings page. */
export function Section({ title, id, children, description }: { title: ReactNode; id: string; children: ReactNode; description?: ReactNode }) {
  return (
    <Box component="section" aria-labelledby={id} sx={{ mb: 3.5 }}>
      <Typography id={id} variant="subtitle2" component="h4" sx={{ mb: description ? 0.5 : 1.25, color: "text.secondary" }}>
        {title}
      </Typography>
      {description && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.25 }}>
          {description}
        </Typography>
      )}
      {children}
    </Box>
  );
}
