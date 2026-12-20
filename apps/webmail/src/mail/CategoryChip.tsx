import { useLingui } from "@lingui/react/macro";
import type { SvgIconComponent } from "@mui/icons-material";
import AccountBalanceOutlinedIcon from "@mui/icons-material/AccountBalanceOutlined";
import CloseIcon from "@mui/icons-material/Close";
import CodeOutlinedIcon from "@mui/icons-material/CodeOutlined";
import FlightOutlinedIcon from "@mui/icons-material/FlightOutlined";
import LocalOfferOutlinedIcon from "@mui/icons-material/LocalOfferOutlined";
import NotificationImportantOutlinedIcon from "@mui/icons-material/NotificationImportantOutlined";
import PersonOutlineIcon from "@mui/icons-material/PersonOutlined";
import ReceiptLongOutlinedIcon from "@mui/icons-material/ReceiptLongOutlined";
import ShoppingBagOutlinedIcon from "@mui/icons-material/ShoppingBagOutlined";
import WorkOutlineIcon from "@mui/icons-material/WorkOutlined";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import { useTheme, type Theme } from "@mui/material/styles";
import type { Category, CategoryId, CategoryTone } from "./categories.ts";

const ICONS: Record<CategoryId, SvgIconComponent> = {
  finance: AccountBalanceOutlinedIcon,
  shopping: ShoppingBagOutlinedIcon,
  personal: PersonOutlineIcon,
  work: WorkOutlineIcon,
  development: CodeOutlinedIcon,
  promotions: LocalOfferOutlinedIcon,
  travel: FlightOutlinedIcon,
  invoices: ReceiptLongOutlinedIcon,
  actionrequired: NotificationImportantOutlinedIcon,
};

/** Background and text of a chip: a container colour and the colour made to be read on it, in light and dark alike. */
function toneColors(theme: Theme, tone: CategoryTone): [string, string] {
  const c = theme.m3;
  if ("avatar" in tone) return theme.avatars[tone.avatar % theme.avatars.length] ?? [c.secondaryContainer, c.onSecondaryContainer];
  switch (tone.role) {
    case "primary":
      return [c.primaryContainer, c.onPrimaryContainer];
    case "secondary":
      return [c.secondaryContainer, c.onSecondaryContainer];
    case "tertiary":
      return [c.tertiaryContainer, c.onTertiaryContainer];
    case "error":
      return [c.errorContainer, c.onErrorContainer];
  }
}

/**
 * A category as a small chip with its icon. With `onRemove` it has a button
 * that takes the category off the message; without, it is decoration (the
 * list row says its categories in its own label).
 */
export function CategoryChip({ category, onRemove, size = "small" }: { category: Category; onRemove?: () => void; size?: "small" | "medium" }) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const [background, color] = toneColors(theme, category.tone);
  const Icon = ICONS[category.id];
  const name = i18n._(category.label);
  const small = size === "small";
  return (
    <Box
      component="span"
      data-category={category.id}
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: 0.375,
        flexShrink: 0,
        height: small ? 18 : 24,
        paddingInlineStart: small ? 0.5 : 0.75,
        paddingInlineEnd: onRemove ? 0.25 : small ? 0.75 : 1,
        borderRadius: small ? 1 : 1.5,
        backgroundColor: background,
        color,
        fontSize: small ? 11 : 12.5,
        fontWeight: 600,
        lineHeight: 1,
        whiteSpace: "nowrap",
        verticalAlign: "middle",
      }}
    >
      <Icon aria-hidden sx={{ fontSize: small ? 13 : 16 }} />
      <span>{name}</span>
      {onRemove && (
        <IconButton
          size="small"
          aria-label={t`Remove category ${name}`}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          // At least 24 by 24 pixels to hit (WCAG 2.5.8), within the chip's height.
          sx={{ width: 24, height: 24, minWidth: 24, p: 0, my: small ? -0.375 : 0, color: "inherit", "&:focus-visible": { outline: `2px solid ${color}` } }}
        >
          <CloseIcon sx={{ fontSize: small ? 12 : 15 }} />
        </IconButton>
      )}
    </Box>
  );
}
