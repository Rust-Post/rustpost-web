import { useLingui } from "@lingui/react/macro";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useId } from "react";
import { formatNumber } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import type { CursorPages } from "./useCursorPages.ts";

const PAGE_SIZES = [10, 25, 50, 100];

/** "26–40 of 40", rows per page and previous/next for a cursor list. */
export function Pager<T>({ pages }: { pages: CursorPages<T> }) {
  const { t } = useLingui();
  const { intl } = useLocale();
  const rtl = useTheme().direction === "rtl";
  const sizeId = useId();
  const count = pages.page?.items.length ?? 0;
  const total = pages.page?.total ?? 0;
  const first = formatNumber(count === 0 ? 0 : pages.index * pages.limit + 1, intl);
  const last = formatNumber(pages.index * pages.limit + count, intl);
  const all = formatNumber(total, intl);
  // Arrows point the way pages flow, which flips in right-to-left layouts.
  const Back = rtl ? ChevronRightIcon : ChevronLeftIcon;
  const Forward = rtl ? ChevronLeftIcon : ChevronRightIcon;

  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        justifyContent: "flex-end",
        flexWrap: "wrap",
        gap: { xs: 1, sm: 2 },
        px: 2,
        py: 1,
        borderTop: 1,
        borderColor: "divider",
      }}
    >
      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <Typography id={sizeId} variant="body2" color="text.secondary">
          {t`Rows per page`}
        </Typography>
        <Select
          size="small"
          variant="standard"
          disableUnderline
          value={pages.limit}
          onChange={(event) => pages.setLimit(Number(event.target.value))}
          inputProps={{ "aria-labelledby": sizeId }}
        >
          {PAGE_SIZES.map((size) => (
            <MenuItem key={size} value={size}>
              {formatNumber(size, intl)}
            </MenuItem>
          ))}
        </Select>
      </Box>
      <Typography variant="body2" color="text.secondary" aria-live="polite" sx={{ minWidth: 96, textAlign: "center" }}>
        {t`${first}–${last} of ${all}`}
      </Typography>
      <Box>
        <Tooltip title={t`Previous page`}>
          <span>
            <IconButton aria-label={t`Previous page`} disabled={!pages.hasPrevious || pages.loading} onClick={pages.previous}>
              <Back />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title={t`Next page`}>
          <span>
            <IconButton aria-label={t`Next page`} disabled={!pages.hasNext} onClick={pages.next}>
              <Forward />
            </IconButton>
          </span>
        </Tooltip>
      </Box>
    </Box>
  );
}
