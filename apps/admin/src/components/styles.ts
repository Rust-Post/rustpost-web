/** Hides a table cell below a breakpoint (columns that matter less on phones). */
export function hideBelow(breakpoint: "sm" | "md" | "lg") {
  return { display: { xs: "none", [breakpoint]: "table-cell" } };
}
