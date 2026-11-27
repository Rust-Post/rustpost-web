import { useLingui } from "@lingui/react/macro";
import DownloadIcon from "@mui/icons-material/Download";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import InsertDriveFileOutlinedIcon from "@mui/icons-material/InsertDriveFileOutlined";
import PictureAsPdfOutlinedIcon from "@mui/icons-material/PictureAsPdfOutlined";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { EmailBodyPart } from "@rustmail/jmap-client";
import { useLocale, intlLocale } from "../i18n/i18n.tsx";
import { fileSize } from "./format.ts";

function iconFor(type: string) {
  if (type === "application/pdf") return PictureAsPdfOutlinedIcon;
  if (type.startsWith("image/")) return ImageOutlinedIcon;
  return InsertDriveFileOutlinedIcon;
}

export function Attachments({ parts, urlFor }: { parts: EmailBodyPart[]; urlFor: (part: EmailBodyPart) => string | null }) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const c = useTheme().m3;
  if (parts.length === 0) return null;
  return (
    <Box component="ul" aria-label={t`Attachments`} sx={{ listStyle: "none", m: 0, p: 0, display: "flex", flexWrap: "wrap", gap: 1 }}>
      {parts.map((part, index) => {
        const name = part.name ?? t`Untitled attachment`;
        const url = urlFor(part);
        const Icon = iconFor(part.type);
        const size = fileSize(part.size, intlLocale(locale));
        return (
          <Box component="li" key={part.partId ?? index} sx={{ maxWidth: "100%" }}>
            <ButtonBase
              component="a"
              href={url ?? undefined}
              download={name}
              aria-label={t`Download ${name}, ${size}`}
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 1.25,
                maxWidth: 280,
                minWidth: 180,
                p: 1,
                paddingInlineEnd: 1.5,
                borderRadius: 2,
                border: `1px solid ${c.outlineVariant}`,
                backgroundColor: c.surfaceContainerLow,
                textAlign: "start",
                "&:hover": { backgroundColor: c.surfaceContainerHigh },
                "&:hover .download": { opacity: 1 },
                "&.Mui-focusVisible": { outline: `2px solid ${c.primary}` },
              }}
            >
              <Box sx={{ width: 36, height: 36, borderRadius: 1.5, display: "grid", placeItems: "center", flexShrink: 0, backgroundColor: part.type === "application/pdf" ? c.errorContainer : c.tertiaryContainer, color: part.type === "application/pdf" ? c.onErrorContainer : c.onTertiaryContainer }}>
                <Icon fontSize="small" />
              </Box>
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Typography variant="body2" noWrap sx={{ fontWeight: 600 }} dir="auto">
                  {name}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {size}
                </Typography>
              </Box>
              <DownloadIcon className="download" fontSize="small" sx={{ opacity: 0.6, color: c.onSurfaceVariant }} />
            </ButtonBase>
          </Box>
        );
      })}
    </Box>
  );
}
