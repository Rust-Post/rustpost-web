import GroupsOutlinedIcon from "@mui/icons-material/GroupsOutlined";
import Avatar from "@mui/material/Avatar";
import { useTheme } from "@mui/material/styles";
import type { ContactCard, Id } from "@rustpost/jmap-client";
import { useEffect, useState } from "react";
import { jmap } from "../api.ts";
import { hashIndex } from "../mail/format.ts";
import { initialsOf, preferredEmail } from "./names.ts";
import { JPEG, fetchPhoto } from "./photo.ts";

/**
 * Photos are fetched once per session and shown as object URLs (`img-src
 * blob:` is allowed). The cache key is the blob and the card state, so a
 * changed photo is read again (contacts.md 5.8).
 */
const cache = new Map<string, Promise<string | null>>();

export function photoKey(accountId: Id, blobId: Id, state: string | undefined): string {
  return [accountId, blobId, state ?? ""].join("\u0000");
}

export function usePhoto(accountId: Id | null, card: Pick<ContactCard, "media"> | null | undefined, state: string | undefined): string | null {
  const media = card?.media?.photo;
  const key = accountId && media ? photoKey(accountId, media.blobId, state) : null;
  const [url, setUrl] = useState<{ key: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!key || !accountId || !media) return;
    let cancelled = false;
    let promise = cache.get(key);
    if (!promise) {
      promise = fetchPhoto(jmap, accountId, media.blobId, media.mediaType ?? JPEG);
      cache.set(key, promise);
    }
    void promise.then((value) => !cancelled && setUrl({ key, url: value }));
    return () => {
      cancelled = true;
    };
  }, [key, accountId, media]);
  return url && url.key === key ? url.url : null;
}

/** The photo if there is one, else initials in the shell's avatar colours. Decorative. */
export function ContactAvatar({
  accountId,
  card,
  name,
  state,
  size = 36,
}: {
  accountId: Id | null;
  card: Pick<ContactCard, "media" | "kind" | "emails"> | null | undefined;
  name: string;
  state?: string;
  size?: number;
}) {
  const theme = useTheme();
  const photo = usePhoto(accountId, card, state);
  const seed = (card ? preferredEmail(card) : null) ?? name;
  const [background, foreground] = theme.avatars[hashIndex(seed, theme.avatars.length)] ?? [theme.m3.secondaryContainer, theme.m3.onSecondaryContainer];
  return (
    <Avatar aria-hidden src={photo ?? undefined} alt="" sx={{ width: size, height: size, fontSize: size * 0.38, fontWeight: 700, bgcolor: background, color: foreground, flexShrink: 0 }}>
      {card?.kind === "group" ? <GroupsOutlinedIcon sx={{ fontSize: size * 0.55 }} /> : initialsOf(name) || "?"}
    </Avatar>
  );
}
