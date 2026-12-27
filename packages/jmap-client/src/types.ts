/**
 * The subset of JMAP (RFC 8620 core, RFC 8621 mail) that the RustPost server
 * implements in v1. See `docs/web-api.md` in the server repository; the
 * calendar part is in `calendar.ts`, the contacts part in `contacts.ts`.
 */
import type {
  Calendar,
  CalendarEvent,
  CalendarEventGetArgs,
  CalendarEventQueryArgs,
  CalendarEventSetArgs,
  CalendarInviteActArgs,
  CalendarInviteActResponse,
  CalendarInviteGetArgs,
  CalendarInviteGetResponse,
  CalendarSetArgs,
  FreeBusyGetArgs,
  FreeBusyGetResponse,
  ParticipantIdentity,
  Principal,
  PrincipalQueryArgs,
} from "./calendar.ts";
import type {
  AddressBook,
  AddressBookSetArgs,
  ContactCard,
  ContactCardGetArgs,
  ContactCardImportArgs,
  ContactCardQueryArgs,
  ContactCardSetArgs,
  ContactGroupExpandArgs,
  ContactIndexGetArgs,
  ContactKeyGetArgs,
  ContactKeyGetResponse,
  Expansion,
  ImportReport,
  LetterIndex,
  RecipientForgetArgs,
  RecipientForgetResponse,
  RecipientSuggestArgs,
  RecipientSuggestResponse,
} from "./contacts.ts";
import type { SieveMethods } from "./sieve.ts";
import type { CryptoMethodMap, EmailSecurity } from "./crypto.ts";
import type { NoteMethodMap } from "./notes.ts";

export type Id = string;
export type UTCDate = string;

export const CORE_CAPABILITY = "urn:ietf:params:jmap:core";
export const MAIL_CAPABILITY = "urn:ietf:params:jmap:mail";
/** Needed in `using` for `Identity/*` and `EmailSubmission/*` (webmail v2). */
export const SUBMISSION_CAPABILITY = "urn:ietf:params:jmap:submission";

export interface Account {
  name: string;
  isPersonal: boolean;
  isReadOnly: boolean;
  accountCapabilities: Record<string, unknown>;
}

export interface Session {
  capabilities: Record<string, unknown>;
  accounts: Record<Id, Account>;
  primaryAccounts: Record<string, Id>;
  username: string;
  apiUrl: string;
  downloadUrl: string;
  uploadUrl: string;
  eventSourceUrl: string;
  state: string;
}

export type MailboxRole = "inbox" | "archive" | "drafts" | "junk" | "sent" | "trash";

export interface MailboxRights {
  mayReadItems: boolean;
  mayAddItems: boolean;
  mayRemoveItems: boolean;
  maySetSeen: boolean;
  maySetKeywords: boolean;
  mayCreateChild: boolean;
  mayRename: boolean;
  mayDelete: boolean;
  maySubmit: boolean;
}

export interface Mailbox {
  id: Id;
  name: string;
  parentId: Id | null;
  role: MailboxRole | null;
  sortOrder: number;
  totalEmails: number;
  unreadEmails: number;
  totalThreads: number;
  unreadThreads: number;
  myRights: MailboxRights;
  isSubscribed: boolean;
  /**
   * The notes folder, where an assistant's notes land (docs/virtual-folders.md
   * 7). Its `role` is null. Only on servers with the notes capability.
   */
  isNotes?: boolean;
}

export interface EmailAddress {
  name: string | null;
  email: string;
}

export interface EmailBodyPart {
  partId: string | null;
  blobId: Id | null;
  size: number;
  name: string | null;
  type: string;
  charset: string | null;
  disposition: string | null;
  cid: string | null;
}

export interface EmailBodyValue {
  value: string;
  isEncodingProblem: boolean;
  isTruncated: boolean;
}

export type Keyword = "$seen" | "$answered" | "$flagged" | "$draft" | (string & {});

export interface Email {
  id: Id;
  blobId: Id;
  threadId: Id;
  mailboxIds: Record<Id, true>;
  keywords: Partial<Record<Keyword, true>>;
  size: number;
  receivedAt: UTCDate;
  messageId: string[] | null;
  inReplyTo: string[] | null;
  references: string[] | null;
  sender: EmailAddress[] | null;
  from: EmailAddress[] | null;
  to: EmailAddress[] | null;
  cc: EmailAddress[] | null;
  bcc: EmailAddress[] | null;
  replyTo: EmailAddress[] | null;
  subject: string | null;
  sentAt: UTCDate | null;
  hasAttachment: boolean;
  preview: string;
  textBody: EmailBodyPart[];
  htmlBody: EmailBodyPart[];
  attachments: EmailBodyPart[];
  bodyValues: Record<string, EmailBodyValue>;
  /** Only with the crypto capability in `using` (docs/crypto.md 5.2). */
  security?: EmailSecurity | null;
}

export type EmailProperty = keyof Email;

export interface Thread {
  id: Id;
  emailIds: Id[];
}

export interface Identity {
  id: Id;
  name: string;
  email: string;
  replyTo: EmailAddress[] | null;
  bcc: EmailAddress[] | null;
  textSignature: string;
  htmlSignature: string;
  mayDelete: boolean;
}

/** RFC 8620 §3.7. */
export interface ResultReference {
  resultOf: string;
  name: string;
  path: string;
}

export interface GetArgs<P extends string = string> {
  accountId: Id;
  ids?: Id[] | null;
  "#ids"?: ResultReference;
  properties?: P[];
}

export interface GetResponse<T> {
  accountId: Id;
  state: string;
  list: T[];
  notFound: Id[];
}

/** RFC 8621 §4.1.3 header forms; the server accepts `header:List-Id:asText` only (sieve.md 5.5). */
export type EmailHeaderProperty = "header:List-Id:asText";

export interface EmailGetArgs extends Omit<GetArgs<EmailProperty>, "properties"> {
  properties?: (EmailProperty | EmailHeaderProperty)[];
  bodyProperties?: (keyof EmailBodyPart)[];
  fetchTextBodyValues?: boolean;
  fetchHTMLBodyValues?: boolean;
  fetchAllBodyValues?: boolean;
  maxBodyValueBytes?: number;
}

export interface EmailFilter {
  inMailbox: Id;
  text?: string;
}

export interface Comparator {
  property: string;
  isAscending?: boolean;
}

export interface EmailQueryArgs {
  accountId: Id;
  filter: EmailFilter;
  sort?: Comparator[];
  position?: number;
  limit?: number;
  calculateTotal?: boolean;
}

export interface QueryResponse {
  accountId: Id;
  queryState: string;
  canCalculateChanges: boolean;
  position: number;
  ids: Id[];
  total?: number;
}

/** `Foo/changes` (RFC 8620 §5.2). */
export interface ChangesArgs {
  accountId: Id;
  sinceState: string;
  maxChanges?: number;
}

export interface ChangesResponse {
  accountId: Id;
  oldState: string;
  newState: string;
  hasMoreChanges: boolean;
  created: Id[];
  updated: Id[];
  destroyed: Id[];
}

/** `update` values are whole objects or patches such as `"keywords/$seen": true`. */
export type PatchObject = Record<string, unknown>;

export interface SetArgs {
  accountId: Id;
  ifInState?: string | null;
  create?: Record<Id, unknown>;
  update?: Record<Id, PatchObject>;
  destroy?: Id[];
}

export interface MailboxSetArgs extends SetArgs {
  /** Destroy the email that is only in a destroyed mailbox (default false). */
  onDestroyRemoveEmails?: boolean;
}

/** An address of the SMTP envelope (RFC 8621 §7). */
export interface EnvelopeAddress {
  email: string;
  parameters: Record<string, string | null> | null;
}

export interface Envelope {
  mailFrom: EnvelopeAddress;
  rcptTo: EnvelopeAddress[];
}

export interface EmailSubmissionCreate {
  identityId: Id;
  /** An email id, or `#creationId` of an email created earlier in the same request. */
  emailId: Id;
  envelope?: Envelope | null;
}

export interface EmailSubmission {
  id: Id;
  identityId: Id;
  emailId: Id;
  threadId?: Id;
  envelope: Envelope | null;
  sendAt: UTCDate;
  undoStatus: "pending" | "final" | "canceled";
  deliveryStatus: Record<string, { smtpReply: string; delivered: string; displayed: string }> | null;
}

export interface EmailSubmissionSetArgs extends SetArgs {
  create?: Record<Id, EmailSubmissionCreate>;
  /** Keys are submission ids or `#creationId`s; values patch the submitted email. */
  onSuccessUpdateEmail?: Record<string, PatchObject>;
  onSuccessDestroyEmail?: string[];
}

/** RFC 8620 §6.1. */
export interface UploadResponse {
  accountId: Id;
  blobId: Id;
  type: string;
  size: number;
}

export interface SetError {
  type: string;
  description?: string;
  properties?: string[];
}

export interface SetResponse<T> {
  accountId: Id;
  oldState: string | null;
  newState: string;
  created: Record<Id, T> | null;
  updated: Record<Id, Partial<T> | null> | null;
  destroyed: Id[] | null;
  notCreated: Record<Id, SetError> | null;
  notUpdated: Record<Id, SetError> | null;
  notDestroyed: Record<Id, SetError> | null;
}

/** Argument and response types per method name. */
export interface MethodMap extends SieveMethods, CryptoMethodMap, NoteMethodMap {
  "Mailbox/get": { args: GetArgs<keyof Mailbox>; response: GetResponse<Mailbox> };
  "Email/query": { args: EmailQueryArgs; response: QueryResponse };
  "Email/get": { args: EmailGetArgs; response: GetResponse<Email> };
  "Email/changes": { args: ChangesArgs; response: ChangesResponse };
  "Email/set": { args: SetArgs; response: SetResponse<Email> };
  "Thread/get": { args: GetArgs<keyof Thread>; response: GetResponse<Thread> };
  "Mailbox/set": { args: MailboxSetArgs; response: SetResponse<Mailbox> };
  "Identity/get": { args: GetArgs<keyof Identity>; response: GetResponse<Identity> };
  "Identity/set": { args: SetArgs; response: SetResponse<Identity> };
  "EmailSubmission/get": { args: GetArgs<keyof EmailSubmission>; response: GetResponse<EmailSubmission> };
  "EmailSubmission/set": { args: EmailSubmissionSetArgs; response: SetResponse<EmailSubmission> };
  "Calendar/get": { args: GetArgs<keyof Calendar>; response: GetResponse<Calendar> };
  "Calendar/set": { args: CalendarSetArgs; response: SetResponse<Calendar> };
  "CalendarEvent/query": { args: CalendarEventQueryArgs; response: QueryResponse };
  "CalendarEvent/get": { args: CalendarEventGetArgs; response: GetResponse<CalendarEvent> };
  "CalendarEvent/set": { args: CalendarEventSetArgs; response: SetResponse<CalendarEvent> };
  "ParticipantIdentity/get": { args: GetArgs<keyof ParticipantIdentity>; response: GetResponse<ParticipantIdentity> };
  "Principal/get": { args: GetArgs<keyof Principal>; response: GetResponse<Principal> };
  "Principal/query": { args: PrincipalQueryArgs; response: QueryResponse };
  "FreeBusy/get": { args: FreeBusyGetArgs; response: FreeBusyGetResponse };
  "CalendarInvite/get": { args: CalendarInviteGetArgs; response: CalendarInviteGetResponse };
  "CalendarInvite/act": { args: CalendarInviteActArgs; response: CalendarInviteActResponse };
  "AddressBook/get": { args: GetArgs<keyof AddressBook>; response: GetResponse<AddressBook> };
  "AddressBook/set": { args: AddressBookSetArgs; response: SetResponse<AddressBook> };
  "ContactCard/query": { args: ContactCardQueryArgs; response: QueryResponse };
  "ContactCard/get": { args: ContactCardGetArgs; response: GetResponse<ContactCard> };
  "ContactCard/set": { args: ContactCardSetArgs; response: SetResponse<ContactCard> };
  "ContactCard/import": { args: ContactCardImportArgs; response: ImportReport };
  "ContactIndex/get": { args: ContactIndexGetArgs; response: LetterIndex };
  "ContactGroup/expand": { args: ContactGroupExpandArgs; response: Expansion };
  "ContactKey/get": { args: ContactKeyGetArgs; response: ContactKeyGetResponse };
  "Recipient/suggest": { args: RecipientSuggestArgs; response: RecipientSuggestResponse };
  "Recipient/forget": { args: RecipientForgetArgs; response: RecipientForgetResponse };
}

export type MethodName = keyof MethodMap;

export type Invocation = [name: string, args: Record<string, unknown>, callId: string];

export interface JmapRequest {
  using: string[];
  methodCalls: Invocation[];
}

export interface JmapResponse {
  methodResponses: Invocation[];
  sessionState: string;
}

/** The `Me` document of `/api/auth/me` and `/api/auth/login`. */
export interface Me {
  accountId: Id;
  username: string;
  displayName: string;
  /** The account holds an admin role; the console is at `/admin/`. Absent on older servers. */
  admin?: boolean;
  /** AI access over MCP is enabled; Settings offers "Connected apps" (mcp.md 6.1). Absent when it is off. */
  mcp?: boolean;
  /**
   * Where an iPhone, iPad or Mac downloads this account's configuration
   * profile without signing in (autoconfig.md 5); Settings shows it as a QR
   * code. Absent when autoconfiguration is off and on older servers.
   */
  appleProfileUrl?: string;
  /** That profile is signed with the server's certificate. Absent with the link and on servers that never sign it. */
  appleProfileSigned?: boolean;
}
