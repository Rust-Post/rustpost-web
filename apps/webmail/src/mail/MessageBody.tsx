import { Trans, useLingui } from "@lingui/react/macro";
import ImageNotSupportedOutlinedIcon from "@mui/icons-material/ImageNotSupportedOutlined";
import Box from "@mui/material/Box";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { Email, EmailBodyPart } from "@rustmail/jmap-client";
import { useEffect, useMemo, useState } from "react";
import { cspNonce } from "../csp.ts";
import { stripCid } from "../sanitize/css.ts";
import { emailDocument, sanitizeEmailHtml } from "../sanitize/sanitizeHtml.ts";
import { PlainTextBody } from "./PlainTextBody.tsx";

const MAX_INLINE_BYTES = 5_000_000;
const NO_INLINE = { ready: true, map: new Map<string, string>() };
const PENDING = { ready: false, map: new Map<string, string>() };

/** The HTML parts joined, or null when the message has no HTML body. */
function htmlOf(email: Email): string | null {
  const parts = email.htmlBody.filter((part) => part.type === "text/html" && part.partId && email.bodyValues[part.partId]);
  if (parts.length === 0) return null;
  return parts.map((part) => email.bodyValues[part.partId!]!.value).join("\n");
}

function textOf(email: Email): string {
  return email.textBody
    .filter((part) => part.type === "text/plain" && part.partId && email.bodyValues[part.partId])
    .map((part) => email.bodyValues[part.partId!]!.value)
    .join("\n\n");
}

/** Inline parts that the HTML references by Content-ID. */
export function inlineParts(email: Email): EmailBodyPart[] {
  const html = htmlOf(email) ?? "";
  return [...email.attachments, ...email.htmlBody].filter(
    (part) => part.cid && part.blobId && part.type.startsWith("image/") && html.toLowerCase().includes(stripCid(part.cid).toLowerCase()),
  );
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * Fetches inline images from the download URL in the page (same origin, so
 * the session cookie goes along) and turns them into data: URLs. The sandboxed
 * iframe has an opaque origin: the browser would not send the SameSite cookie
 * for its own requests, and its policy only allows data: images anyway.
 */
function useInlineImages(email: Email, urlFor: (part: EmailBodyPart) => string | null) {
  const parts = useMemo(() => inlineParts(email), [email]);
  const [result, setResult] = useState<{ id: string; map: Map<string, string> } | null>(null);

  useEffect(() => {
    if (parts.length === 0) return;
    let cancelled = false;
    void Promise.all(
      parts.map(async (part): Promise<[string, string] | null> => {
        const url = urlFor(part);
        if (!url || part.size > MAX_INLINE_BYTES) return null;
        try {
          const response = await fetch(url, { credentials: "same-origin" });
          if (!response.ok) return null;
          const blob = await response.blob();
          if (!/^image\/(png|gif|jpe?g|webp|bmp|avif)$/i.test(part.type)) return null;
          const typed = blob.type === part.type ? blob : new Blob([blob], { type: part.type });
          return [stripCid(part.cid ?? "").toLowerCase(), await readAsDataUrl(typed)];
        } catch {
          return null;
        }
      }),
    ).then((entries) => {
      if (!cancelled) setResult({ id: email.id, map: new Map(entries.filter((entry): entry is [string, string] => Boolean(entry))) });
    });
    return () => {
      cancelled = true;
    };
  }, [parts, urlFor, email.id]);

  return useMemo(() => {
    if (parts.length === 0) return NO_INLINE;
    return result && result.id === email.id ? { ready: true, map: result.map } : PENDING;
  }, [parts, result, email.id]);
}

export function MessageBody({
  email,
  urlFor,
  onUsedCids,
}: {
  email: Email;
  urlFor: (part: EmailBodyPart) => string | null;
  onUsedCids?: (cids: Set<string>) => void;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const html = useMemo(() => htmlOf(email), [email]);
  const inline = useInlineImages(email, urlFor);
  const nonce = useMemo(() => cspNonce(), []);

  const sanitized = useMemo(() => {
    if (html === null || !inline.ready) return null;
    return sanitizeEmailHtml(html, { nonce, resolveCid: (cid) => inline.map.get(cid.toLowerCase()) });
  }, [html, inline, nonce]);

  useEffect(() => {
    if (sanitized) onUsedCids?.(sanitized.usedCids);
  }, [sanitized, onUsedCids]);

  if (html === null) {
    const text = textOf(email);
    return text.trim() ? (
      <PlainTextBody text={text} />
    ) : (
      <Typography color="text.secondary" sx={{ px: 3, py: 2.5, fontStyle: "italic" }}>
        <Trans>This message has no text.</Trans>
      </Typography>
    );
  }

  if (!sanitized) {
    return (
      <Box sx={{ p: 3 }}>
        <Skeleton variant="rounded" height={160} />
      </Box>
    );
  }

  return (
    <Box sx={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      {sanitized.blockedRemote > 0 && (
        <Box
          role="status"
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1,
            mx: { xs: 2, md: 3 },
            mb: 1.5,
            px: 1.5,
            py: 1,
            borderRadius: 2,
            backgroundColor: theme.m3.secondaryContainer,
            color: theme.m3.onSecondaryContainer,
          }}
        >
          <ImageNotSupportedOutlinedIcon fontSize="small" />
          <Typography variant="body2">
            <Trans>Remote images were blocked to protect your privacy.</Trans>
          </Typography>
        </Box>
      )}
      <Box
        sx={{
          flex: 1,
          minHeight: 320,
          mx: { xs: 0, md: 2 },
          mb: { xs: 0, md: 2 },
          borderRadius: { xs: 0, md: 3 },
          overflow: "hidden",
          backgroundColor: "#fff",
          border: theme.palette.mode === "dark" ? "none" : `1px solid ${theme.m3.outlineVariant}`,
        }}
      >
        <Box
          component="iframe"
          title={t`Message body`}
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          srcDoc={emailDocument(sanitized.html, { nonce })}
          sx={{ display: "block", width: "100%", height: "100%", border: 0 }}
        />
      </Box>
    </Box>
  );
}
