import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import { PRODUCT_NAME } from "./brand.ts";
import markUrl from "./mark.svg";

export function Mark({ size = 28 }: { size?: number }) {
  return <Box component="img" src={markUrl} alt="" width={size} height={size} sx={{ display: "block", flexShrink: 0 }} />;
}

/** The name mark: the symbol and the product name. */
export function NameMark({ size = 28, hideText = false }: { size?: number; hideText?: boolean }) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
      <Mark size={size} />
      {!hideText && (
        <Typography
          component="span"
          sx={{ fontWeight: 700, fontSize: size * 0.68, letterSpacing: "-0.02em", color: "text.primary", whiteSpace: "nowrap" }}
        >
          {PRODUCT_NAME}
        </Typography>
      )}
    </Box>
  );
}
