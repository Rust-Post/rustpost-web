import { MOCK_UPLOAD_PATH } from "./blobs.ts";
import { LOST_DECISION_KEY, OTHER_SIGN_IN_KEY } from "./credentials.ts";
import { MockServer } from "./server.ts";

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
  const server = new MockServer({
    latency: [120, 450],
    storage,
    arrivalAfterMs: 75_000,
    deliveryDelayMs: 1500,
    crypto: { samples: true, noDemoKey },
    signedInElsewhere: stored(OTHER_SIGN_IN_KEY, "other"),
    decisionAnswerLost: stored(LOST_DECISION_KEY, "lost"),
  });
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const answer = await server.handle(url, init);
    if (answer?.status === 201 && /\/jmap\/upload\//.test(url)) {
      // Downloads are navigations the in-page mock cannot answer: hand the
      // bytes to the dev server, which then serves them like the sample files.
      const { blobId } = (await answer.clone().json()) as { blobId: string };
      const blob = server.blob(blobId);
      if (blob) {
        await realFetch(`${MOCK_UPLOAD_PATH}${encodeURIComponent(blobId)}`, {
          method: "PUT",
          headers: { "Content-Type": blob.type },
          body: blob.data,
        });
      }
    }
    return answer ?? realFetch(input, init);
  };
  console.info("[rustpost] mock mode: sign in as demo@rustpost.test / demo");
  return server;
}
