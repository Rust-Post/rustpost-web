/** Shared styles of the calendar's views (identifiers and CSS, not text). */

export const STRUCK = { textDecoration: "line-through" } as const;

export const VISUALLY_HIDDEN = { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" } as const;

/** What every event button shares: layout, clipping and the focus ring. */
export function blockSx(focus: string, ghost?: boolean) {
  return {
    display: "flex",
    textAlign: "start",
    overflow: "hidden",
    borderRadius: 1,
    fontSize: 12,
    lineHeight: 1.25,
    minWidth: 0,
    opacity: ghost ? 0.85 : 1,
    "&.Mui-focusVisible, &:focus-visible": { outline: `2px solid ${focus}`, outlineOffset: 1, zIndex: 3 },
  } as const;
}
