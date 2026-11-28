import HelpOutlineIcon from "@mui/icons-material/HelpOutlined";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import NotificationsNoneIcon from "@mui/icons-material/NotificationsNone";
import RepeatIcon from "@mui/icons-material/Repeat";
import Box from "@mui/material/Box";
import ButtonBase, { type ButtonBaseProps } from "@mui/material/ButtonBase";
import { alpha, useTheme } from "@mui/material/styles";
import { forwardRef, type ReactNode } from "react";
import { eventTones, hatchPattern } from "./colors.ts";
import { eventTitle } from "./labels.ts";
import type { ViewEvent } from "./model.ts";
import { STRUCK, blockSx } from "./styles.ts";

export type BlockVariant = "block" | "bar" | "chip" | "row";

/** How an event is painted: fill and pattern carry status together with text and icons. */
export function useEventLook(view: ViewEvent, variant: BlockVariant) {
  const theme = useTheme();
  const c = theme.m3;
  const dark = theme.palette.mode === "dark";
  const tones = eventTones(view.calendar.color, dark);
  const tentative = view.event.status === "tentative" || view.myStatus === "needs-action" || view.myStatus === "tentative";
  const struck = view.event.status === "cancelled" || view.myStatus === "declined";
  const free = view.event.freeBusyStatus === "free";
  if (variant === "chip") {
    return { tones, tentative, struck, free, sx: { color: c.onSurface, backgroundColor: "transparent", "&:hover": { backgroundColor: alpha(c.onSurface, 0.08) } } };
  }
  const outlined = free || view.myStatus === "declined";
  return {
    tones,
    tentative,
    struck,
    free,
    sx: {
      background: outlined ? c.surface : tentative ? hatchPattern(tones.fill, 6, tones.hatch) : tones.fill,
      color: outlined ? c.onSurface : tones.onFill,
      border: `1px ${tentative ? "dashed" : "solid"} ${outlined || tentative ? tones.accent : "transparent"}`,
      borderInlineStart: `4px solid ${tones.accent}`,
      boxShadow: `0 0 0 1px ${c.surface}`,
    },
  };
}

interface Props extends Omit<ButtonBaseProps, "children"> {
  view: ViewEvent;
  variant: BlockVariant;
  /** The full accessible name. */
  label: string;
  /** Time text shown in the block ("10:00 – 11:00"). */
  time?: string;
  /** Height in px (blocks), to decide what fits. */
  height?: number;
  continuesBefore?: boolean;
  continuesAfter?: boolean;
  /** Resize handles (time grid blocks the user may change). */
  resizable?: boolean;
  ghost?: boolean;
  children?: ReactNode;
}

/** One event as a button, in any view. Its name is complete without sight. */
export const EventBlock = forwardRef<HTMLButtonElement, Props>(function EventBlock(
  { view, variant, label, time, height = 48, continuesBefore, continuesAfter, resizable, ghost, sx, children, ...rest },
  ref,
) {
  const theme = useTheme();
  const c = theme.m3;
  const look = useEventLook(view, variant);
  const title = eventTitle(view);
  const icons = (
    <>
      {look.tentative && <HelpOutlineIcon sx={{ fontSize: 13, flexShrink: 0 }} />}
      {view.isHidden || view.event.privacy === "private" ? <LockOutlinedIcon sx={{ fontSize: 13, flexShrink: 0 }} /> : null}
      {view.isRecurring && <RepeatIcon sx={{ fontSize: 13, flexShrink: 0 }} />}
      {view.event.alerts && Object.keys(view.event.alerts).length > 0 && <NotificationsNoneIcon sx={{ fontSize: 13, flexShrink: 0 }} />}
    </>
  );
  const strike = look.struck ? STRUCK : {};
  const common = blockSx(c.primary, ghost);

  if (variant === "chip") {
    return (
      <ButtonBase ref={ref} aria-label={label} data-event-key={view.key} sx={[{ ...common, ...look.sx, alignItems: "center", gap: 0.5, px: 0.5, height: 20, width: "100%" }, ...(Array.isArray(sx) ? sx : [sx])]} {...rest}>
        <Box
          component="span"
          aria-hidden
          sx={{ width: 8, height: 8, borderRadius: 999, flexShrink: 0, backgroundColor: look.tentative || look.free ? "transparent" : look.tones.accent, border: `2px solid ${look.tones.accent}` }}
        />
        {time && (
          <Box component="span" sx={{ flexShrink: 0, color: c.onSurfaceVariant, ...strike }}>
            {time}
          </Box>
        )}
        <Box component="span" sx={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, ...strike }} dir="auto">
          {title}
        </Box>
        {icons}
      </ButtonBase>
    );
  }

  if (variant === "bar" || variant === "row") {
    return (
      <ButtonBase
        ref={ref}
        aria-label={label}
        data-event-key={view.key}
        sx={[
          {
            ...common,
            ...look.sx,
            alignItems: "center",
            gap: 0.5,
            px: 0.75,
            height: variant === "row" ? 44 : 20,
            width: "100%",
            ...(continuesBefore ? { borderStartStartRadius: 0, borderEndStartRadius: 0 } : {}),
            ...(continuesAfter ? { borderStartEndRadius: 0, borderEndEndRadius: 0 } : {}),
          },
          ...(Array.isArray(sx) ? sx : [sx]),
        ]}
        {...rest}
      >
        {time && variant === "row" && (
          <Box component="span" sx={{ flexShrink: 0, minWidth: 88, fontVariantNumeric: "tabular-nums", ...strike }}>
            {time}
          </Box>
        )}
        <Box component="span" sx={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, fontSize: variant === "row" ? 14 : 12, ...strike }} dir="auto">
          {title}
        </Box>
        {icons}
        {children}
      </ButtonBase>
    );
  }

  const roomy = height >= 40;
  return (
    <ButtonBase
      ref={ref}
      aria-label={label}
      data-event-key={view.key}
      sx={[{ ...common, ...look.sx, flexDirection: roomy ? "column" : "row", alignItems: roomy ? "stretch" : "center", gap: roomy ? 0 : 0.5, px: 0.5, py: roomy ? 0.25 : 0, height }, ...(Array.isArray(sx) ? sx : [sx])]}
      {...rest}
    >
      <Box component="span" sx={{ display: "flex", alignItems: "center", gap: 0.25, minWidth: 0, flex: roomy ? "none" : "0 1 auto", maxWidth: roomy || height < 26 ? undefined : "75%" }}>
        <Box component="span" sx={{ fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: roomy && height > 56 ? "normal" : "nowrap", flex: 1, minWidth: 0, ...strike }} dir="auto">
          {title}
        </Box>
        {roomy && icons}
      </Box>
      {time && height >= 26 && (
        <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", opacity: 0.9, ...strike, flex: roomy ? "none" : "1 1 0", minWidth: 0 }}>
          {time}
        </Box>
      )}
      {!roomy && icons}
      {roomy && height > 64 && !view.isHidden && view.event.locations && (
        <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", opacity: 0.9 }} dir="auto">
          {Object.values(view.event.locations)[0]?.name}
        </Box>
      )}
      {resizable && (
        <>
          {!continuesBefore && <Box component="span" data-handle="start" aria-hidden sx={{ position: "absolute", insetInline: 0, top: 0, height: 6, cursor: "ns-resize" }} />}
          {!continuesAfter && <Box component="span" data-handle="end" aria-hidden sx={{ position: "absolute", insetInline: 0, bottom: 0, height: 6, cursor: "ns-resize" }} />}
        </>
      )}
      {children}
    </ButtonBase>
  );
});
