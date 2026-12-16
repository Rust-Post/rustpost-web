import { AuthApi, JmapClient, OAuthApi, SpamPreferencesApi } from "@rustpost/jmap-client";

/** Same-origin clients; the mock (dev only) replaces `fetch` underneath them. */
export const auth = new AuthApi();
export const oauth = new OAuthApi();
export const jmap = new JmapClient();
export const spamPreferences = new SpamPreferencesApi();
