import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import { useTheme } from "@mui/material/styles";
import { useRef, type KeyboardEvent, type PointerEvent } from "react";

/**
 * A draggable, keyboard-operable divider (ARIA window splitter). `value` is the
 * size of the pane before it; in right-to-left layouts dragging is mirrored.
 */
export function Splitter({
  value,
  min,
  max,
  onChange,
  orientation = "vertical",
  label,
  line = false,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  orientation?: "vertical" | "horizontal";
  label: string;
  /** Draw a hairline at rest (between panes that share a surface). */
  line?: boolean;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const start = useRef<{ pointer: number; value: number } | null>(null);
  const vertical = orientation === "vertical";
  const sign = vertical && theme.direction === "rtl" ? -1 : 1;
  const clamp = (next: number) => Math.round(Math.min(max, Math.max(min, next)));

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    start.current = { pointer: vertical ? event.clientX : event.clientY, value };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    const delta = (vertical ? event.clientX : event.clientY) - start.current.pointer;
    onChange(clamp(start.current.value + sign * delta));
  };
  const onPointerUp = () => {
    start.current = null;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16;
    const rtl = theme.direction === "rtl";
    const right = event.key === "ArrowRight";
    const left = event.key === "ArrowLeft";
    const grow = vertical ? (rtl ? left : right) : event.key === "ArrowDown";
    const shrink = vertical ? (rtl ? right : left) : event.key === "ArrowUp";
    if (grow) onChange(clamp(value + step));
    else if (shrink) onChange(clamp(value - step));
    else if (event.key === "Home") onChange(min);
    else if (event.key === "End") onChange(max);
    else return;
    event.preventDefault();
  };

  return (
    <Box
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={orientation}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-description={t`Use the arrow keys to resize`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      sx={{
        flexShrink: 0,
        position: "relative",
        zIndex: 1,
        touchAction: "none",
        ...(vertical
          ? { width: "8px", marginInline: "-4px", cursor: "col-resize" }
          : { height: "8px", marginBlock: "-4px", cursor: "row-resize" }),
        "&::after": {
          content: '""',
          position: "absolute",
          ...(vertical ? { insetBlock: 0, insetInlineStart: "3.5px", width: "1px" } : { insetInline: 0, insetBlockStart: "3.5px", height: "1px" }),
          backgroundColor: line ? "divider" : "transparent",
          transition: "background-color 120ms",
        },
        "&:hover::after, &:focus-visible::after": {
          backgroundColor: "primary.main",
          ...(vertical ? { width: "3px", insetInlineStart: "2.5px" } : { height: "3px", insetBlockStart: "2.5px" }),
        },
        "&:focus-visible": { outline: "none" },
      }}
    />
  );
}
