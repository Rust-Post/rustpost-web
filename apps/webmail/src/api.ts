import { AuthApi, JmapClient } from "@rustmail/jmap-client";

/** Same-origin clients; the mock (dev only) replaces `fetch` underneath them. */
export const auth = new AuthApi();
export const jmap = new JmapClient();
