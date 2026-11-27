import { MockServer } from "./server.ts";

/**
 * Replaces `window.fetch` with one that answers the web API from an
 * in-memory mock. Only imported when `__RUSTMAIL_MOCK__` is true, so
 * production builds do not contain it.
 */
export function installMock(): MockServer {
  let storage: Storage | null = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  const server = new MockServer({ latency: [120, 450], storage, arrivalAfterMs: 75_000 });
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const answer = await server.handle(url, init);
    return answer ?? realFetch(input, init);
  };
  console.info("[rustmail] mock mode: sign in as demo@rustmail.test / demo");
  return server;
}
