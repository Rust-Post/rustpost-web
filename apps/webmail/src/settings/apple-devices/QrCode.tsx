import Box from "@mui/material/Box";
import { useMemo } from "react";
import { encode } from "uqr";

/** The light margin the QR standard asks for, in modules; cameras need it to find the code. */
export const QUIET_ZONE = 4;
/** Medium: about 15% of the code can be unreadable. */
const ERROR_CORRECTION = "M";

/** The dark modules as one SVG path, a run of them per row segment. */
function darkPath(data: readonly (readonly boolean[])[]): string {
  const runs: string[] = [];
  data.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      const start = x;
      while (row[x + 1]) x++;
      const width = x - start + 1;
      const path = `M${start} ${y}h${width}v1h-${width}z`;
      runs.push(path);
    }
  });
  return runs.join("");
}

/** `value` as a QR code: always dark on white, whatever the theme, since not every camera reads the inverse. */
export function QrCode({ value, label, size = 224 }: { value: string; label: string; size?: number }) {
  const { path, modules } = useMemo(() => {
    const code = encode(value, { ecc: ERROR_CORRECTION, border: QUIET_ZONE });
    return { path: darkPath(code.data), modules: code.size };
  }, [value]);
  return (
    <Box
      component="svg"
      role="img"
      aria-label={label}
      viewBox={`0 0 ${modules} ${modules}`}
      sx={{ display: "block", shapeRendering: "crispEdges", width: size, maxWidth: "100%", height: "auto", borderRadius: 1, forcedColorAdjust: "none" }}
    >
      <rect width={modules} height={modules} fill="#fff" />
      <path d={path} fill="#000" />
    </Box>
  );
}
