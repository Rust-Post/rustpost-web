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

/**
 * A link to Connected apps for checking a grant `account` approved. The list
 * is the signed-in account's own (docs/mcp.md 6.3), so the link names the
 * account it is meant for and the page can tell when another is signed in.
 */
export function connectedAppsHref(account: ExpectedAccount): string {
  return settingsHref(CONNECTED_APPS, { account: account.accountId, ...(account.address ? { address: account.address } : {}) });
}

/** The account a link to Connected apps was made for, or null when it names none. */
export function expectedAccount(params: Readonly<Record<string, unknown>> | undefined): ExpectedAccount | null {
  const accountId = params?.account;
  if (typeof accountId !== "string" || accountId === "") return null;
  const address = params?.address;
  return { accountId, address: typeof address === "string" && address !== "" ? address : null };
}

/** The params a link gives Connected apps (pages.ts `fromLink`): the expected account, and nothing else. */
export function connectedAppsParams(params: Readonly<Record<string, string>>): Readonly<Record<string, string>> | undefined {
  const expected = expectedAccount(params);
  if (!expected) return undefined;
  return { account: expected.accountId, ...(expected.address ? { address: expected.address } : {}) };
}
