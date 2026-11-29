import {
  MAX_SUSPEND_REASON,
  REDIRECT_POLICIES,
  SIEVE_LIMITS,
  type DomainSieveSettings,
  type SieveSettings,
  type UserFilters,
} from "../api/sieve.ts";
import type { FieldError } from "../api/types.ts";
import type { Answer } from "./antispam.ts";

/**
 * The "Mail filters" part of the admin contract (server docs/sieve.md
 * section 6.1), in memory: server defaults, per-domain overrides and each
 * user's scripts, out of office and pause. Sample users:
 *
 * - ana@example.org and kenji@acme.example use the webmail's rules (Kenji
 *   is also out of office);
 * - bruno@example.org has a hand-written script that fails at delivery;
 * - chloe@example.org was paused by a server administrator.
 */

type Json = Record<string, unknown>;

interface StoredScript {
  name: string;
  content: string;
  active: boolean;
  updatedAt: string;
  errorCount: number;
  lastError: string | null;
  lastErrorAt: string | null;
}

interface UserState {
  scripts: StoredScript[];
  suspended: boolean;
  suspendedBy: string | null;
  suspendedAt: string | null;
  suspendReason: string | null;
  vacation: UserFilters["vacation"];
}

type DomainOverrides = Omit<DomainSieveSettings, "domain" | "effective">;

const LISTENER = "0.0.0.0:4190";

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const DAY = 86_400_000;

/** The marker of a script made by the webmail's rule editor (docs/sieve.md 5.7). */
function generated(rules: unknown[], code: string): string {
  const hash = "5b1f0c7e9d2a4b6c8e0f1a3b5c7d9e1f2a4b6c8d0e2f4a6b8c0d2e4f6a8b0c2d";
  return `# rustpost-rules v1 sha256=${hash}\r\n# ${JSON.stringify({ rules })}\r\n\r\n${code}`;
}

const NEWSLETTER_RULE = {
  id: "r7f3a",
  name: "Newsletters",
  enabled: true,
  match: "all",
  conditions: [{ field: "listId", op: "contains", value: "news.example.org" }],
  exceptions: [],
  actions: [{ type: "markRead" }, { type: "move", mailboxId: "M12", path: "Newsletters" }],
  stop: true,
};

const ANA_SCRIPT = generated(
  [NEWSLETTER_RULE],
  [
    'require ["fileinto", "imap4flags", "mailboxid"];',
    "",
    "# Rule 1: Newsletters",
    'if header :contains "list-id" "news.example.org" {',
    '    addflag "\\\\Seen";',
    '    fileinto :mailboxid "M12" "Newsletters";',
    "    stop;",
    "}",
    "",
  ].join("\r\n"),
);

const KENJI_SCRIPT = generated(
  [
    {
      id: "r02c1",
      name: "Invoices to accounting",
      enabled: true,
      match: "any",
      conditions: [
        { field: "subject", op: "contains", value: "invoice" },
        { field: "from", op: "contains", value: "billing@" },
      ],
      exceptions: [],
      actions: [{ type: "forward", to: ["accounting@acme.example"], keepCopy: true }],
      stop: false,
    },
  ],
  [
    'require ["copy"];',
    "",
    "# Rule 1: Invoices to accounting",
    'if anyof (header :contains "subject" "invoice", address :all :contains "from" "billing@") {',
    '    redirect :copy "accounting@acme.example";',
    "}",
    "",
  ].join("\r\n"),
);

const BRUNO_SCRIPT = [
  "# Filters from my old mail client",
  'require ["fileinto", "imap4flags", "variables"];',
  "",
  'if header :matches "subject" "[*]*" {',
  '    set "list" "${1}";',
  '    fileinto "Lists/${list}";',
  "}",
  "",
  'if address :domain "from" "partner.example" {',
  '    addflag "$partner";',
  '    fileinto "Partners";',
  "}",
  "",
].join("\r\n");

export class MockSieve {
  #now: () => number;
  #settings: Omit<SieveSettings, "listener"> = {
    enabled: true,
    manageSieve: true,
    maxScriptBytes: 65_536,
    maxScripts: 20,
    redirect: "any",
    maxRedirectsPerMessage: 4,
    maxRedirectsPerDay: 100,
    vacation: true,
  };
  #domains = new Map<string, DomainOverrides & { updatedAt: string }>();
  #users = new Map<string, UserState>();

  constructor(now: () => number) {
    this.#now = now;
    const at = now();
    this.#domains.set("example.org", { enabled: null, redirect: "local", maxRedirectsPerDay: null, vacation: null, updatedAt: iso(at - 20 * DAY) });
    this.#seed("ana@example.org", {
      scripts: [{ name: "rustpost-rules", content: ANA_SCRIPT, active: true, updatedAt: iso(at - 2 * DAY - 3_600_000), errorCount: 0, lastError: null, lastErrorAt: null }],
    });
    this.#seed("kenji@acme.example", {
      scripts: [{ name: "rustpost-rules", content: KENJI_SCRIPT, active: true, updatedAt: iso(at - 9 * DAY), errorCount: 0, lastError: null, lastErrorAt: null }],
      vacation: { enabled: true, fromDate: iso(Date.parse("2026-11-26T00:00:00Z")), toDate: iso(Date.parse("2026-12-05T00:00:00Z")), subject: "Out of office until 5 December" },
    });
    this.#seed("bruno@example.org", {
      scripts: [
        { name: "roundcube", content: BRUNO_SCRIPT, active: true, updatedAt: iso(at - 40 * DAY), errorCount: 3, lastError: 'line 6, column 5: folder "Lists/" does not exist', lastErrorAt: iso(at - 5 * 3_600_000) },
        { name: "old-filters", content: 'require "fileinto";\r\nfileinto "Old";\r\n', active: false, updatedAt: iso(at - 200 * DAY), errorCount: 0, lastError: null, lastErrorAt: null },
      ],
    });
    this.#seed("chloe@example.org", {
      scripts: [{ name: "rustpost-rules", content: ANA_SCRIPT, active: true, updatedAt: iso(at - 1 * DAY), errorCount: 0, lastError: null, lastErrorAt: null }],
      suspended: true,
      suspendedBy: "admin@rustpost.test",
      suspendedAt: iso(at - 3 * 3_600_000),
      suspendReason: "Forwarding loop with an outside address; paused while we look into it.",
    });
  }

  #seed(address: string, state: Partial<UserState>) {
    this.#users.set(address, { ...this.#empty(), ...state });
  }

  #empty(): UserState {
    return {
      scripts: [],
      suspended: false,
      suspendedBy: null,
      suspendedAt: null,
      suspendReason: null,
      vacation: { enabled: false, fromDate: null, toDate: null, subject: null },
    };
  }

  #user(address: string): UserState {
    let state = this.#users.get(address);
    if (!state) {
      state = this.#empty();
      this.#users.set(address, state);
    }
    return state;
  }

  /** Test helper: the stored state of a user's filters. */
  stateOf(address: string): Readonly<UserState> {
    return this.#user(address.toLowerCase());
  }

  settings(): SieveSettings {
    return { ...this.#settings, listener: LISTENER };
  }

  /** `GET` and `PATCH /api/admin/sieve/settings` (server admins only; the caller checks). */
  handleSettings(method: string, body: Json): Answer {
    if (method === "GET") return { status: 200, body: this.settings() };
    if (method !== "PATCH") return { status: 404 };
    const errors: FieldError[] = [];
    const next = { ...this.#settings };
    for (const [field, value] of Object.entries(body)) {
      switch (field) {
        case "enabled":
        case "manageSieve":
        case "vacation":
          if (typeof value !== "boolean") errors.push({ field, code: "value.invalid" });
          else next[field] = value;
          break;
        case "redirect":
          if (typeof value !== "string" || !(REDIRECT_POLICIES as readonly string[]).includes(value)) errors.push({ field, code: "value.invalid" });
          else next.redirect = value;
          break;
        case "maxScriptBytes":
        case "maxScripts":
        case "maxRedirectsPerMessage":
        case "maxRedirectsPerDay": {
          const code = numberError(value, SIEVE_LIMITS[field]);
          if (code) errors.push({ field, code });
          else next[field] = value as number;
          break;
        }
        default:
          errors.push({ field, code: "value.invalid" });
      }
    }
    if (errors.length > 0) return { status: 422, errors };
    this.#settings = next;
    return { status: 200, body: this.settings() };
  }

  domain(name: string): DomainSieveSettings {
    const overrides = this.#domains.get(name) ?? { enabled: null, redirect: null, maxRedirectsPerDay: null, vacation: null };
    const server = this.#settings;
    return {
      domain: name,
      enabled: overrides.enabled,
      redirect: overrides.redirect,
      maxRedirectsPerDay: overrides.maxRedirectsPerDay,
      vacation: overrides.vacation,
      effective: {
        enabled: overrides.enabled ?? server.enabled,
        redirect: overrides.redirect ?? server.redirect,
        maxRedirectsPerDay: overrides.maxRedirectsPerDay ?? server.maxRedirectsPerDay,
        vacation: overrides.vacation ?? server.vacation,
      },
    };
  }

  /** `GET .../domains/{name}/sieve` (server and domain admins) and `PATCH` (server admins; the caller checks roles). */
  handleDomain(method: string, name: string, body: Json): Answer {
    if (method === "GET") return { status: 200, body: this.domain(name) };
    if (method !== "PATCH") return { status: 404 };
    const current = this.domain(name);
    const next: DomainOverrides = { enabled: current.enabled, redirect: current.redirect, maxRedirectsPerDay: current.maxRedirectsPerDay, vacation: current.vacation };
    const errors: FieldError[] = [];
    for (const [field, value] of Object.entries(body)) {
      switch (field) {
        case "enabled":
        case "vacation":
          if (value !== null && typeof value !== "boolean") errors.push({ field, code: "value.invalid" });
          else next[field] = value;
          break;
        case "redirect":
          if (value !== null && !(typeof value === "string" && (REDIRECT_POLICIES as readonly string[]).includes(value))) errors.push({ field, code: "value.invalid" });
          else next.redirect = value;
          break;
        case "maxRedirectsPerDay": {
          const code = value === null ? null : numberError(value, SIEVE_LIMITS.maxRedirectsPerDay);
          if (code) errors.push({ field, code });
          else next.maxRedirectsPerDay = value as number | null;
          break;
        }
        default:
          errors.push({ field, code: "value.invalid" });
      }
    }
    if (errors.length > 0) return { status: 422, errors };
    this.#domains.set(name, { ...next, updatedAt: iso(this.#now()) });
    return { status: 200, body: this.domain(name) };
  }

  filters(userId: string, address: string): UserFilters {
    const state = this.#user(address);
    const domain = this.domain(address.slice(address.lastIndexOf("@") + 1));
    const active = state.scripts.find((script) => script.active);
    return {
      userId,
      suspended: state.suspended,
      suspendedBy: state.suspendedBy,
      suspendedAt: state.suspendedAt,
      suspendReason: state.suspendReason,
      effective: { enabled: domain.effective.enabled, redirect: domain.effective.redirect, vacation: domain.effective.vacation },
      scripts: state.scripts.map((script) => ({
        name: script.name,
        active: script.active,
        size: new TextEncoder().encode(script.content).length,
        generated: script.content.startsWith("# rustpost-rules v1 sha256=") && script.name === "rustpost-rules",
        updatedAt: script.updatedAt,
      })),
      active: active
        ? { name: active.name, content: active.content, errorCount: active.errorCount, lastError: active.lastError, lastErrorAt: active.lastErrorAt }
        : null,
      vacation: { ...state.vacation },
    };
  }

  /** `.../users/{id}/sieve` and `.../sieve/suspension`; the caller checks that the admin manages the user. */
  handleUser(method: string, userId: string, address: string, rest: string[], body: Json, actor: string): Answer {
    if (rest.length === 0) return method === "GET" ? { status: 200, body: this.filters(userId, address) } : { status: 404 };
    if (rest.length !== 1 || rest[0] !== "suspension") return { status: 404 };
    const state = this.#user(address);
    if (method === "PUT") {
      const reason = body.reason;
      if (reason !== undefined && reason !== null && (typeof reason !== "string" || [...reason].length > MAX_SUSPEND_REASON || /[\r\n]/.test(reason))) {
        return { status: 422, errors: [{ field: "reason", code: "value.invalid" }] };
      }
      state.suspended = true;
      state.suspendedBy = actor;
      state.suspendedAt = iso(this.#now());
      state.suspendReason = typeof reason === "string" && reason.trim() ? reason.trim() : null;
      return { status: 200, body: this.filters(userId, address) };
    }
    if (method === "DELETE") {
      state.suspended = false;
      state.suspendedBy = null;
      state.suspendedAt = null;
      state.suspendReason = null;
      return { status: 200, body: this.filters(userId, address) };
    }
    return { status: 404 };
  }
}

/** `value.invalid` for anything but an integer, `value.range` outside the limits. */
function numberError(value: unknown, limits: { min: number; max: number }): string | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return "value.invalid";
  return value < limits.min || value > limits.max ? "value.range" : null;
}
