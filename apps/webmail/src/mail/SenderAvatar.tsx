import Avatar from "@mui/material/Avatar";
import { useTheme } from "@mui/material/styles";
import type { EmailAddress } from "@rustpost/jmap-client";
import { hashIndex, initials } from "./format.ts";

export function SenderAvatar({ address, size = 36 }: { address: EmailAddress | null | undefined; size?: number }) {
  const theme = useTheme();
  const [background, foreground] = theme.avatars[hashIndex(address?.email ?? "", theme.avatars.length)] ?? [theme.m3.secondaryContainer, theme.m3.onSecondaryContainer];
  return (
    <Avatar aria-hidden sx={{ width: size, height: size, fontSize: size * 0.38, fontWeight: 700, bgcolor: background, color: foreground }}>
      {initials(address) || "?"}
    </Avatar>
  );
}
