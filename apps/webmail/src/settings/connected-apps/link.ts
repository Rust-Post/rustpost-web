import type { Me } from "@rustpost/jmap-client";
import { settingsHref } from "../link.ts";

/** The settings page that lists the grants (pages.ts). */
export const CONNECTED_APPS = "connected-apps";

/** The account a grant was approved for, as the consent page showed it. */
export type Approver = Pick<Me, "accountId" | "username" | "displayName">;

/** The account a link to Connected apps is meant for: its id, and its address to show. */
export interface ExpectedAccount {
  accountId: string;
  address: string | null;
}

/** A JMAP Id (RFC 8620 1.2), which every account id is. */
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,255}$/;
/**
 * A sign-in address as the page shows it: one `@` between non-empty parts,
 * with no space, control or format character (no bidi override can reorder
 * the text around it), at most the 254 characters of a mail path.
 */
const ADDRESS = /^[^\s\p{C}@]+@[^\s\p{C}@]+$/u;
const MAX_ADDRESS = 254;
const isShownAddress = (value: string) => value.length <= MAX_ADDRESS && ADDRESS.test(value);

/**
 * A link to Connected apps for checking a grant `account` approved, or null
 * when the page could not read the account back from one. The list is the
 * signed-in account's own (docs/mcp.md 6.3), so the link names the account
 * it is meant for and the page can tell when another is signed in. The link
 * is checked with the page's own reader (`expectedAccount`), so no check
 * there can drop what this side wrote: an address the page would not show is
 * left out, and the page still warns in general terms; an account id it would
 * not take gives no link at all, since a link without it would show another
 * account's list with no warning.
 */
export function connectedAppsHref(account: ExpectedAccount): string | null {
  const params = { account: account.accountId, ...(account.address !== null && isShownAddress(account.address) ? { address: account.address } : {}) };
  const read = expectedAccount(params);
  return read?.accountId === account.accountId && read.address === (params.address ?? null) ? settingsHref(CONNECTED_APPS, params) : null;
}

/**
 * The account a link to Connected apps was made for, or null when it names
 * none. The page says this account's address in its own voice, and anyone
 * can write the link: a link this app did not make (an id that is not one,
 * an address that is not one or is there but empty) names nobody, so the page
 * shows no warning for it.
 */
export function expectedAccount(params: Readonly<Record<string, unknown>> | undefined): ExpectedAccount | null {
  const accountId = params?.account;
  if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)) return null;
  const address = params?.address;
  if (address === undefined) return { accountId, address: null };
  if (typeof address !== "string" || !isShownAddress(address)) return null;
  return { accountId, address };
}

/** The params a link gives Connected apps (pages.ts `fromLink`): the expected account, checked, and nothing else. */
export function connectedAppsParams(params: Readonly<Record<string, string>>): Readonly<Record<string, string>> | undefined {
  const expected = expectedAccount(params);
  if (!expected) return undefined;
  return { account: expected.accountId, ...(expected.address ? { address: expected.address } : {}) };
}
