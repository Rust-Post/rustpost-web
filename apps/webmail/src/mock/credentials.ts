/** The demo user, who every sample belongs to. */
export const DEMO_USERNAME = "demo@rustpost.test";
export const DEMO_PASSWORD = "demo";

/**
 * Who another tab signed in as, when a test or the demo says so: `Me` and
 * the JMAP session answer for it, and so does the check a consent decision's
 * `accountId` gets (the server's 409 `oauth.account_changed`, docs/mcp.md
 * 6.2).
 *
 * It has mail of its own and nothing else. Its mailboxes, emails, threads,
 * identity (its own address), submissions and uploaded blobs are kept apart
 * from the demo user's: they start as a copy of the sample mail, and a change
 * in one account is not seen in the other. Mail methods, uploads and
 * downloads are answered under this account's id and refused under the demo
 * user's.
 *
 * It has no calendars, contacts, filters, out of office or keys: its session
 * names none of those capabilities and no shared or directory account, and
 * their methods are refused for it (`accountNotSupportedByMethod`). Its list
 * of connected apps starts empty.
 */
export const OTHER_ACCOUNT = { accountId: "B5e3a8c0", username: "work@rustpost.test", displayName: "Work Account" } as const;

/** localStorage key (shared by the tabs of an origin): "other" makes another tab's sign-in the current one. */
export const OTHER_SIGN_IN_KEY = "rustpost.mock.signedInElsewhere";

/** localStorage key: "lost" makes a consent decision take effect and then answer 502. */
export const LOST_DECISION_KEY = "rustpost.mock.decisionAnswer";
