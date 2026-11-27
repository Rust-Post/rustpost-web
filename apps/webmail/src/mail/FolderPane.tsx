import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import Box from "@mui/material/Box";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import type { Mailbox } from "@rustmail/jmap-client";
import { useRef, type KeyboardEvent } from "react";
import { useSession } from "../auth/session.tsx";
import { intlLocale, useLocale } from "../i18n/i18n.tsx";
import { ComingSoonButton } from "../shell/ComingSoon.tsx";
import { folderBadge, folderIcon } from "./folders.tsx";
import { formatCount } from "./format.ts";
import type { LoadStatus } from "./store.ts";

export function FolderPane({
  mailboxes,
  status,
  selectedId,
  folderName,
  onSelect,
}: {
  mailboxes: Mailbox[];
  status: LoadStatus;
  selectedId: string | null;
  folderName: (mailbox: Mailbox) => string;
  onSelect: (id: string) => void;
}) {
  const { t } = useLingui();
  const { me } = useSession();
  const { locale } = useLocale();
  const c = useTheme().m3;
  const compact = useTheme().density === "compact";
  const tree = useRef<HTMLUListElement>(null);

  // Roving focus: only the selected folder is in the tab order.
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const items = [...(tree.current?.querySelectorAll<HTMLElement>("[role=treeitem]") ?? [])];
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (event.key === "ArrowDown") next = Math.min(items.length - 1, current + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, current - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else if (event.key === "Enter" || event.key === " ") {
      const id = items[current]?.dataset.mailboxId;
      if (id) {
        event.preventDefault();
        onSelect(id);
      }
      return;
    } else return;
    event.preventDefault();
    items[next]?.focus();
  };

  return (
    <Box component="nav" aria-label={t`Folders`} sx={{ height: "100%", display: "flex", flexDirection: "column", minWidth: 0 }}>
      <Box sx={{ px: 1.5, pt: 0.5, pb: 1.5 }}>
        <ComingSoonButton
          label={t`New message`}
          icon={<EditOutlinedIcon />}
          variant="contained"
          sx={{
            height: 48,
            px: 2.5,
            borderRadius: 4,
            justifyContent: "flex-start",
            backgroundColor: `${c.primaryContainer} !important`,
            color: `${alpha(c.onPrimaryContainer, 0.6)} !important`,
            boxShadow: "none",
          }}
        />
      </Box>
      <Typography variant="caption" component="h2" dir="ltr" noWrap sx={{ px: 3, pb: 0.75, fontWeight: 700, color: c.onSurfaceVariant, textAlign: "start" }}>
        {me.username}
      </Typography>
      {status === "loading" ? (
        <Box sx={{ px: 1.5 }} role="status" aria-label={t`Loading folders`}>
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} variant="rounded" height={compact ? 32 : 40} sx={{ borderRadius: 999, mb: 0.5 }} />
          ))}
        </Box>
      ) : (
        <Box
          component="ul"
          role="tree"
          aria-label={t`Folders`}
          ref={tree}
          onKeyDown={onKeyDown}
          sx={{ listStyle: "none", m: 0, px: 1.5, pb: 2, overflowY: "auto", flex: 1 }}
        >
          {mailboxes.map((mailbox) => {
            const selected = mailbox.id === selectedId;
            const Icon = folderIcon(mailbox);
            const badge = folderBadge(mailbox);
            const name = folderName(mailbox);
            const unreadText =
              mailbox.role === "drafts"
                ? plural(badge, { one: "# draft", other: "# drafts" })
                : plural(badge, { one: "# unread message", other: "# unread messages" });
            return (
              <Box
                component="li"
                key={mailbox.id}
                role="treeitem"
                aria-level={1}
                aria-selected={selected}
                aria-label={badge > 0 ? `${name}, ${unreadText}` : name}
                data-mailbox-id={mailbox.id}
                tabIndex={selected ? 0 : -1}
                onClick={() => onSelect(mailbox.id)}
                sx={{
                  display: "flex",
                  alignItems: "center",
                  gap: 1.5,
                  height: compact ? 34 : 40,
                  px: 2,
                  mb: 0.25,
                  borderRadius: 999,
                  cursor: "pointer",
                  backgroundColor: selected ? c.secondaryContainer : "transparent",
                  color: selected ? c.onSecondaryContainer : c.onSurfaceVariant,
                  "&:hover": { backgroundColor: selected ? c.secondaryContainer : alpha(c.onSurface, 0.08) },
                  "&:focus-visible": { outline: `2px solid ${c.primary}`, outlineOffset: -2 },
                }}
              >
                <Icon fontSize="small" sx={{ flexShrink: 0 }} />
                <Typography noWrap sx={{ flex: 1, fontSize: 14, fontWeight: selected || (badge > 0 && mailbox.role !== "drafts") ? 700 : 500, color: selected ? "inherit" : c.onSurface }}>
                  {name}
                </Typography>
                {badge > 0 && (
                  <Typography component="span" aria-hidden sx={{ fontSize: 12, fontWeight: 700, color: mailbox.role === "drafts" ? c.onSurfaceVariant : selected ? "inherit" : c.primary }}>
                    {formatCount(badge, intlLocale(locale))}
                  </Typography>
                )}
              </Box>
            );
          })}
        </Box>
      )}
      <Typography variant="caption" color="text.secondary" sx={{ px: 3, py: 1.5, display: { xs: "none", md: "block" } }}>
        <Trans>Folder management is coming soon.</Trans>
      </Typography>
    </Box>
  );
}
