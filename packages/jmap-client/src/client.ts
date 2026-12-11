import {
  CALENDARS_CAPABILITY,
  PRINCIPALS_CAPABILITY,
  RUSTPOST_CALENDARS_CAPABILITY,
  type CalendarAccountCapability,
} from "./calendar.ts";
import { CONTACTS_CAPABILITY, RUSTPOST_CONTACTS_CAPABILITY, type ContactsAccountCapability } from "./contacts.ts";
import { CRYPTO_CAPABILITY } from "./crypto.ts";
import { MethodError } from "./errors.ts";
import { RUSTPOST_SIEVE_CAPABILITY, SIEVE_CAPABILITY, SIEVE_SCRIPT_EXTRA_PROPERTIES, VACATION_CAPABILITY } from "./sieve.ts";
import { Http, type HttpOptions } from "./http.ts";
import { NOTES_CAPABILITY } from "./notes.ts";
import {
  CORE_CAPABILITY,
  MAIL_CAPABILITY,
  SUBMISSION_CAPABILITY,
  type Id,
  type Invocation,
  type JmapRequest,
  type JmapResponse,
  type MethodMap,
  type MethodName,
  type ResultReference,
  type Session,
  type UploadResponse,
} from "./types.ts";
import type { UploadOptions } from "./http.ts";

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
  readonly #all: Invocation[];

  constructor(response: JmapResponse) {
    this.sessionState = response.sessionState;
    this.#byCallId = new Map();
    this.#all = response.methodResponses;
    for (const invocation of response.methodResponses) {
      // Some methods answer with several invocations under one call id; the
      // first one is the result. An error after it is the implicit call's.
      if (!this.#byCallId.has(invocation[2])) {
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

  /**
   * An extra response a call produced under its own call id, such as the
   * implicit `Email/set` after `EmailSubmission/set` with `onSuccessUpdateEmail`
   * (RFC 8621 §7.5). Undefined when there is none.
   */
  implicit<N extends MethodName>(handle: CallHandle<MethodName>, name: N): MethodMap[N]["response"] | undefined {
    const invocation = this.#all.find(([method, , callId]) => callId === handle.callId && method === name && name !== handle.method);
    return invocation ? (invocation[1] as unknown as MethodMap[N]["response"]) : undefined;
  }
}

/**
 * The capabilities a request needs: core and mail always, submission when it
 * calls `Identity/*` or `EmailSubmission/*` (the server refuses those without
 * it), the calendar capabilities for the calendar methods (calendar.md 5.1),
 * the contacts capabilities for the contacts methods (contacts.md 5.1),
 * and the filter capabilities for the filter methods (sieve.md 7.12). The
 * RustPost filter capability goes along with `SieveRun/*`, with a
 * `SieveScript/get` that asks for (or does not limit) the extra properties,
 * with `SieveScript/validate` (for its warnings) and with `VacationResponse/*`
 * (for `replyIntervalDays`). The crypto capability goes along with the
 * crypto methods and with `Email/get` asking for `security` (crypto.md 5.1).
 * The notes capability goes along with `Note/*` (virtual-folders.md 7).
 */
export function capabilitiesFor(methodCalls: Invocation[]): string[] {
  const using = [CORE_CAPABILITY, MAIL_CAPABILITY];
  const calls = (...prefixes: string[]) => methodCalls.some(([name]) => prefixes.some((prefix) => name.startsWith(prefix)));
  if (calls("Identity/", "EmailSubmission/")) using.push(SUBMISSION_CAPABILITY);
  if (calls("Calendar/", "CalendarEvent/", "ParticipantIdentity/")) using.push(CALENDARS_CAPABILITY);
  if (calls("Principal/")) using.push(PRINCIPALS_CAPABILITY);
  if (calls("FreeBusy/", "CalendarInvite/")) using.push(RUSTPOST_CALENDARS_CAPABILITY);
  if (calls("AddressBook/", "ContactCard/")) using.push(CONTACTS_CAPABILITY);
  if (calls("Recipient/", "ContactGroup/", "ContactIndex/", "ContactKey/", "ContactCard/import")) using.push(RUSTPOST_CONTACTS_CAPABILITY);
  if (calls("SieveScript/")) using.push(SIEVE_CAPABILITY);
  if (calls("VacationResponse/")) using.push(VACATION_CAPABILITY);
  if (calls("Note/")) using.push(NOTES_CAPABILITY);
  const extras = methodCalls.some(([name, args]) => {
    if (name === "SieveScript/get") {
      const properties = args.properties;
      return !Array.isArray(properties) || properties.some((property) => (SIEVE_SCRIPT_EXTRA_PROPERTIES as readonly unknown[]).includes(property));
    }
    return name === "SieveScript/validate" || name.startsWith("SieveRun/") || name.startsWith("VacationResponse/");
  });
  if (extras) using.push(RUSTPOST_SIEVE_CAPABILITY);
  // The crypto methods, and `Email/get` asking for `security` (crypto.md 5.2).
  const wantsSecurity = methodCalls.some(([name, args]) => name === "Email/get" && Array.isArray(args.properties) && args.properties.includes("security"));
  if (wantsSecurity || calls("CryptoKey/", "PeerKey/", "KeyLookup/", "CryptoSettings/", "CryptoPki/", "CryptoTrust/")) using.push(CRYPTO_CAPABILITY);
  return using;
}

/** An account of the session that holds calendars: the own one or one a sharer opened to the user. */
export interface CalendarAccount {
  id: Id;
  /** The owner's login. */
  name: string;
  isPersonal: boolean;
  isReadOnly: boolean;
  capability: CalendarAccountCapability;
}

/**
 * The accounts with calendars, the user's own first, then one per user who
 * shares calendars with them (calendar.md 5.1), by name.
 */
export function calendarAccounts(session: Session): CalendarAccount[] {
  const own = session.primaryAccounts[CALENDARS_CAPABILITY];
  return Object.entries(session.accounts)
    .flatMap(([id, account]) => {
      const capability = account.accountCapabilities[CALENDARS_CAPABILITY] as CalendarAccountCapability | undefined;
      return capability ? [{ id, name: account.name, isPersonal: account.isPersonal, isReadOnly: account.isReadOnly, capability }] : [];
    })
    .sort((a, b) => Number(b.id === own) - Number(a.id === own) || Number(b.isPersonal) - Number(a.isPersonal) || a.name.localeCompare(b.name));
}

/** An account of the session that holds address books (contacts.md 5.1). */
export interface ContactsAccount {
  id: Id;
  /** The owner's login, or the server's name for the directory. */
  name: string;
  kind: "own" | "shared" | "directory";
  isReadOnly: boolean;
  capability: ContactsAccountCapability;
}

/**
 * The accounts with address books: the user's own first, then one per user
 * who shares a book with them (by name), then the organization's directory.
 * Accounts that only carry calendars are left out.
 */
export function contactsAccounts(session: Session): ContactsAccount[] {
  const own = session.primaryAccounts[CONTACTS_CAPABILITY];
  const rustpost = own ? (session.accounts[own]?.accountCapabilities[RUSTPOST_CONTACTS_CAPABILITY] as { directoryAccountId?: string } | undefined) : undefined;
  const directory = rustpost?.directoryAccountId;
  const rank = { own: 0, shared: 1, directory: 2 } as const;
  return Object.entries(session.accounts)
    .flatMap(([id, account]): ContactsAccount[] => {
      const capability = account.accountCapabilities[CONTACTS_CAPABILITY] as ContactsAccountCapability | undefined;
      if (!capability) return [];
      const kind = id === own ? "own" : id === directory ? "directory" : account.isPersonal ? "own" : "shared";
      return [{ id, name: account.name, kind, isReadOnly: account.isReadOnly, capability }];
    })
    .sort((a, b) => rank[a.kind] - rank[b.kind] || a.name.localeCompare(b.name));
}

function mailAccountId(session: Session): Id {
  const id = session.primaryAccounts[MAIL_CAPABILITY] ?? Object.keys(session.accounts)[0];
  if (!id) {
    throw new Error("The session has no mail account");
  }
  return id;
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
 * A small JMAP client for the RustPost server. Every POST carries the CSRF
 * header and sends cookies only to the same origin.
 */
export class JmapClient {
  readonly http: Http;
  readonly #sessionUrl: string;
  #session: Session | null = null;
  /** Counts `forgetSession` calls: an answer asked for before one is not kept after it. */
  #forgotten = 0;

  constructor(options: JmapClientOptions = {}) {
    this.http = new Http(options);
    this.#sessionUrl = options.sessionUrl ?? "/jmap/session";
  }

  /** Fetches the session resource once and caches it; `refresh` fetches it again. */
  async session(refresh = false, signal?: AbortSignal): Promise<Session> {
    if (!this.#session || refresh) {
      const forgotten = this.#forgotten;
      const session = await this.http.get<Session>(this.#sessionUrl, signal);
      // Asked for before `forgetSession`: it may be the account's before, so only this caller gets it.
      if (forgotten !== this.#forgotten) return session;
      this.#session = session;
    }
    return this.#session;
  }

  /**
   * Drops the cached session: the next use fetches it for whoever is signed
   * in then. A fetch still on its way is not cached when it answers.
   */
  forgetSession(): void {
    this.#session = null;
    this.#forgotten += 1;
  }

  /** The primary mail account id from the session. */
  async accountId(): Promise<Id> {
    return mailAccountId(await this.session());
  }

  batch(): Batch {
    return new Batch(this);
  }

  async send(methodCalls: Invocation[], signal?: AbortSignal): Promise<BatchResult> {
    const session = await this.session(false, signal);
    const request: JmapRequest = {
      using: capabilitiesFor(methodCalls),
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

  /** Uploads a file to the session's `uploadUrl` (RFC 8620 §6.1). */
  async upload(body: Blob, type: string, options: UploadOptions = {}): Promise<UploadResponse> {
    const session = await this.session(false, options.signal);
    const accountId = options.accountId ?? mailAccountId(session);
    const path = expandUriTemplate(session.uploadUrl, { accountId });
    return this.http.upload<UploadResponse>(path, body, type, options);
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
