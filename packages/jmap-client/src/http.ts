import { NetworkError, ProblemError, type ProblemDocument } from "./errors.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** The CSRF header that every state-changing request carries. */
export const CSRF_HEADER = "X-RustMail-Request";

export interface HttpOptions {
  /** Defaults to the global `fetch`, looked up at call time (so mocks can replace it). */
  fetch?: FetchLike;
  /** Prefix for relative paths; empty means same origin. */
  baseUrl?: string;
}

export class Http {
  readonly #fetch: FetchLike;
  readonly #baseUrl: string;

  constructor(options: HttpOptions = {}) {
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#baseUrl = options.baseUrl ?? "";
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
  async post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    const response = await this.#send(path, {
      method: "POST",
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
