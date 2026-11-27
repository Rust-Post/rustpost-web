import { useLingui } from "@lingui/react/macro";
import Button, { type ButtonProps } from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import type { ReactNode } from "react";

/**
 * A command that is visible but not available yet. It stays focusable (with
 * aria-disabled) so keyboard users can reach the tooltip that explains why.
 */
export function ComingSoonButton({
  label,
  icon,
  iconOnly,
  variant = "text",
  sx,
}: {
  label: string;
  icon: ReactNode;
  iconOnly?: boolean;
  variant?: ButtonProps["variant"];
  sx?: ButtonProps["sx"];
}) {
  const { t } = useLingui();
  const title = t`${label}: coming soon`;
  return (
    <Tooltip title={title}>
      {iconOnly ? (
        <IconButton
          aria-label={label}
          aria-disabled="true"
          aria-description={t`Coming soon`}
          disableRipple
          sx={{ color: "text.disabled", cursor: "default", "&:hover": { backgroundColor: "transparent" } }}
        >
          {icon}
        </IconButton>
      ) : (
        <Button
          variant={variant}
          startIcon={icon}
          aria-disabled="true"
          aria-description={t`Coming soon`}
          disableRipple
          sx={[
            { color: "text.disabled", cursor: "default", "&:hover": { backgroundColor: "transparent" } },
            ...(Array.isArray(sx) ? sx : sx ? [sx] : []),
          ]}
        >
          {label}
        </Button>
      )}
    </Tooltip>
  );
}
