/**
 * Mail filters: JMAP for Sieve Scripts (RFC 9661), the vacation response of
 * RFC 8621 §8, and the RustPost `SieveRun` objects. See section 5 of
 * `docs/sieve.md` in the server repository.
 */
import type { GetArgs, GetResponse, Id, SetArgs, SetError, SetResponse, Session, UTCDate } from "./types.ts";

/** Needed in `using` for `SieveScript/*`. */
export const SIEVE_CAPABILITY = "urn:ietf:params:jmap:sieve";
/** Needed in `using` for `VacationResponse/*`. */
export const VACATION_CAPABILITY = "urn:ietf:params:jmap:vacationresponse";
/** Needed for `SieveRun/*` and the RustPost extra properties. */
export const RUSTPOST_SIEVE_CAPABILITY = "https://rustpost.org/ns/jmap/sieve";

/** `accountCapabilities["urn:ietf:params:jmap:sieve"]` (RFC 9661 §1.3). */
export interface SieveAccountCapability {
  maxSizeScriptName: number;
  maxSizeScript: number | null;
  maxNumberScripts: number | null;
  maxNumberRedirects: number | null;
  sieveExtensions: string[];
  notificationMethods: string[] | null;
  externalLists: string[] | null;
}

export type RedirectPolicy = "any" | "local" | "off";

/** `accountCapabilities["https://rustpost.org/ns/jmap/sieve"]`. */
export interface RustPostSieveCapability {
  redirect: RedirectPolicy;
  maxRedirectsPerDay: number;
  /** An administrator paused the account's filters and out of office. */
  suspended: boolean;
  suspendReason: string | null;
  minReplyIntervalDays: number;
  maxReplyIntervalDays: number;
  maxRunMessages: number;
}

/** Properties that need the RustPost capability in `using`. */
export const SIEVE_SCRIPT_EXTRA_PROPERTIES = ["size", "updatedAt", "isGenerated", "errorCount", "lastError", "lastErrorAt"] as const;

export interface SieveScript {
  id: Id;
  name: string;
  /** `H<id>-<modseq>`: changes whenever the content does. */
  blobId: Id;
  isActive: boolean;
  // RustPost extras.
  size?: number;
  updatedAt?: UTCDate;
  isGenerated?: boolean;
  errorCount?: number;
  /** `line L, column C: …`, English. */
  lastError?: string | null;
  lastErrorAt?: UTCDate | null;
}

export type SieveScriptProperty = keyof SieveScript;

/** One error or warning, with a stable `code` the webmail translates. */
export interface SieveDiagnostic {
  line: number;
  column: number;
  code: string;
  /** English, for logs and unknown codes. */
  message: string;
}

/** A SetError of `SieveScript/set` or `SieveRun/set`; `invalidSieve` carries the diagnostics. */
export interface SieveSetError extends SetError {
  existingId?: Id;
  rustpostDiagnostics?: SieveDiagnostic[];
}

export interface SieveScriptSetArgs extends SetArgs {
  /** Id or `#creationId`. */
  onSuccessActivateScript?: Id | null;
  onSuccessDeactivateScript?: boolean;
}

export interface SieveScriptSetResponse extends Omit<SetResponse<SieveScript>, "notCreated" | "notUpdated" | "notDestroyed"> {
  notCreated: Record<Id, SieveSetError> | null;
  notUpdated: Record<Id, SieveSetError> | null;
  notDestroyed: Record<Id, SieveSetError> | null;
}

export interface SieveScriptQueryArgs {
  accountId: Id;
  filter?: { name?: string; isActive?: boolean };
  sort?: { property: "name" | "isActive"; isAscending?: boolean }[];
  position?: number;
  limit?: number;
}

export interface SieveScriptValidateArgs {
  accountId: Id;
  blobId: Id;
}

export interface SieveScriptValidateResponse {
  accountId: Id;
  error: SieveSetError | null;
  /** With the RustPost capability. */
  rustpostWarnings?: SieveDiagnostic[];
}

/** RFC 8621 §8; the id is always `singleton`. */
export interface VacationResponse {
  id: "singleton";
  isEnabled: boolean;
  fromDate: UTCDate | null;
  toDate: UTCDate | null;
  subject: string | null;
  textBody: string | null;
  htmlBody: null;
  /** RustPost: days between two replies to one sender, 1 to 30. */
  replyIntervalDays?: number;
}

export type SieveRunState = "queued" | "running" | "done" | "failed" | "cancelled";

export interface SieveRun {
  id: Id;
  mailboxId: Id;
  name: string;
  state: SieveRunState;
  total: number;
  processed: number;
  matched: number;
  /** `too_many_messages`, `mailbox_gone`. */
  error: string | null;
  createdAt: UTCDate;
  finishedAt: UTCDate | null;
}

export interface SieveRunCreate {
  mailboxId: Id;
  name: string;
  /** The one-rule Sieve script, inline. */
  script: string;
}

export interface SieveRunSetResponse extends Omit<SetResponse<SieveRun>, "notCreated"> {
  notCreated: Record<Id, SieveSetError> | null;
}

export interface SieveMethods {
  "SieveScript/get": { args: GetArgs<SieveScriptProperty>; response: GetResponse<SieveScript> };
  "SieveScript/set": { args: SieveScriptSetArgs; response: SieveScriptSetResponse };
  "SieveScript/query": { args: SieveScriptQueryArgs; response: { accountId: Id; queryState: string; canCalculateChanges: boolean; position: number; ids: Id[]; total?: number } };
  "SieveScript/validate": { args: SieveScriptValidateArgs; response: SieveScriptValidateResponse };
  "VacationResponse/get": { args: GetArgs<keyof VacationResponse>; response: GetResponse<VacationResponse> };
  "VacationResponse/set": { args: SetArgs; response: SetResponse<VacationResponse> };
  "SieveRun/get": { args: GetArgs<keyof SieveRun>; response: GetResponse<SieveRun> };
  "SieveRun/set": { args: SetArgs & { create?: Record<Id, SieveRunCreate> }; response: SieveRunSetResponse };
}

/**
 * Whether the user's own account offers a capability. Filters and out of
 * office appear there only when the policy allows them (sieve.md 5.1).
 */
export function hasAccountCapability(session: Session, capability: string): boolean {
  return accountCapability(session, capability) !== undefined;
}

/** The capability object of the user's own account, or undefined. */
export function accountCapability<T = Record<string, unknown>>(session: Session, capability: string): T | undefined {
  const id = session.primaryAccounts[capability] ?? session.primaryAccounts["urn:ietf:params:jmap:mail"];
  if (!id) return undefined;
  return session.accounts[id]?.accountCapabilities[capability] as T | undefined;
}
