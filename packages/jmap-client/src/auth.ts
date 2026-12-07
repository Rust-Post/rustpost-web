import { Http, type HttpOptions } from "./http.ts";
import type { Me } from "./types.ts";

/** The cookie-session endpoints under `/api/auth`. */
export class AuthApi {
  readonly #http: Http;

  constructor(options: HttpOptions = {}) {
    this.#http = new Http(options);
  }

  login(username: string, password: string, signal?: AbortSignal): Promise<Me> {
    return this.#http.post<Me>("/api/auth/login", { username, password }, signal);
  }

  async logout(signal?: AbortSignal): Promise<void> {
    await this.#http.post<void>("/api/auth/logout", {}, signal);
  }

  me(signal?: AbortSignal): Promise<Me> {
    return this.#http.get<Me>("/api/auth/me", signal);
  }
}
