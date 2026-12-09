import { MOCK_UPLOAD_PATH } from "./blobs.ts";
import { LOST_DECISION_KEY, OTHER_SIGN_IN_KEY } from "./credentials.ts";
import { MockServer } from "./server.ts";

/** How long a request of the mock waits for the dev server to take bytes an account stored. */
export const MIRROR_WAIT_MS = 10_000;

/**
 * Replaces `window.fetch` with one that answers the web API from an
 * in-memory mock. Only imported when `__RUSTPOST_MOCK__` is true, so
 * production builds do not contain it.
 */
export function installMock(): MockServer {
  let storage: Storage | null = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  // `rustpost.mock.crypto` = "nokey" starts without the demo user's OpenPGP key (key creation flows).
  let noDemoKey = false;
  try {
    noDemoKey = window.localStorage.getItem("rustpost.mock.crypto") === "nokey";
  } catch {
    noDemoKey = false;
  }
  // Read on every request: localStorage is shared by the tabs, like the session cookie.
  const stored = (key: string, value: string) => () => {
    try {
      return window.localStorage.getItem(key) === value;
    } catch {
      return false;
    }
  };
  const realFetch = window.fetch.bind(window);
  /** Bytes on their way to the dev server: a download of them waits for them. */
  const mirroring = new Set<Promise<unknown>>();
  const server = new MockServer({
    latency: [120, 450],
    storage,
    arrivalAfterMs: 75_000,
    deliveryDelayMs: 1500,
    crypto: { samples: true, noDemoKey },
    signedInElsewhere: stored(OTHER_SIGN_IN_KEY, "other"),
    decisionAnswerLost: stored(LOST_DECISION_KEY, "lost"),
    // Downloads are navigations the in-page mock cannot answer: hand the bytes
    // an account stores (its uploads, and the attachments delivered to it) to
    // the dev server, under that account, which then serves them like the sample files.
    onBlobStored: (accountId, blob) => {
      const put = realFetch(`${MOCK_UPLOAD_PATH}${encodeURIComponent(accountId)}/${encodeURIComponent(blob.id)}`, {
        method: "PUT",
        headers: { "Content-Type": blob.type },
        body: blob.data.slice(0),
        // A dev server that does not answer must not hold up every request of the mock.
        signal: AbortSignal.timeout(MIRROR_WAIT_MS),
      }).catch(() => undefined);
      mirroring.add(put);
      void put.finally(() => mirroring.delete(put));
    },
  });
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const answer = await server.handle(url, init);
    // An upload answers once the dev server holds its bytes, so a download right after it works.
    await Promise.all(mirroring);
    return answer ?? realFetch(input, init);
  };
  console.info("[rustpost] mock mode: sign in as demo@rustpost.test / demo");
  return server;
}
