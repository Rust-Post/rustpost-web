import { Trans, useLingui } from "@lingui/react/macro";
import FlagIcon from "@mui/icons-material/Flag";
import MailOutlineIcon from "@mui/icons-material/MailOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Skeleton from "@mui/material/Skeleton";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { EmailAddress, EmailBodyPart } from "@rustmail/jmap-client";
import { Fragment, useCallback, useEffect, useState } from "react";
import { intlLocale, useLocale } from "../i18n/i18n.tsx";
import { Mark } from "../brand/Mark.tsx";
import { Attachments } from "./Attachments.tsx";
import { displayName, fullDate } from "./format.ts";
import { MessageBody } from "./MessageBody.tsx";
import { stripCid } from "../sanitize/css.ts";
import { SenderAvatar } from "./SenderAvatar.tsx";
import { useMailState, type MailStore } from "./store.ts";

function AddressList({ label, addresses }: { label: string; addresses: EmailAddress[] | null }) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  if (!addresses || addresses.length === 0) return null;
  const shown = expanded ? addresses : addresses.slice(0, 3);
  const hidden = addresses.length - shown.length;
  return (
    <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
      <Box component="span" sx={{ fontWeight: 600, marginInlineEnd: 0.5 }}>
        {label}
      </Box>
      {shown.map((address, index) => (
        <Fragment key={`${address.email}-${index}`}>
          <Tooltip title={address.email}>
            <Box component="bdi">{displayName(address)}</Box>
          </Tooltip>
          {index < shown.length - 1 ? ", " : ""}
        </Fragment>
      ))}
      {hidden > 0 && (
        <Button size="small" onClick={() => setExpanded(true)} sx={{ minWidth: 0, py: 0, px: 0.75, ml: 0.5, verticalAlign: "baseline" }}>
          {t`+${hidden} more`}
        </Button>
      )}
    </Typography>
  );
}

export function EmptyReadingPane() {
  const c = useTheme().m3;
  return (
    <Box sx={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, p: 4, textAlign: "center" }}>
      <Box sx={{ opacity: 0.9, filter: "grayscale(0.2)", position: "relative" }}>
        <Box sx={{ width: 96, height: 96, borderRadius: 999, backgroundColor: c.surfaceContainerHigh, display: "grid", placeItems: "center" }}>
          <MailOutlineIcon sx={{ fontSize: 44, color: c.onSurfaceVariant }} />
        </Box>
        <Box sx={{ position: "absolute", insetInlineEnd: -6, bottom: -6 }}>
          <Mark size={36} />
        </Box>
      </Box>
      <Typography variant="subtitle1">
        <Trans>Select a message to read it</Trans>
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 300 }}>
        <Trans>
          Tip: press <kbd>j</kbd> and <kbd>k</kbd> to move between messages, and <kbd>?</kbd> for all shortcuts.
        </Trans>
      </Typography>
    </Box>
  );
}

export function ReadingPane({ store, id }: { store: MailStore; id: string }) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const theme = useTheme();
  const c = theme.m3;
  const entry = useMailState(store, (state) => state.messages[id]);
  const listEmail = useMailState(store, (state) => state.emails[id]);
  const [usedCids, setUsedCids] = useState<Set<string>>(new Set());

  useEffect(() => {
    void store.loadMessage(id);
  }, [store, id]);

  const urlFor = useCallback(
    (part: EmailBodyPart) => (part.blobId ? store.downloadUrl(part.blobId, part.name, part.type) : null),
    [store],
  );

  const email = entry?.email;
  if (!email) {
    if (entry?.status === "error") {
      return (
        <Box sx={{ flex: 1, display: "grid", placeItems: "center", p: 4 }}>
          <Typography color="text.secondary">
            <Trans>This message could not be opened.</Trans>
          </Typography>
        </Box>
      );
    }
    return (
      <Box role="status" aria-label={t`Loading message`} sx={{ flex: 1, p: 3 }}>
        <Skeleton variant="text" width="60%" height={36} />
        <Box sx={{ display: "flex", gap: 1.5, alignItems: "center", my: 2 }}>
          <Skeleton variant="circular" width={40} height={40} />
          <Box sx={{ flex: 1 }}>
            <Skeleton variant="text" width="40%" />
            <Skeleton variant="text" width="25%" />
          </Box>
        </Box>
        <Skeleton variant="rounded" height={240} />
      </Box>
    );
  }

  const keywords = listEmail?.keywords ?? email.keywords;
  const from = email.from?.[0];
  const attachments = email.attachments.filter(
    (part) => !(part.cid && part.disposition !== "attachment" && usedCids.has(stripCid(part.cid).toLowerCase())),
  );

  return (
    <Box
      component="article"
      aria-label={email.subject ?? t`(no subject)`}
      sx={{ flex: 1, minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column", overflowY: "auto" }}
    >
      <Box sx={{ px: { xs: 2, md: 3 }, pt: 2.5, pb: 2, flexShrink: 0 }}>
        <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1 }}>
          <Typography variant="h3" component="h2" dir="auto" sx={{ flex: 1, overflowWrap: "anywhere", textAlign: "start" }}>
            {email.subject?.trim() || t`(no subject)`}
          </Typography>
          {keywords.$flagged && (
            <Tooltip title={t`Flagged`}>
              <FlagIcon aria-label={t`Flagged`} sx={{ color: c.error, mt: 0.5 }} />
            </Tooltip>
          )}
        </Box>
        <Box sx={{ display: "flex", gap: 1.5, mt: 2, alignItems: "flex-start" }}>
          <SenderAvatar address={from} size={40} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", columnGap: 1 }}>
              <Typography sx={{ fontWeight: 700 }} dir="auto">
                {displayName(from) || t`(unknown sender)`}
              </Typography>
              {from?.name && (
                <Typography variant="body2" color="text.secondary" dir="ltr" sx={{ overflowWrap: "anywhere" }}>
                  {`<${from.email}>`}
                </Typography>
              )}
            </Box>
            <AddressList label={t`To:`} addresses={email.to} />
            <AddressList label={t`Cc:`} addresses={email.cc} />
          </Box>
          <Typography variant="body2" color="text.secondary" sx={{ flexShrink: 0, display: { xs: "none", sm: "block" }, textAlign: "end", maxWidth: 220 }}>
            {fullDate(email.receivedAt, intlLocale(locale))}
          </Typography>
        </Box>
        <Typography variant="body2" color="text.secondary" sx={{ display: { xs: "block", sm: "none" }, mt: 1 }}>
          {fullDate(email.receivedAt, intlLocale(locale))}
        </Typography>
        {attachments.length > 0 && (
          <Box sx={{ mt: 2 }}>
            <Attachments parts={attachments} urlFor={urlFor} />
          </Box>
        )}
      </Box>
      <MessageBody email={email} urlFor={urlFor} onUsedCids={setUsedCids} />
    </Box>
  );
}
