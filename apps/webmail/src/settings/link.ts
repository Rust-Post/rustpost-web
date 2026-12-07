/**
 * A link into the mailbox with one settings page open, for pages outside the
 * shell (the consent page) to send the user to. The page is named in the
 * fragment, which never reaches the server, and the shell removes it once
 * read so that a reload does not open the page again.
 */
const PREFIX = "#settings/";

export function settingsHref(page: string): string {
  return `/${PREFIX}${encodeURIComponent(page)}`;
}

/** The settings page a URL fragment asks for, or null. */
export function settingsPageFromHash(hash: string): string | null {
  if (!hash.startsWith(PREFIX)) return null;
  const page = hash.slice(PREFIX.length);
  // Page ids are plain words (pages.ts): anything else is not a link this app made.
  return /^[a-z][a-z0-9-]*$/.test(page) ? page : null;
}
