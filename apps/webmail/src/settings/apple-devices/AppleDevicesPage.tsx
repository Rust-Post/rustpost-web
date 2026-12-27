import { Trans, useLingui } from "@lingui/react/macro";
import DownloadOutlinedIcon from "@mui/icons-material/DownloadOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import { useId } from "react";
import { useSession } from "../../auth/session.tsx";
import { Section } from "../Section.tsx";
import { QrCode } from "./QrCode.tsx";

/**
 * Settings, "iPhone and iPad": the account's Apple configuration profile, as
 * a QR code for a phone and as a button for the device this page is open on.
 * Both are the link the server announces in `Me` (autoconfig.md 5), which
 * works without a session: the phone has none.
 */
export default function AppleDevicesPage() {
  const { t } = useLingui();
  const { me } = useSession();
  const ids = { scan: useId(), here: useId(), install: useId() };
  const url = me.appleProfileUrl;
  if (!url) return null; // not offered then (pages.ts)
  const username = me.username;
  return (
    <>
      <Section
        title={t`Scan with your iPhone or iPad`}
        id={ids.scan}
        description={<Trans>Point the camera at this code and open the link in Safari. It downloads a profile that sets up {username} on the device.</Trans>}
      >
        <QrCode value={url} label={t`QR code to download the profile`} />
      </Section>

      <Section title={t`On this device`} id={ids.here} description={t`If you are reading this on the iPhone, iPad or Mac you want to set up, download the profile here.`}>
        {/* No `download` attribute: with it, Safari would save the file instead of offering to install it. */}
        <Button variant="outlined" startIcon={<DownloadOutlinedIcon />} href={url}>
          {t`Download profile`}
        </Button>
      </Section>

      <Section title={t`Install the profile`} id={ids.install}>
        <Box component="ol" sx={{ m: 0, ps: 2.5, "& li": { mb: 0.75 } }}>
          <Typography component="li" variant="body2">{t`Allow the download when Safari asks.`}</Typography>
          <Typography component="li" variant="body2">{t`Open the Settings app and tap Profile Downloaded. On a Mac, open System Settings and look for Profiles.`}</Typography>
          <Typography component="li" variant="body2">{t`Tap Install and enter your email password when asked. The profile does not contain it.`}</Typography>
        </Box>
        {/* Apple refuses to replace a signed profile with one signed by another certificate, and the server's is renewed (autoconfig.md 5). */}
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1.25 }}>
          {t`If the device refuses the profile because it already has an earlier one, remove that one first. Its accounts leave the device, but your mail stays on the server.`}
        </Typography>
        {!me.appleProfileSigned && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1.25 }}>
            {t`The device shows the profile as not signed or not verified. That is expected for this profile.`}
          </Typography>
        )}
      </Section>
    </>
  );
}
