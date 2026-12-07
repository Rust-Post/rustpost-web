/** The mock server's only account. */
export const DEMO_USERNAME = "demo@rustpost.test";
export const DEMO_PASSWORD = "demo";

/**
 * Who another tab signed in as, when a test or the demo says so: `Me` answers
 * for it, and so does the check a consent decision's `accountId` gets (the
 * server's 409 `oauth.account_changed`, which docs/mcp.md does not describe
 * yet). The mailbox behind it is still the demo user's.
 */
export const OTHER_ACCOUNT = { accountId: "B5e3a8c0", username: "work@rustpost.test", displayName: "Work Account" } as const;

/** localStorage key (shared by the tabs of an origin): "other" makes another tab's sign-in the current one. */
export const OTHER_SIGN_IN_KEY = "rustpost.mock.signedInElsewhere";

/** localStorage key: "lost" makes a consent decision take effect and then answer 502. */
export const LOST_DECISION_KEY = "rustpost.mock.decisionAnswer";
