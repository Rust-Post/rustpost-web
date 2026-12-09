import { afterEach, describe, expect, it, vi } from "vitest";
import { MOCK_UPLOAD_PATH } from "./blobs.ts";
import { OTHER_ACCOUNT, OTHER_SIGN_IN_KEY } from "./credentials.ts";
import { ACCOUNT_ID } from "./data.ts";
import { installMock } from "./install.ts";

/** The dev server behind the mock: it takes the bytes the mock hands it only when the test says so. */
function devServer() {
  const puts: { url: string; signal: AbortSignal | null | undefined; release: () => void }[] = [];
  const realFetch = vi.fn(
    (input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve) => {
        puts.push({ url: String(input), signal: init?.signal, release: () => resolve(new Response(null, { status: 204 })) });
      }),
  );
  vi.stubGlobal("fetch", realFetch);
  return puts;
}

const upload = (accountId: string) =>
  window.fetch(`/jmap/upload/${accountId}/`, { method: "POST", headers: { "X-RustPost-Request": "1", "Content-Type": "text/plain" }, body: new Blob(["bytes"]) });

describe("mock install", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  it("answers an upload once the dev server holds its bytes, under the account that uploaded them", async () => {
    window.sessionStorage.setItem("rustpost.mock.signedIn", "1");
    const puts = devServer();
    installMock();
    let answered = false;
    const answer = upload(ACCOUNT_ID).then((response) => {
      answered = true;
      return response;
    });
    await vi.waitFor(() => expect(puts).toHaveLength(1), { timeout: 5000 });
    expect(puts[0]!.url).toMatch(new RegExp(`^${MOCK_UPLOAD_PATH}${ACCOUNT_ID}/B`));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(answered).toBe(false);
    // A dev server that never answers holds the mock up for a while, not for ever.
    expect(puts[0]!.signal).toBeInstanceOf(AbortSignal);
    puts[0]!.release();
    expect((await answer).status).toBe(201);
  });

  it("hands the dev server the other account's upload under that account", async () => {
    window.sessionStorage.setItem("rustpost.mock.signedIn", "1");
    window.localStorage.setItem(OTHER_SIGN_IN_KEY, "other");
    const puts = devServer();
    installMock();
    const answer = upload(OTHER_ACCOUNT.accountId);
    await vi.waitFor(() => expect(puts).toHaveLength(1), { timeout: 5000 });
    expect(puts[0]!.url).toMatch(new RegExp(`^${MOCK_UPLOAD_PATH}${OTHER_ACCOUNT.accountId}/B`));
    puts[0]!.release();
    expect((await answer).status).toBe(201);
  });
});
