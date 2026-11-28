/** Hides a table cell below a breakpoint (columns that matter less on phones). */
export function hideBelow(breakpoint: "sm" | "md" | "lg") {
  return { display: { xs: "none", [breakpoint]: "table-cell" } };
}

/**
 * For text only screen readers should get, such as the heading of a column
 * of buttons. Sizes are in pixels: a bare `1` would mean 100% in `sx`.
 */
export const visuallyHidden = {
  position: "absolute",
  width: "1px",
  height: "1px",
  m: "-1px",
  p: 0,
  border: 0,
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
} as const;
