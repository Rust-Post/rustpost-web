/**
 * A link into the mailbox with one settings page open, for pages outside the
 * shell (the consent page) to send the user to. The page is named in the
 * fragment, which never reaches the server, and the shell removes it once
 * read so that a reload does not open the page again. Parameters after a
 * `?` are strings anyone can write: they reach only a page that declares
 * `fromLink` (pages.ts), and only as that function checked them.
 */
const PREFIX = "#settings/";

export function settingsHref(page: string, params: Readonly<Record<string, string>> = {}): string {
  const query = new URLSearchParams(params).toString();
  return `/${PREFIX}${encodeURIComponent(page)}${query ? `?${query}` : ""}`;
}

export interface SettingsLink {
  page: string;
  params: Record<string, string>;
}

/** The settings page a URL fragment asks for, with its parameters, or null. */
export function settingsLinkFromHash(hash: string): SettingsLink | null {
  if (!hash.startsWith(PREFIX)) return null;
  const rest = hash.slice(PREFIX.length);
  const mark = rest.indexOf("?");
  const page = mark === -1 ? rest : rest.slice(0, mark);
  // Page ids are plain words (pages.ts): anything else is not a link this app made.
  if (!/^[a-z][a-z0-9-]*$/.test(page)) return null;
  // A Map, so that a parameter named like an Object.prototype member is just a name.
  const params = new Map<string, string>();
  for (const [name, value] of new URLSearchParams(mark === -1 ? "" : rest.slice(mark + 1))) {
    // Which of two values is meant cannot be told: not a link this app made.
    if (params.has(name)) return null;
    params.set(name, value);
  }
  return { page, params: Object.fromEntries(params) };
}
