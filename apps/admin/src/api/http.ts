import { CSRF_HEADER, NetworkError, ProblemError, type ProblemDocument } from "@rustpost/jmap-client";
import type { FieldError } from "./types.ts";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Same-origin JSON requests with the session cookie. Every state-changing
 * request carries the CSRF header (docs/web-api.md, "Common rules"); errors
 * become `ProblemError`s with the stable `code`.
 */
export async function request<T>(method: Method, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method !== "GET") headers[CSRF_HEADER] = "1";
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response: Response;
  try {
    response = await globalThis.fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new NetworkError(error);
  }
  if (!response.ok) throw await problemFrom(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/**
 * Sends a file as the request body (not JSON), with the CSRF header, and
 * reads a JSON answer. Failures are `ProblemError`s like `request`'s.
 */
export async function upload<T>(path: string, body: Blob, contentType: string, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await globalThis.fetch(path, {
      method: "POST",
      headers: { Accept: "application/json", [CSRF_HEADER]: "1", "Content-Type": contentType },
      body,
      credentials: "same-origin",
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new NetworkError(error);
  }
  if (!response.ok) throw await problemFrom(response);
  return (await response.json()) as T;
}

export async function problemFrom(response: Response): Promise<ProblemError> {
  let problem: ProblemDocument = {};
  if ((response.headers.get("Content-Type") ?? "").includes("json")) {
    try {
      const parsed: unknown = await response.json();
      if (parsed && typeof parsed === "object") problem = parsed as ProblemDocument;
    } catch {
      // A broken error body still has a status.
    }
  }
  const retry = Number(response.headers.get("Retry-After"));
  const error = new ProblemError(response.status, problem, Number.isFinite(retry) && retry > 0 ? retry : null);
  // 403 without a code is the admin check, not CSRF, on these endpoints.
  if (response.status === 403 && !problem.code) return new ProblemError(403, { ...problem, code: "admin.forbidden" });
  return error;
}

/** The field errors of a 422 `request.invalid` problem, or an empty list. */
export function fieldErrors(error: unknown): FieldError[] {
  if (!(error instanceof ProblemError)) return [];
  const errors = (error.problem as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return [];
  return errors.filter(
    (entry): entry is FieldError =>
      Boolean(entry) && typeof entry === "object" && typeof entry.field === "string" && typeof entry.code === "string",
  );
}

export function problemCode(error: unknown): string | null {
  return error instanceof ProblemError ? error.code : null;
}
