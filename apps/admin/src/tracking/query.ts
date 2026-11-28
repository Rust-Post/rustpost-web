import { TRACE_DIRECTIONS, TRACE_STATUSES, type TraceQuery } from "../api/tracking.ts";

/**
 * The tracking search as it lives in the URL (`/tracking?sender=…`), so a
 * search can be bookmarked and shared.
 *
 * | URL parameter | Meaning |
 * |---|---|
 * | `range` | `1h`, `24h`, `7d` or `30d` back from now; left out when it is the default |
 * | `from`, `until` | a custom range (RFC 3339, UTC); either one wins over `range` |
 * | `sender`, `recipient`, `direction`, `status`, `q`, `messageId` | as the API's parameters of the same name |
 * | `trace` | the id of the trace whose details are open |
 */
export const RANGES = ["1h", "24h", "7d", "30d"] as const;
export type RangeKey = (typeof RANGES)[number];
export type Range = RangeKey | "custom";

const RANGE_MS: Record<RangeKey, number> = {
  "1h": 3_600_000,
  "24h": 86_400_000,
  "7d": 7 * 86_400_000,
  "30d": 30 * 86_400_000,
};

export interface TrackingFilters {
  range: Range;
  /** Custom range, RFC 3339; "" for an open end. Only used when `range` is `custom`. */
  from: string;
  until: string;
  sender: string;
  recipient: string;
  /** "" for both. */
  direction: string;
  /** "" for any outcome. */
  status: string;
  /** Subject text. */
  q: string;
  messageId: string;
}

const TEXT_FIELDS = ["sender", "recipient", "q", "messageId"] as const;
/** The filters that are free text. */
export type TextFilter = (typeof TEXT_FIELDS)[number];

/**
 * A search for one Message-ID looks at everything the server keeps; any
 * other search starts with the last 24 hours.
 */
export function defaultRange(messageId: string): RangeKey {
  return messageId ? "30d" : "24h";
}

function isRange(value: string | null): value is RangeKey {
  return (RANGES as readonly string[]).includes(value ?? "");
}

/** A time from the URL as RFC 3339 in UTC, or "" when it is not a time. */
function time(value: string | null): string {
  if (!value) return "";
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? "" : new Date(ms).toISOString().replace(/\.000Z$/, "Z");
}

export function parseSearch(search: string): { filters: TrackingFilters; trace: string | null } {
  const params = new URLSearchParams(search);
  const text = (name: string) => (params.get(name) ?? "").trim();
  const from = time(params.get("from"));
  const until = time(params.get("until"));
  const messageId = text("messageId");
  const range = params.get("range");
  const direction = text("direction");
  const status = text("status");
  return {
    filters: {
      range: from || until ? "custom" : isRange(range) ? range : defaultRange(messageId),
      from,
      until,
      sender: text("sender"),
      recipient: text("recipient"),
      direction: (TRACE_DIRECTIONS as readonly string[]).includes(direction) ? direction : "",
      status: (TRACE_STATUSES as readonly string[]).includes(status) ? status : "",
      q: text("q"),
      messageId,
    },
    trace: text("trace") || null,
  };
}

/** The query string (without `?`) for these filters and the open trace. */
export function buildSearch(filters: TrackingFilters, trace: string | null = null): string {
  const params = new URLSearchParams();
  const messageId = filters.messageId.trim();
  const custom = filters.range === "custom" && Boolean(filters.from || filters.until);
  if (custom) {
    if (filters.from) params.set("from", filters.from);
    if (filters.until) params.set("until", filters.until);
  } else {
    const range = filters.range === "custom" ? defaultRange(messageId) : filters.range;
    if (range !== defaultRange(messageId)) params.set("range", range);
  }
  for (const name of TEXT_FIELDS) {
    const value = filters[name].trim();
    if (value) params.set(name, value);
  }
  if (filters.direction) params.set("direction", filters.direction);
  if (filters.status) params.set("status", filters.status);
  if (trace) params.set("trace", trace);
  return params.toString();
}

/** What to ask the API: a preset range counts back from `now`. */
export function apiQuery(filters: TrackingFilters, now: number): TraceQuery {
  const query: TraceQuery = {};
  if (filters.range === "custom") {
    if (filters.from) query.from = filters.from;
    if (filters.until) query.until = filters.until;
  } else {
    query.from = new Date(now - RANGE_MS[filters.range]).toISOString().replace(/\.\d{3}Z$/, "Z");
  }
  if (filters.sender) query.sender = filters.sender;
  if (filters.recipient) query.recipient = filters.recipient;
  if (filters.direction) query.direction = filters.direction;
  if (filters.status) query.status = filters.status;
  if (filters.messageId) query.messageId = filters.messageId;
  if (filters.q) query.q = filters.q;
  return query;
}

/** RFC 3339 → the value of an `<input type="datetime-local">` (local time). */
export function toLocalInput(iso: string): string {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The value of an `<input type="datetime-local">` → RFC 3339 in UTC, or "". */
export function fromLocalInput(value: string): string {
  return time(value);
}
