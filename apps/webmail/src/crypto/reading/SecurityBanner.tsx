import { useLingui } from "@lingui/react/macro";
import DrawIcon from "@mui/icons-material/Draw";
import GppBadIcon from "@mui/icons-material/GppBad";
import GppMaybeIcon from "@mui/icons-material/GppMaybe";
import KeyIcon from "@mui/icons-material/Key";
import LockIcon from "@mui/icons-material/Lock";
import VerifiedUserIcon from "@mui/icons-material/VerifiedUser";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import Typography from "@mui/material/Typography";
import { alpha, useTheme, type Theme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { ReactNode } from "react";
import type { BannerKind, BannerModel, BannerTone } from "./banner.ts";

const ICONS: Record<BannerKind, typeof LockIcon> = {
  verified: VerifiedUserIcon,
  unverified: DrawIcon,
  encryptedUnsigned: LockIcon,
  mismatch: GppMaybeIcon,
  unknownKey: KeyIcon,
  invalid: GppBadIcon,
  untrusted: GppMaybeIcon,
  badCertificate: GppMaybeIcon,
  revoked: GppMaybeIcon,
  expired: GppMaybeIcon,
  tampered: GppBadIcon,
  partial: GppMaybeIcon,
  cannotDecrypt: GppBadIcon,
  tooLarge: LockIcon,
  uncheckable: GppMaybeIcon,
};

export function useBannerText() {
  const { t } = useLingui();
  return (model: BannerModel, reason?: string | null): { full: string; short: string } => {
    const who = model.signer && model.signerAddress ? `${model.signer} <${model.signerAddress}>` : (model.signerAddress ?? model.signer ?? "");
    const address = model.signerAddress ?? "";
    const enc = model.encrypted;
    switch (model.kind) {
      case "verified":
        return enc ? { full: t`Encrypted · Signed by ${who}`, short: t`Encrypted · Signed` } : { full: t`Signed by ${who}`, short: t`Signed · verified` };
      case "unverified":
        return enc ? { full: t`Encrypted · Signed by ${address} · key not verified`, short: t`Encrypted · Signed, not verified` } : { full: t`Signed by ${address} · key not verified`, short: t`Signed · not verified` };
      case "encryptedUnsigned":
        return { full: t`Encrypted · not signed: the sender is not proven`, short: t`Encrypted · not signed` };
      case "mismatch":
        return { full: t`Signed by a different address: ${address}`, short: t`Different signer` };
      case "unknownKey":
        return { full: t`Signed with an unknown key`, short: t`Unknown key` };
      case "invalid":
        return { full: t`The signature is not valid: this message may have been changed`, short: t`Signature not valid` };
      case "untrusted":
        return { full: t`Signed with a certificate that is not trusted`, short: t`Certificate not trusted` };
      case "badCertificate":
        return { full: t`Signed with a certificate that isn't meant for email`, short: t`Wrong certificate` };
      case "revoked":
        return { full: t`Signed with a key that was revoked`, short: t`Key revoked` };
      case "expired":
        return { full: t`Signed with a key that had expired`, short: t`Key expired` };
      case "tampered":
        return { full: t`This message's protection was removed or changed in transit`, short: t`Protection removed` };
      case "partial":
        return { full: t`Only part of this message is protected`, short: t`Partly protected` };
      case "cannotDecrypt":
        return { full: reason ? t`This message cannot be decrypted: ${reason}` : t`This message cannot be decrypted`, short: t`Can't decrypt` };
      case "tooLarge":
        return { full: t`Too large to decrypt in the browser (over 64 MB)`, short: t`Too large` };
      case "uncheckable":
        return { full: t`The signature could not be checked (the text is not in UTF-8)`, short: t`Not checked` };
    }
  };
}

function toneColors(tone: BannerTone, theme: Theme) {
  const c = theme.m3;
  switch (tone) {
    case "success":
      return { background: alpha(theme.palette.success.main, theme.palette.mode === "dark" ? 0.16 : 0.1), color: c.onSurface, icon: theme.palette.success.main, border: alpha(theme.palette.success.main, 0.4) };
    case "warning":
      return { background: alpha(theme.palette.warning.main, theme.palette.mode === "dark" ? 0.18 : 0.12), color: c.onSurface, icon: theme.palette.warning.main, border: alpha(theme.palette.warning.main, 0.5) };
    case "error":
      return { background: c.errorContainer, color: c.onErrorContainer, icon: c.error, border: alpha(c.error, 0.5) };
    default:
      return { background: c.surfaceContainerHigh, color: c.onSurface, icon: c.onSurfaceVariant, border: c.outlineVariant };
  }
}

/**
 * The security banner (docs/crypto.md 7.3): drawn by the app above the body,
 * outside the message iframe, so a message cannot fake it. One line, an icon
 * at the inline start, the text, actions and "Details" at the inline end.
 * On phones the text is shortened and a tap opens the details.
 */
export function SecurityBanner({ model, reason, onDetails, actions }: { model: BannerModel; reason?: string | null; onDetails: () => void; actions?: ReactNode }) {
  const { t } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const text = useBannerText()(model, reason);
  const colors = toneColors(model.tone, theme);
  const Icon = ICONS[model.kind];
  const alert = model.tone === "error";
  const content = (
    <>
      <Icon aria-hidden fontSize="small" sx={{ color: colors.icon, flexShrink: 0 }} />
      <Typography aria-hidden variant="body2" dir="auto" sx={{ flex: 1, minWidth: 0, fontWeight: 600, textAlign: "start", overflowWrap: "anywhere" }} noWrap={narrow}>
        {narrow ? text.short : text.full}
      </Typography>
    </>
  );
  return (
    <Box
      data-security-banner={model.kind}
      sx={{ mx: { xs: 2, md: 3 }, mb: 1.5, borderRadius: 2, border: `1px solid ${colors.border}`, backgroundColor: colors.background, color: colors.color }}
    >
      {/* The live region holds only the text, announced once when the result is known (section 7.7). */}
      <Box role={alert ? "alert" : "status"} sx={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)" }}>
        {text.full}
      </Box>
      {narrow ? (
        <ButtonBase onClick={onDetails} aria-label={t`${text.full}. Show security details`} sx={{ width: "100%", display: "flex", alignItems: "center", gap: 1, px: 1.5, py: 1, borderRadius: 2, textAlign: "start" }}>
          {content}
        </ButtonBase>
      ) : (
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1.5, py: 0.75, minHeight: 44 }}>
          {content}
          {actions}
          <Button size="small" onClick={onDetails} sx={{ flexShrink: 0 }}>
            {t`Details`}
          </Button>
        </Box>
      )}
    </Box>
  );
}
