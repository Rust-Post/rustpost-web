import { ADMIN_PASSWORD, ADMIN_USERNAME } from "./credentials.ts";
import { MockAdminServer } from "./server.ts";

/**
 * Replaces `window.fetch` with one that answers the admin API from an
 * in-memory mock. Only imported when `__RUSTPOST_MOCK__` is true, so
 * production builds do not contain it.
 */
export function installMock(): MockAdminServer {
  let storage: Storage | null = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  const server = new MockAdminServer({ latency: [120, 400], storage, liveLog: true });
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const answer = await server.handle(url, init);
    return answer ?? realFetch(input, init);
  };
  console.info(`[rustpost] admin mock mode: sign in as ${ADMIN_USERNAME} / ${ADMIN_PASSWORD}`);
  return server;
}
