import { afterEach, describe, expect, it, vi } from "vitest";
import { NetworkError, ProblemError } from "./errors.ts";
import { CSRF_HEADER, Http } from "./http.ts";

/** Just enough of XMLHttpRequest for an upload: the test answers it. */
class FakeXhr {
  static last: FakeXhr | null = null;
  method = "";
  url = "";
  headers: Record<string, string> = {};
  body: unknown = null;
  status = 0;
  responseText = "";
  withCredentials = true;
  aborted = false;
  responseHeaders: Record<string, string> = {};
  upload: { onprogress: ((event: { loaded: number; total: number; lengthComputable: boolean }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  getResponseHeader(name: string) {
    return this.responseHeaders[name] ?? null;
  }
  send(body: unknown) {
    this.body = body;
  }
  done = false;
  abort() {
    this.aborted = true;
    // As a real one: once it is done, aborting it fires nothing.
    if (!this.done) this.onabort?.();
  }
  answer(status: number, body: string, headers: Record<string, string> = { "Content-Type": "application/json" }) {
    this.done = true;
    this.status = status;
    this.responseText = body;
    this.responseHeaders = headers;
    this.onload?.();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeXhr.last = null;
});

describe("upload by XMLHttpRequest", () => {
  const http = () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    return new Http({ uploadTransport: "xhr", baseUrl: "https://mail.example" });
  };

  it("posts the bytes with their type and the CSRF header, reports progress and answers the JSON", async () => {
    const progress = vi.fn();
    const body = new Blob(["abcd"]);
    const answer = http().upload<{ blobId: string }>("/jmap/upload/A1/", body, "text/plain", { onProgress: progress });
    const xhr = FakeXhr.last!;
    expect(xhr).toMatchObject({ method: "POST", url: "https://mail.example/jmap/upload/A1/", body });
    expect(xhr.headers).toMatchObject({ "Content-Type": "text/plain", [CSRF_HEADER]: "1" });
    xhr.upload.onprogress!({ loaded: 2, total: 4, lengthComputable: true });
    xhr.upload.onprogress!({ loaded: 3, total: 0, lengthComputable: false });
    expect(progress.mock.calls).toEqual([
      [2, 4],
      [3, 0],
    ]);
    xhr.answer(201, JSON.stringify({ blobId: "B1" }));
    await expect(answer).resolves.toEqual({ blobId: "B1" });
  });

  it("aborts the request when the signal is aborted", async () => {
    const abort = new AbortController();
    const answer = http().upload("/up", new Blob(["x"]), "", { signal: abort.signal });
    abort.abort();
    expect(FakeXhr.last!.aborted).toBe(true);
    await expect(answer).rejects.toMatchObject({ name: "AbortError" });
  });

  it("sends nothing for a signal that is aborted already", async () => {
    const abort = new AbortController();
    abort.abort();
    const answer = http().upload("/up", new Blob(["x"]), "", { signal: abort.signal });
    await expect(answer).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeXhr.last).toBeNull();
  });

  it("settles for an answer without a body, and for one that a Response cannot hold (review of #26)", async () => {
    const settle = (status: number) => {
      const answer = http().upload("/up", new Blob(["x"]), "");
      FakeXhr.last!.answer(status, "");
      return answer.catch((error: unknown) => error);
    };
    // No JSON in it: not an answer to an upload.
    for (const status of [204, 205]) expect(await settle(status), String(status)).toBeInstanceOf(Error);
    expect(await settle(304)).toMatchObject({ status: 304 });
    expect(await settle(304)).toBeInstanceOf(ProblemError);
    expect(await settle(600)).toBeInstanceOf(NetworkError);
  });

  it("fails with a network error when the connection fails", async () => {
    const answer = http().upload("/up", new Blob(["x"]), "");
    FakeXhr.last!.onerror!();
    await expect(answer).rejects.toBeInstanceOf(NetworkError);
  });

  it("fails with the problem the server answers, keeping its status", async () => {
    const answer = http().upload("/up", new Blob(["x"]), "");
    FakeXhr.last!.answer(413, JSON.stringify({ type: "urn:ietf:params:jmap:error:tooLarge" }), { "Content-Type": "application/problem+json" });
    const error = await answer.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProblemError);
    expect((error as ProblemError).status).toBe(413);
  });
});
