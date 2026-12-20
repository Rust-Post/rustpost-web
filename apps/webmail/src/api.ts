import { AuthApi, JmapClient, OAuthApi, SpamPreferencesApi } from "@rustpost/jmap-client";

/** Same-origin clients; the mock (dev only) replaces `fetch` underneath them. */
export const auth = new AuthApi();
export const oauth = new OAuthApi();
/**
 * Uploads go by XMLHttpRequest, the only way to see their progress, so that one
 * that stalls can be told from one that is slow (DraftController rule 11). The
 * mock and the tests answer `fetch`, so there uploads go by `fetch`.
 */
export const jmap = new JmapClient({ uploadTransport: __RUSTPOST_MOCK__ || import.meta.env.MODE === "test" ? "fetch" : "xhr" });
export const spamPreferences = new SpamPreferencesApi();
