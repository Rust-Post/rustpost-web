import { MethodError } from "./errors.ts";
import { Http, type HttpOptions } from "./http.ts";
import {
  CORE_CAPABILITY,
  MAIL_CAPABILITY,
  type Id,
  type Invocation,
  type JmapRequest,
  type JmapResponse,
  type MethodMap,
  type MethodName,
  type ResultReference,
  type Session,
} from "./types.ts";

export interface JmapClientOptions extends HttpOptions {
  /** Where the session resource lives. */
  sessionUrl?: string;
}

/** A handle for one method call in a batch, used to read its result or reference it. */
export class CallHandle<M extends MethodName> {
  readonly method: M;
  readonly callId: string;

  constructor(method: M, callId: string) {
    this.method = method;
    this.callId = callId;
  }

  /** A result reference (RFC 8620 §3.7) to a JSON pointer in this call's response. */
  ref(path: string): ResultReference {
    return { resultOf: this.callId, name: this.method, path };
  }
}

/** The responses of one batch. `get` throws a `MethodError` if that call failed. */
export class BatchResult {
  readonly sessionState: string;
  readonly #byCallId: Map<string, Invocation>;

  constructor(response: JmapResponse) {
    this.sessionState = response.sessionState;
    this.#byCallId = new Map();
    for (const invocation of response.methodResponses) {
      // Some methods answer with several invocations under one call id; the
      // first one with the method's own name (or "error") is the result.
      if (!this.#byCallId.has(invocation[2]) || invocation[0] === "error") {
        this.#byCallId.set(invocation[2], invocation);
      }
    }
  }

  get<M extends MethodName>(handle: CallHandle<M>): MethodMap[M]["response"] {
    const invocation = this.#byCallId.get(handle.callId);
    if (!invocation) {
      throw new MethodError(handle.method, handle.callId, {
        type: "serverFail",
        description: "No response for this call",
      });
    }
    const [name, args] = invocation;
    if (name === "error") {
      throw new MethodError(handle.method, handle.callId, args);
    }
    return args as unknown as MethodMap[M]["response"];
  }
}

export class Batch {
  readonly #client: JmapClient;
  readonly #calls: Invocation[] = [];

  constructor(client: JmapClient) {
    this.#client = client;
  }

  call<M extends MethodName>(method: M, args: MethodMap[M]["args"]): CallHandle<M> {
    const callId = `c${this.#calls.length}`;
    this.#calls.push([method, args as unknown as Record<string, unknown>, callId]);
    return new CallHandle(method, callId);
  }

  get size(): number {
    return this.#calls.length;
  }

  send(signal?: AbortSignal): Promise<BatchResult> {
    return this.#client.send(this.#calls, signal);
  }
}

/**
 * A small JMAP client for the RustMail server. Every POST carries the CSRF
 * header and sends cookies only to the same origin.
 */
export class JmapClient {
  readonly http: Http;
  readonly #sessionUrl: string;
  #session: Session | null = null;

  constructor(options: JmapClientOptions = {}) {
    this.http = new Http(options);
    this.#sessionUrl = options.sessionUrl ?? "/jmap/session";
  }

  /** Fetches the session resource once and caches it; `refresh` fetches it again. */
  async session(refresh = false): Promise<Session> {
    if (!this.#session || refresh) {
      this.#session = await this.http.get<Session>(this.#sessionUrl);
    }
    return this.#session;
  }

  /** The primary mail account id from the session. */
  async accountId(): Promise<Id> {
    const session = await this.session();
    const id = session.primaryAccounts[MAIL_CAPABILITY] ?? Object.keys(session.accounts)[0];
    if (!id) {
      throw new Error("The session has no mail account");
    }
    return id;
  }

  batch(): Batch {
    return new Batch(this);
  }

  async send(methodCalls: Invocation[], signal?: AbortSignal): Promise<BatchResult> {
    const session = await this.session();
    const request: JmapRequest = {
      using: [CORE_CAPABILITY, MAIL_CAPABILITY],
      methodCalls,
    };
    const response = await this.http.post<JmapResponse>(session.apiUrl, request, signal);
    if (this.#session && response.sessionState !== this.#session.state) {
      // The session changed (for example, new capabilities); fetch it lazily.
      this.#session = null;
    }
    return new BatchResult(response);
  }

  /** Convenience for a single call. */
  async call<M extends MethodName>(
    method: M,
    args: MethodMap[M]["args"],
    signal?: AbortSignal,
  ): Promise<MethodMap[M]["response"]> {
    const batch = this.batch();
    const handle = batch.call(method, args);
    const result = await batch.send(signal);
    return result.get(handle);
  }

  /** The URL that downloads a blob (RFC 8620 §6.2), expanded from the session template. */
  downloadUrl(
    session: Session,
    accountId: Id,
    blobId: Id,
    name: string,
    type: string,
  ): string {
    return this.http.url(
      expandUriTemplate(session.downloadUrl, { accountId, blobId, name, type }),
    );
  }
}

/** RFC 6570 level 1 expansion: `{name}` becomes the percent-encoded value. */
export function expandUriTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, key: string) =>
    key in values ? encodeURIComponent(values[key] ?? "") : match,
  );
}
