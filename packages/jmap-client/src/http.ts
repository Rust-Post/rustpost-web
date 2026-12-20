import { NetworkError, ProblemError, type ProblemDocument } from "./errors.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** The CSRF header that every state-changing request carries. */
export const CSRF_HEADER = "X-RustPost-Request";

export interface HttpOptions {
  /** Defaults to the global `fetch`, looked up at call time (so mocks can replace it). */
  fetch?: FetchLike;
  /** Prefix for relative paths; empty means same origin. */
  baseUrl?: string;
  /**
   * How uploads travel. `xhr` reports real progress (fetch cannot observe
   * upload progress); `fetch` goes through the replaceable `fetch` above, which
   * the mock and the tests need. Defaults to `fetch`.
   */
  uploadTransport?: "fetch" | "xhr";
}

export interface UploadOptions {
  signal?: AbortSignal;
  /** The account the blob is for; the primary mail account by default. */
  accountId?: string;
  /** Called with bytes sent and total bytes; `total` is 0 when unknown. */
  onProgress?: (loaded: number, total: number) => void;
}

export class Http {
  readonly #fetch: FetchLike;
  readonly #baseUrl: string;
  readonly #uploadTransport: "fetch" | "xhr";

  constructor(options: HttpOptions = {}) {
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#baseUrl = options.baseUrl ?? "";
    this.#uploadTransport = options.uploadTransport ?? "fetch";
  }

  url(path: string): string {
    return /^[a-z][a-z0-9+.-]*:/i.test(path) ? path : this.#baseUrl + path;
  }

  async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    const response = await this.#send(path, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal,
    });
    return (await response.json()) as T;
  }

  /** POST a JSON body. Resolves to `undefined` for 204 answers. */
  post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return this.#sendJson<T>("POST", path, body, signal);
  }

  /** PUT a JSON body (replaces a resource). Resolves to `undefined` for 204 answers. */
  put<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return this.#sendJson<T>("PUT", path, body, signal);
  }

  /** A state-changing request with a JSON body: carries the CSRF header. */
  async #sendJson<T>(method: "POST" | "PUT", path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    const response = await this.#send(path, {
      method,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        [CSRF_HEADER]: "1",
      },
      body: JSON.stringify(body),
      signal,
    });
    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }

  /** DELETE a resource; carries the CSRF header like every state-changing request. */
  async delete(path: string, signal?: AbortSignal): Promise<void> {
    await this.#send(path, {
      method: "DELETE",
      headers: { Accept: "application/json", [CSRF_HEADER]: "1" },
      signal,
    });
  }

  /**
   * POST raw bytes with their media type (RFC 8620 §6.1 upload). Carries the
   * CSRF header like every POST.
   */
  async upload<T>(path: string, body: Blob, type: string, options: UploadOptions = {}): Promise<T> {
    const contentType = type || "application/octet-stream";
    if (this.#uploadTransport === "xhr" && typeof XMLHttpRequest !== "undefined") {
      return this.#uploadXhr<T>(path, body, contentType, options);
    }
    options.onProgress?.(0, body.size);
    const response = await this.#send(path, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": contentType, [CSRF_HEADER]: "1" },
      body,
      signal: options.signal,
    });
    options.onProgress?.(body.size, body.size);
    return (await response.json()) as T;
  }

  #uploadXhr<T>(path: string, body: Blob, contentType: string, options: UploadOptions): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      // As fetch does: an aborted signal sends nothing.
      if (options.signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
      const xhr = new XMLHttpRequest();
      xhr.open("POST", this.url(path));
      xhr.withCredentials = false; // same origin: cookies go along anyway
      xhr.setRequestHeader("Accept", "application/json");
      xhr.setRequestHeader("Content-Type", contentType);
      xhr.setRequestHeader(CSRF_HEADER, "1");
      xhr.upload.onprogress = (event) => options.onProgress?.(event.loaded, event.lengthComputable ? event.total : 0);
      xhr.onerror = () => reject(new NetworkError(new Error("upload failed")));
      xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));
      xhr.onload = () => {
        // Whatever the answer, the promise settles: a throw here would leave it waiting for good.
        try {
          const headers = new Headers();
          const type = xhr.getResponseHeader("Content-Type");
          if (type) headers.set("Content-Type", type);
          const retry = xhr.getResponseHeader("Retry-After");
          if (retry) headers.set("Retry-After", retry);
          // A Response cannot have a body with these statuses. One it cannot hold at all is a network error (below).
          const body = [204, 205, 304].includes(xhr.status) ? null : xhr.responseText;
          const response = new Response(body, { status: xhr.status, headers });
          if (!response.ok) {
            void problemFrom(response).then(reject, reject);
            return;
          }
          response.json().then((value) => resolve(value as T), reject);
        } catch (error) {
          reject(new NetworkError(error));
        }
      };
      options.signal?.addEventListener("abort", () => xhr.abort(), { once: true });
      xhr.send(body);
    });
  }

  async #send(path: string, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await this.#fetch(this.url(path), {
        ...init,
        credentials: "same-origin",
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw error;
      }
      throw new NetworkError(error);
    }
    if (!response.ok) {
      throw await problemFrom(response);
    }
    return response;
  }
}

async function problemFrom(response: Response): Promise<ProblemError> {
  let problem: ProblemDocument = {};
  const type = response.headers.get("Content-Type") ?? "";
  if (type.includes("json")) {
    try {
      const parsed: unknown = await response.json();
      if (parsed && typeof parsed === "object") {
        problem = parsed as ProblemDocument;
      }
    } catch {
      // A broken error body still has a status.
    }
  }
  const retry = Number(response.headers.get("Retry-After"));
  return new ProblemError(response.status, problem, Number.isFinite(retry) && retry > 0 ? retry : null);
}
