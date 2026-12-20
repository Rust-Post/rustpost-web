import type { EngineTrace } from "./engine.ts";
import { request } from "./http.ts";

/**
 * The tracking center and the log of the admin API contract (server
 * docs/admin-api.md, "Tracking center and logs").
 */

export type TraceDirection = "inbound" | "outbound";
/**
 * `discarded`: every recipient's mail filter discarded or refused the message (docs/sieve.md 3.9).
 * `quarantined`: the content filter holds it (docs/spam-engine.md 6).
 */
export type TraceStatus = "delivered" | "junk" | "quarantined" | "rejected" | "deferred" | "queued" | "bounced" | "discarded";

export const TRACE_DIRECTIONS: readonly TraceDirection[] = ["inbound", "outbound"];
export const TRACE_STATUSES: readonly TraceStatus[] = ["delivered", "junk", "quarantined", "rejected", "deferred", "queued", "bounced", "discarded"];

export interface TraceSummary {
  /** 32 hex digits. */
  id: string;
  /** When the message arrived or was submitted. */
  time: string;
  direction: TraceDirection | (string & {});
  status: TraceStatus | (string & {});
  /** Envelope sender, lowercase; "" for a bounce. */
  sender: string;
  recipients: string[];
  subject: string | null;
  /** Without <>. */
  messageId: string | null;
  /** Bytes; null when no message was received. */
  size: number | null;
  /** Inbound mail the filter scored, else null. */
  spamScore: number | null;
  /** Outbound: the id the client got in "250 queued as". */
  queueId: string | null;
}

export interface TraceClient {
  ip: string;
  helo: string;
  tls: boolean;
}

export interface Delivery {
  recipient: string;
  status: TraceStatus | (string & {});
  /** The last SMTP reply about this recipient; null while queued. */
  reply: string | null;
  /** Outbound and deferred: when the queue tries again. */
  nextAttemptAt: string | null;
}

export interface VerdictTest {
  name: string;
  score: number;
}

export interface Verdict {
  /** accept | junk | quarantine | reject | tempfail */
  action: string;
  /** dmarc-reject | dmarc-quarantine | spf-fail | dnsbl | score; null for accept. */
  reason: string | null;
  score: number;
  tests: VerdictTest[];
  spf: { result: string; domain: string } | null;
  /** One per signature. */
  dkim: { result: string; domain: string; selector: string }[];
  dmarc: { result: string; domain: string; policy: string } | null;
  /** The blocklist zone that lists the client, or null. */
  dnsbl: string | null;
  /** The content filter's part: analyzers, signals, each recipient's decision (docs/spam-engine.md 6). */
  engine?: EngineTrace | null;
}

interface EventBase {
  time: string;
  /** null when the event is about the whole message. */
  recipient: string | null;
}

/** The TLS of a delivery attempt: details, `false` for plaintext, null when there was no session. */
export type AttemptTls = { version: string; verified: boolean | null } | false | null;

export type TraceEvent =
  | (EventBase & { kind: "received"; clientIp: string; helo: string; tls: boolean })
  | (EventBase & { kind: "filtered"; action: string; score: number })
  /** `mailbox` is the folder's role (`inbox`, `junk`, `trash`, `archive`, …) or `other`; `path` the folder's path. */
  | (EventBase & { kind: "delivered"; mailbox: string; path?: string | null })
  | (EventBase & { kind: "rejected"; stage: string; reason: string; reply: string })
  | (EventBase & { kind: "deferred"; reply: string })
  /** The content filter holds the message for this recipient. */
  | (EventBase & { kind: "quarantined" })
  | (EventBase & { kind: "submitted"; account: string; source: string; clientIp: string | null; tls: boolean })
  | (EventBase & { kind: "queued"; queueId: string })
  | (EventBase & {
      kind: "attempt";
      result: string;
      local: boolean;
      remoteHost: string | null;
      remoteIp: string | null;
      tls: AttemptTls;
      /**
       * The TLS policy of the host the transaction ran with or, when none did,
       * the last one decided (a host passed over before that leaves it as it
       * was): `opportunistic`, `dane`, `dane-encrypt-only`, `required`
       * (an enforced MTA-STS policy), `mta-sts-testing`, `smarthost`, or
       * `dane-fail: <why>` and `mta-sts-fail: <why>` (docs/dane.md 4,
       * docs/mta-sts.md 5). null when local or
       * when no host was tried; absent in traces written before DANE.
       */
      tlsPolicy?: string | null;
      reply: string | null;
      nextAttemptAt: string | null;
    })
  | (EventBase & { kind: "dsn"; notice: string; to: string })
  /** What a recipient's mail filter decided (docs/sieve.md 3.9). */
  | (EventBase & {
      kind: "sieve";
      /** The script's name; null when none ran. */
      script: string | null;
      /** kept | filed | discarded | rejected | error | skipped */
      result: string;
      mailboxes: SieveMailbox[];
      /** Codes: missing_mailbox, create_limit, junk_kept, redirect_policy, redirect_limit, redirect_daily_limit, redirect_junk, suspended, disabled. */
      notes: string[];
      /** `line 4, column 9: …`, or null. */
      error: string | null;
      steps: number | null;
    })
  /** Copies a filter forwarded; each copy has its own outbound trace. */
  | (EventBase & { kind: "redirected"; to: string[]; queueId: string | null })
  /** An automatic reply that was or was not sent. */
  | (EventBase & {
      kind: "autoreply";
      /** vacation_response | script */
      source: string;
      to: string | string[] | null;
      sent: boolean;
      /** Why not (docs/sieve.md 3.6); null when sent. */
      reason: string | null;
      queueId: string | null;
    });

export interface SieveMailbox {
  path: string;
  role: string | null;
}

export interface Trace extends TraceSummary {
  /** smtp | web */
  source: string;
  /** null for web. */
  client: TraceClient | null;
  /** Outbound: the login that submitted it. */
  account: string | null;
  /** null unless the inbound filter ran. */
  verdict: Verdict | null;
  /** One per recipient, in `recipients` order. */
  deliveries: Delivery[];
  /** Oldest first. Kinds this console does not know are ignored. */
  events: TraceEvent[];
}

/** The search of `GET /api/admin/tracking/messages`; everything is optional. */
export interface TraceQuery {
  from?: string;
  until?: string;
  sender?: string;
  recipient?: string;
  direction?: string;
  status?: string;
  messageId?: string;
  q?: string;
  limit?: number;
  cursor?: string | null;
}

/** The trace list has no `total`: counting would cost more than the page. */
export interface TracePage {
  items: TraceSummary[];
  nextCursor: string | null;
}

export type LogLevel = "error" | "warn" | "info" | "debug" | "trace";

export const LOG_LEVELS: readonly LogLevel[] = ["error", "warn", "info", "debug", "trace"];

export interface LogLine {
  seq: number;
  time: string;
  level: LogLevel | (string & {});
  /** The module that logged it. */
  target: string;
  message: string;
  fields: Record<string, string>;
}

export interface LogAnswer {
  /** Which process answered. */
  node: string;
  /** Lines the node's buffer holds. */
  capacity: number;
  /** `since` was not a position in this node's buffer: the answer starts over. */
  reset: boolean;
  /** Never null; pass it as `since`. */
  nextCursor: string;
  /** Oldest first. */
  items: LogLine[];
}

export interface LogQuery {
  since?: string | null;
  level?: string;
  target?: string;
  q?: string;
  limit?: number;
}

function search(params: object): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") query.set(name, String(value));
  }
  const text = query.toString();
  return text ? `?${text}` : "";
}

export const trackingApi = {
  messages: (query: TraceQuery = {}, signal?: AbortSignal) =>
    request<TracePage>("GET", `/api/admin/tracking/messages${search(query)}`, undefined, signal),
  message: (id: string, signal?: AbortSignal) =>
    request<Trace>("GET", `/api/admin/tracking/messages/${encodeURIComponent(id)}`, undefined, signal),
  logs: (query: LogQuery = {}, signal?: AbortSignal) => request<LogAnswer>("GET", `/api/admin/logs${search(query)}`, undefined, signal),
};
