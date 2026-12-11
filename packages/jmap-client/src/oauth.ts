import { Http, type HttpOptions } from "./http.ts";

/** The query parameters of the `/oauth/authorize` page, as strings (mcp.md 6.2). */
export type OAuthRequest = Readonly<Record<string, string>>;

/**
 * Where a client's name comes from: `metadata` is a document served by the
 * host in the client id, `registered` is whatever the client said.
 */
export type OAuthClientKind = "metadata" | "registered" | (string & {});

/** The client of an authorization request. Every string in it is the client's own claim. */
export interface OAuthClient {
  id: string;
  name: string;
  uri?: string | null;
  kind: OAuthClientKind;
  /** The host the browser returns to after the decision. */
  redirectHost: string;
  /** The redirect goes to this computer: any local program can receive it. */
  loopback: boolean;
}

/** A valid authorization request, for the consent page to show. */
export interface OAuthConsent {
  client: OAuthClient;
  scopes: string[];
  resource: string;
}

/** Where the page must navigate: back to the client, with a code or an error. */
export interface OAuthRedirect {
  redirect: string;
}

export type OAuthAuthorizeAnswer = OAuthConsent | OAuthRedirect;

/**
 * Whether a check answer is a redirect. Takes any value: the answer is the
 * server's JSON as parsed, and a guard that threw on `null` would do so
 * inside the caller's success handler, where no rejection handler sees it.
 */
export function isOAuthRedirect(answer: unknown): answer is OAuthRedirect {
  return typeof answer === "object" && answer !== null && typeof (answer as Partial<OAuthRedirect>).redirect === "string";
}

/** The user's decision; an approval names the scopes left ticked. */
export type OAuthDecision = { approve: true; scopes: readonly string[] } | { approve: false };

export interface OAuthGrantClient {
  /** For a `metadata` client, the https address of its document: its host is who publishes the app. */
  id: string;
  name: string;
  uri?: string | null;
  kind: OAuthClientKind;
}

/** An app the user connected (mcp.md 6.3). Times are Unix seconds. */
export interface OAuthGrant {
  id: string;
  client: OAuthGrantClient;
  scopes: string[];
  createdAt: number;
  /** Null when the app has never used its access. */
  lastUsedAt: number | null;
  /** How many notes of the app's client are in the notes folder (virtual-folders.md 7). Absent on older servers. */
  notes?: number;
}

/**
 * A client that still has notes in the notes folder but no grant on the
 * account (its access was removed without its notes, or ended): its notes
 * can be deleted on their own (virtual-folders.md 7).
 */
export interface OAuthNoteAuthor {
  clientId: string;
  clientName: string;
  notes: number;
}

/** The answer of the grant list: the grants, newest first, and the account they belong to. */
export interface OAuthGrantList {
  accountId: string;
  grants: OAuthGrant[];
  /** Absent on servers without notes. */
  noteAuthors?: OAuthNoteAuthor[];
}

/**
 * The consent and connected-apps endpoints under `/api/oauth` (mcp.md 6).
 * They identify the user by the cookie session; none takes a credential.
 */
export class OAuthApi {
  readonly #http: Http;

  constructor(options: HttpOptions = {}) {
    this.#http = new Http(options);
  }

  /** Validates the request. Fails with an `oauth.*` problem when nothing may be shown or redirected. */
  authorizeCheck(request: OAuthRequest, signal?: AbortSignal): Promise<OAuthAuthorizeAnswer> {
    return this.#http.post<OAuthAuthorizeAnswer>("/api/oauth/authorize/check", { request }, signal);
  }

  /**
   * Sends the user's decision (mcp.md 6.2). `accountId` is the account the
   * page showed (`Me.accountId`): the cookie is whatever session the browser
   * holds now, which another tab may have replaced, so the server refuses
   * with 409 `oauth.account_changed` when they differ. That binding is part
   * of the server's decide contract, not something the client can enforce.
   */
  authorizeDecide(request: OAuthRequest, accountId: string, decision: OAuthDecision, signal?: AbortSignal): Promise<OAuthRedirect> {
    const body = decision.approve ? { request, accountId, approve: true, scopes: [...decision.scopes] } : { request, accountId, approve: false };
    return this.#http.post<OAuthRedirect>("/api/oauth/authorize/decide", body, signal);
  }

  /**
   * The address of the MCP endpoint, as the server names it in its public
   * protected-resource document (mcp.md 4.1). It is what tokens are issued
   * for, which the address in the browser need not be.
   */
  async mcpAddress(signal?: AbortSignal): Promise<string | null> {
    const document = await this.#http.get<{ resource?: unknown }>("/.well-known/oauth-protected-resource/mcp", signal);
    const resource = document && typeof document === "object" ? document.resource : null;
    if (typeof resource !== "string") return null;
    try {
      const url = new URL(resource);
      return url.protocol === "https:" || url.protocol === "http:" ? resource : null;
    } catch {
      return null;
    }
  }

  /**
   * The apps the signed-in account connected, with that account (mcp.md
   * 6.3). The cookie is whatever session the browser holds now, which another
   * tab may have replaced: `accountId` says whose list the answer is, for the
   * page to check against the account it shows.
   */
  listGrants(signal?: AbortSignal): Promise<OAuthGrantList> {
    return this.#http.get<OAuthGrantList>("/api/oauth/grants", signal);
  }

  /**
   * Removes a grant and ends its tokens. Succeeds if it was already gone.
   * `accountId` is the account whose list showed the grant (`Me.accountId`,
   * as `listGrants` answered it): the server refuses with 409
   * `oauth.account_changed`, and removes nothing, when the cookie is another
   * account's now. As with `authorizeDecide`, only the server can check that.
   * `removeNotesOf`, the grant's client, also takes every note of that client
   * out of the notes folder, even when the grant was already gone; a note the
   * user also filed elsewhere stays there (virtual-folders.md 2, rules 5 and 6).
   */
  deleteGrant(id: string, accountId: string, signal?: AbortSignal, options: { removeNotesOf?: string } = {}): Promise<void> {
    const notes = options.removeNotesOf === undefined ? "" : `&removeNotes=true&clientId=${encodeURIComponent(options.removeNotesOf)}`;
    return this.#http.delete(`/api/oauth/grants/${encodeURIComponent(id)}?accountId=${encodeURIComponent(accountId)}${notes}`, signal);
  }

  /**
   * Takes the notes of a client without a grant (`noteAuthors`) out of the
   * notes folder, with the same rules and the same `accountId` check as
   * `deleteGrant`.
   */
  deleteNotes(clientId: string, accountId: string, signal?: AbortSignal): Promise<void> {
    return this.#http.delete(`/api/oauth/notes?accountId=${encodeURIComponent(accountId)}&clientId=${encodeURIComponent(clientId)}`, signal);
  }
}
