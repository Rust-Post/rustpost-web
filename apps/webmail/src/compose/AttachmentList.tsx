import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutlineOutlined";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import InsertDriveFileOutlinedIcon from "@mui/icons-material/InsertDriveFileOutlined";
import PictureAsPdfOutlinedIcon from "@mui/icons-material/PictureAsPdfOutlined";
import ReplayIcon from "@mui/icons-material/Replay";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import LinearProgress from "@mui/material/LinearProgress";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useId, useLayoutEffect, useRef } from "react";
import { intlLocale, useLocale } from "../i18n/i18n.tsx";
import { fileSize } from "../mail/format.ts";
import type { DraftAttachment } from "./draft.ts";

function iconFor(type: string) {
  if (type === "application/pdf") return PictureAsPdfOutlinedIcon;
  if (type.startsWith("image/")) return ImageOutlinedIcon;
  return InsertDriveFileOutlinedIcon;
}

/** How the message goes out, when it is built from the parts (signed, and maybe encrypted): the list then counts it. */
export type Sealed = { encrypt: boolean } | null;

/** About two rows of files: more scroll inside the list, so the fields and the body stay in view. */
export const LIST_MAX_HEIGHT = 128;
/** One row: in a short composer the list shrinks to it, and no further. */
const LIST_MIN_HEIGHT = 56;

/**
 * Files attached to the message being written, with upload progress. Inline
 * images are listed until they are ready: they hold back sending and closing,
 * so they must be there to be removed. A line says how much of the message's
 * limit the files and the images in the body take, when there is more than
 * one file or the limit is passed (images alone can pass it). An upload
 * that waits its turn says so; one that failed can be tried again.
 */
export function AttachmentList({
  attachments,
  maxBytes,
  totalBytes,
  maxTotalBytes,
  waiting,
  sealed = null,
  onRemove,
  onRetry,
}: {
  attachments: DraftAttachment[];
  /** The limit of one file. */
  maxBytes: number;
  /** What the parts of the message add up to (signed or encrypted, the message built from them), the limit of the message, and how many that would go out wait for room. */
  totalBytes: number;
  maxTotalBytes: number;
  waiting: number;
  /** Signed or encrypted: then the total is about how large the message built from the parts is, against the limit of one upload. */
  sealed?: Sealed;
  onRemove: (key: string) => void;
  onRetry: (key: string) => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const c = useTheme().m3;
  const summaryId = useId();
  const root = useRef<HTMLDivElement>(null);
  const listed = attachments.filter((attachment) => !attachment.inline || attachment.status !== "ready");
  /** The part tried again while the focus is in its row: an image that comes in leaves the list, whenever its upload ends. */
  const retried = useRef<string | null>(null);
  useLayoutEffect(() => {
    const key = retried.current;
    if (key === null || listed.some((attachment) => attachment.key === key)) return;
    // Its row went with the focus in it: the focus goes to the list, which stays.
    if (document.activeElement === null || document.activeElement === document.body) root.current?.focus();
  });
  const limit = fileSize(maxBytes, intlLocale(locale));
  const totalLimit = fileSize(maxTotalBytes, intlLocale(locale));
  // Signed or encrypted, the message is one upload: the total is told against that limit.
  const summaryLimit = sealed ? limit : totalLimit;
  const total = fileSize(totalBytes, intlLocale(locale));
  const over = totalBytes > (sealed ? maxBytes : maxTotalBytes) || waiting > 0;
  // Signed or encrypted, even one file can take the message near its limit.
  const summarized = listed.length > 1 || over || (sealed !== null && listed.length > 0);
  return (
    // The summary over a list that gives way down to one row. A grid, because its smallest height is then
    // the summary, however many lines it takes, and one row: a flex column would not shrink below the list's content.
    <Box
      ref={root}
      tabIndex={-1}
      onBlur={(event) => {
        // The focus left the list. A blur of the row as it goes (Chrome) comes while React commits, which
        // ignores it: the effect above still sees the part.
        if (!root.current?.contains(event.relatedTarget as Node | null)) retried.current = null;
      }}
      sx={{ display: "grid", gridTemplateRows: `auto minmax(${LIST_MIN_HEIGHT}px, auto)`, flex: "0 1 auto", outline: "none" }}>
      {/* Read out when it changes: a file that does not fit is told, not only drawn in red. Always there, even with nothing listed, so the first change is heard. */}
      <Typography id={summaryId} role="status" variant="caption" component="div" sx={{ px: 2, pt: summarized ? 0.75 : 0, color: over ? c.error : "text.secondary" }}>
        {summarized && (
          <>
            {sealed?.encrypt ? t`About ${total} of ${summaryLimit} once encrypted` : sealed ? t`About ${total} of ${summaryLimit} once signed` : t`${total} of ${totalLimit} per message`}
            {waiting > 0 && <> · {plural(waiting, { one: "# file waits for room: remove another one", other: "# files wait for room: remove others" })}</>}
          </>
        )}
      </Typography>
      {listed.length > 0 && (
        <Box component="ul" aria-label={t`Attachments`} aria-describedby={summaryId} sx={{ listStyle: "none", m: 0, px: 2, py: 1, display: "flex", flexWrap: "wrap", alignContent: "flex-start", gap: 1, minHeight: 0, maxHeight: LIST_MAX_HEIGHT, overflowY: "auto" }}>
          {listed.map((attachment) => {
            const Icon = attachment.status === "error" ? ErrorOutlineIcon : iconFor(attachment.type);
            const size = fileSize(attachment.size, intlLocale(locale));
            const progress = attachment.size > 0 ? Math.round((attachment.loaded / attachment.size) * 100) : 0;
            const name = attachment.name;
            const statusText = attachment.queued
              ? t`Waiting to upload`
              : attachment.status === "uploading"
                ? t`Uploading, ${progress}%`
                : attachment.error === "tooLarge"
                  ? // Within the limit the server announces, yet refused as too large (a 413).
                    attachment.size > maxBytes
                    ? t`Larger than the ${limit} limit`
                    : t`Too large for the server`
                  : attachment.error === "overTotal"
                    ? attachment.waitsFor === "upload"
                      ? t`Waiting: encrypted, the message would pass ${limit}`
                      : t`Waiting: the message would pass ${totalLimit}`
                    : attachment.status === "error"
                      ? t`Upload failed`
                      : size;
            return (
              <Box
                component="li"
                key={attachment.key}
                aria-label={`${name}, ${statusText}`}
                sx={{
                  position: "relative",
                  display: "flex",
                  alignItems: "center",
                  gap: 1,
                  width: 240,
                  maxWidth: "100%",
                  p: 0.75,
                  paddingInlineStart: 1,
                  borderRadius: 2,
                  overflow: "hidden",
                  border: `1px solid ${attachment.status === "error" ? c.error : c.outlineVariant}`,
                  backgroundColor: c.surfaceContainerLow,
                }}
              >
                <Icon fontSize="small" sx={{ color: attachment.status === "error" ? c.error : c.onSurfaceVariant, flexShrink: 0 }} />
                <Box sx={{ minWidth: 0, flex: 1 }}>
                  <Typography variant="body2" noWrap sx={{ fontWeight: 600 }} dir="auto">
                    {name}
                  </Typography>
                  {/* An error is read whole: it wraps instead of being cut short. */}
                  <Typography variant="caption" component="div" noWrap={attachment.status !== "error"} sx={{ color: attachment.status === "error" ? c.error : "text.secondary" }}>
                    {statusText}
                  </Typography>
                </Box>
                {attachment.retry && (
                  <Tooltip title={t`Try ${name} again`}>
                    <IconButton
                      size="small"
                      aria-label={t`Try ${name} again`}
                      onClick={(event) => {
                        // The button goes once it is pressed: the focus stays on the file, on its Remove button. An image
                        // that comes in leaves the list, at once or later: then the focus goes to the list, which stays.
                        const remove = event.currentTarget.closest("li")?.querySelector<HTMLButtonElement>("button[data-remove]");
                        retried.current = attachment.key;
                        onRetry(attachment.key);
                        remove?.focus();
                      }}
                    >
                      <ReplayIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                )}
                <Tooltip title={t`Remove ${name}`}>
                  <IconButton size="small" data-remove aria-label={t`Remove ${name}`} onClick={() => onRemove(attachment.key)}>
                    <CloseIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                {attachment.status === "uploading" && !attachment.queued && (
                  <LinearProgress
                    variant={attachment.loaded > 0 ? "determinate" : "indeterminate"}
                    value={progress}
                    aria-hidden
                    sx={{ position: "absolute", insetInline: 0, bottom: 0, height: 3 }}
                  />
                )}
              </Box>
            );
          })}
        </Box>
      )}
    </Box>
  );
}
