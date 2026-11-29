import { useLingui } from "@lingui/react/macro";
import ArrowDownwardIcon from "@mui/icons-material/ArrowDownward";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import ContentCopyOutlinedIcon from "@mui/icons-material/ContentCopyOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import DragIndicatorIcon from "@mui/icons-material/DragIndicator";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import PlayArrowOutlinedIcon from "@mui/icons-material/PlayArrowOutlined";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Switch from "@mui/material/Switch";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import type { Rule } from "./sieve.ts";

export interface RuleListProps {
  rules: Rule[];
  summary: (rule: Rule) => string;
  saving: readonly string[];
  readOnly: boolean;
  /** Phones: no drag (the menu has Move up and Move down). */
  narrow: boolean;
  onToggle: (rule: Rule) => void;
  onEdit: (rule: Rule) => void;
  onDuplicate: (rule: Rule) => void;
  onRun: (rule: Rule) => void;
  onMove: (rule: Rule, to: number) => void;
  onDelete: (rule: Rule) => void;
}

const RULE_DRAG_TYPE = "application/x-rustpost-rule";

/**
 * The rules in order (sieve.md 7.2, 7.8, 7.9): a list with a roving
 * tabindex. Arrows move focus, Alt+Arrows move the rule, Space toggles,
 * Enter edits, Delete deletes, Shift+F10 opens the menu.
 */
export function RuleList({ rules, summary, saving, readOnly, narrow, onToggle, onEdit, onDuplicate, onRun, onMove, onDelete }: RuleListProps) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ rule: Rule; anchor: HTMLElement } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const rows = useRef(new Map<string, HTMLElement>());
  const activeId = rules.some((rule) => rule.id === focusedId) ? focusedId : (rules[0]?.id ?? null);

  /** Focus moves after the render: a moved row loses focus when React reorders the DOM. */
  const pendingFocus = useRef<string | null>(null);
  const focusRow = (id: string | undefined) => {
    if (!id) return;
    setFocusedId(id);
    pendingFocus.current = id;
    rows.current.get(id)?.focus();
  };
  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    const element = rows.current.get(id);
    if (element && document.activeElement !== element && !document.querySelector("[role=dialog] [role=menu]")) element.focus();
    if (element) pendingFocus.current = null;
  }, [rules]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, rule: Rule, index: number) => {
    if (event.target !== event.currentTarget) return;
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && event.altKey) {
      event.preventDefault();
      if (readOnly) return;
      const to = index + (event.key === "ArrowUp" ? -1 : 1);
      if (to < 0 || to >= rules.length) return;
      onMove(rule, to);
      focusRow(rule.id);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      focusRow(rules[index + (event.key === "ArrowUp" ? -1 : 1)]?.id);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      focusRow((event.key === "Home" ? rules[0] : rules.at(-1))?.id);
    } else if (event.key === " ") {
      event.preventDefault();
      if (!readOnly) onToggle(rule);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (!readOnly) onEdit(rule);
    } else if (event.key === "Delete") {
      event.preventDefault();
      if (!readOnly) onDelete(rule);
    } else if ((event.key === "F10" && event.shiftKey) || event.key === "ContextMenu") {
      event.preventDefault();
      setMenu({ rule, anchor: event.currentTarget });
    }
  };

  const onDragStart = (event: DragEvent, rule: Rule) => {
    setDragging(rule.id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(RULE_DRAG_TYPE, rule.id);
    event.dataTransfer.setData("text/plain", rule.name);
  };

  const onDragOver = (event: DragEvent, index: number) => {
    if (!dragging || !event.dataTransfer.types.includes(RULE_DRAG_TYPE)) return;
    event.preventDefault();
    const box = event.currentTarget.getBoundingClientRect();
    setDropIndex(event.clientY > box.top + box.height / 2 ? index + 1 : index);
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    const from = rules.findIndex((rule) => rule.id === dragging);
    if (from >= 0 && dropIndex !== null) {
      const to = dropIndex > from ? dropIndex - 1 : dropIndex;
      if (to !== from) onMove(rules[from]!, to);
    }
    setDragging(null);
    setDropIndex(null);
  };

  const menuRule = menu?.rule;
  const menuIndex = menuRule ? rules.findIndex((rule) => rule.id === menuRule.id) : -1;
  const act = (action: (rule: Rule) => void) => () => {
    const rule = menu?.rule;
    setMenu(null);
    if (rule) action(rule);
  };

  return (
    <>
      <Box component="ul" role="list" aria-label={t`Rules`} sx={{ listStyle: "none", m: 0, p: 0, display: "flex", flexDirection: "column", gap: 1 }} onDragLeave={() => setDropIndex(null)}>
        {rules.map((rule, index) => {
          const position = index + 1;
          const total = rules.length;
          const text = summary(rule);
          const state = rule.enabled ? t`on` : t`off`;
          const isSaving = saving.includes(rule.id);
          return (
            <Box
              component="li"
              key={rule.id}
              ref={(element: HTMLElement | null) => {
                if (element) rows.current.set(rule.id, element);
                else rows.current.delete(rule.id);
              }}
              tabIndex={rule.id === activeId ? 0 : -1}
              aria-label={t`${rule.name}: ${text}, ${state}, position ${position} of ${total}`}
              aria-busy={isSaving || undefined}
              onFocus={(event) => event.target === event.currentTarget && setFocusedId(rule.id)}
              onKeyDown={(event) => onKeyDown(event, rule, index)}
              onDoubleClick={() => !readOnly && onEdit(rule)}
              onDragOver={(event) => onDragOver(event, index)}
              onDrop={onDrop}
              data-rule-id={rule.id}
              sx={{
                position: "relative",
                display: "flex",
                alignItems: "center",
                gap: 1,
                minHeight: 64,
                px: 1,
                py: 1,
                borderRadius: 3,
                border: `1px solid ${c.outlineVariant}`,
                backgroundColor: dragging === rule.id ? c.surfaceContainerHigh : c.surface,
                outline: "none",
                "&:focus-visible": { boxShadow: `0 0 0 2px ${c.primary}` },
                "&::before":
                  dropIndex === index || (dropIndex === total && index === total - 1)
                    ? { content: '""', position: "absolute", insetInline: 8, [dropIndex === index ? "top" : "bottom"]: -5, height: 3, borderRadius: 2, backgroundColor: c.primary }
                    : undefined,
              }}
            >
              {!narrow && (
                <Box
                  draggable={!readOnly}
                  onDragStart={(event) => onDragStart(event, rule)}
                  onDragEnd={() => {
                    setDragging(null);
                    setDropIndex(null);
                  }}
                  aria-label={t`Reorder rule ${rule.name}`}
                  role="img"
                  sx={{ display: "grid", placeItems: "center", width: 24, minHeight: 44, cursor: readOnly ? "default" : "grab", color: c.onSurfaceVariant }}
                >
                  <DragIndicatorIcon fontSize="small" />
                </Box>
              )}
              <Switch
                checked={rule.enabled}
                disabled={readOnly || isSaving}
                onChange={() => onToggle(rule)}
                slotProps={{ input: { "aria-label": rule.enabled ? t`Turn off rule ${rule.name}` : t`Turn on rule ${rule.name}`, tabIndex: -1 } }}
              />
              <Box sx={{ flex: 1, minWidth: 0, opacity: rule.enabled ? 1 : 0.62 }}>
                <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                  <Typography sx={{ fontWeight: 700 }} noWrap dir="auto">
                    {rule.name}
                  </Typography>
                  {!rule.enabled && <Chip size="small" label={t({ message: "Off", context: "rule state" })} variant="outlined" />}
                  {rule.stop && <Chip size="small" label={t`Stops`} sx={{ backgroundColor: alpha(c.tertiary, 0.12), color: c.onSurface }} />}
                </Box>
                <Typography variant="body2" color="text.secondary" sx={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                  {text}
                </Typography>
              </Box>
              {isSaving && <CircularProgress size={18} aria-label={t`Saving`} />}
              <IconButton
                aria-label={t`Options for rule ${rule.name}`}
                aria-haspopup="menu"
                tabIndex={-1}
                onClick={(event) => setMenu({ rule, anchor: event.currentTarget })}
              >
                <MoreVertIcon />
              </IconButton>
            </Box>
          );
        })}
      </Box>
      <Menu
        open={menu !== null}
        anchorEl={menu?.anchor}
        onClose={() => {
          const id = menu?.rule.id;
          setMenu(null);
          if (id) focusRow(id);
        }}
        slotProps={{ list: { "aria-label": menuRule ? t`Options for rule ${menuRule.name}` : undefined } }}
      >
        <MenuItem onClick={act(onEdit)} disabled={readOnly}>
          <ListItemIcon>
            <EditOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t`Edit`}</ListItemText>
        </MenuItem>
        <MenuItem onClick={act(onDuplicate)} disabled={readOnly}>
          <ListItemIcon>
            <ContentCopyOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t`Duplicate`}</ListItemText>
        </MenuItem>
        <MenuItem onClick={act(onRun)} disabled={readOnly}>
          <ListItemIcon>
            <PlayArrowOutlinedIcon fontSize="small" sx={theme.direction === "rtl" ? { transform: "scaleX(-1)" } : undefined} />
          </ListItemIcon>
          <ListItemText>{t`Run on a folder…`}</ListItemText>
        </MenuItem>
        <Divider />
        <MenuItem onClick={act((rule) => onMove(rule, menuIndex - 1))} disabled={readOnly || menuIndex <= 0}>
          <ListItemIcon>
            <ArrowUpwardIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t`Move up`}</ListItemText>
        </MenuItem>
        <MenuItem onClick={act((rule) => onMove(rule, menuIndex + 1))} disabled={readOnly || menuIndex < 0 || menuIndex >= rules.length - 1}>
          <ListItemIcon>
            <ArrowDownwardIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t`Move down`}</ListItemText>
        </MenuItem>
        <Divider />
        <MenuItem onClick={act(onDelete)} disabled={readOnly} sx={{ color: "error.main" }}>
          <ListItemIcon sx={{ color: "error.main" }}>
            <DeleteOutlineIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t`Delete`}</ListItemText>
        </MenuItem>
      </Menu>
    </>
  );
}
