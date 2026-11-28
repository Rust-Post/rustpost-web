import { useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import HelpOutlineIcon from "@mui/icons-material/HelpOutlineOutlined";
import SearchIcon from "@mui/icons-material/Search";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import InputBase from "@mui/material/InputBase";
import Tooltip from "@mui/material/Tooltip";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { NameMark } from "../brand/Mark.tsx";
import { AccountMenu } from "./AccountMenu.tsx";
import { ModuleMenu } from "./ModuleMenu.tsx";
import { useShell } from "./ShellContext.tsx";

export function TopBar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const { searchText, setSearchText, searchInputRef, searchPlaceholder, openHelp } = useShell();

  return (
    <Box
      component="header"
      sx={{ display: "flex", alignItems: "center", gap: { xs: 1, md: 2 }, height: 56, px: { xs: 1, md: 2 }, flexShrink: 0 }}
    >
      <Box sx={{ width: { md: 296 }, flexShrink: 0, paddingInlineStart: { md: 1 } }}>
        <NameMark size={28} hideText={narrow} />
      </Box>
      <Box
        role="search"
        sx={{
          flex: 1,
          maxWidth: 720,
          display: "flex",
          alignItems: "center",
          height: 44,
          borderRadius: 999,
          backgroundColor: c.surfaceContainerHighest,
          px: 1.5,
          gap: 1,
          transition: "background-color 120ms, box-shadow 120ms",
          "&:focus-within": { backgroundColor: c.surfaceContainerLowest, boxShadow: `0 0 0 2px ${c.primary}` },
        }}
      >
        <SearchIcon sx={{ color: c.onSurfaceVariant }} fontSize="small" />
        <InputBase
          inputRef={searchInputRef}
          value={searchText}
          onChange={(event) => setSearchText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setSearchText("");
              (event.target as HTMLInputElement).blur();
            }
          }}
          placeholder={searchPlaceholder}
          inputProps={{ "aria-label": searchPlaceholder, type: "search", enterKeyHint: "search" }}
          sx={{ flex: 1, fontSize: 15, "& input::-webkit-search-cancel-button": { display: "none" } }}
        />
        {searchText && (
          <IconButton size="small" aria-label={t`Clear search`} onClick={() => setSearchText("")}>
            <CloseIcon fontSize="small" />
          </IconButton>
        )}
      </Box>
      <Box sx={{ flex: { md: 1 } }} />
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
        {!narrow && (
          <Tooltip title={t`Keyboard shortcuts`}>
            <IconButton aria-label={t`Keyboard shortcuts`} onClick={openHelp}>
              <HelpOutlineIcon />
            </IconButton>
          </Tooltip>
        )}
        {narrow && <ModuleMenu />}
        <Tooltip title={t`Settings`}>
          <IconButton aria-label={t`Settings`} onClick={onOpenSettings}>
            <SettingsOutlinedIcon />
          </IconButton>
        </Tooltip>
        <AccountMenu />
      </Box>
    </Box>
  );
}
