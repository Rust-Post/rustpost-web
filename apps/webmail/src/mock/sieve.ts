import type { Email, Mailbox, SieveDiagnostic, SieveRun, VacationResponse } from "@rustpost/jmap-client";
import { generate, type RuleSet } from "../settings/rules/sieve.ts";
import { ACCOUNT_ID } from "./data.ts";

/**
 * The filter half of the mock server (sieve.md section 5): `SieveScript/*`,
 * `VacationResponse/*` and `SieveRun/*` from memory, with a small Sieve
 * check good enough for the UI tests (unknown commands, unbalanced braces
 * and brackets, unterminated strings and comments, a missing `require`) and
 * runs that advance with the clock.
 */

type Json = Record<string, unknown>;
type SetError = { type: string; description?: string; properties?: string[]; existingId?: string; rustpostDiagnostics?: SieveDiagnostic[] };

export const SIEVE = "urn:ietf:params:jmap:sieve";
export const VACATION = "urn:ietf:params:jmap:vacationresponse";
export const RUSTPOST_SIEVE = "https://rustpost.org/ns/jmap/sieve";

export const SIEVE_EXTENSIONS = [
  "fileinto", "reject", "ereject", "envelope", "encoded-character", "imap4flags", "copy", "body", "variables", "vacation", "vacation-seconds",
  "relational", "comparator-i;ascii-numeric", "subaddress", "date", "index", "mailbox", "mailboxid", "special-use", "spamtest", "vnd.rustpost.attachment",
];

const EXTRA_PROPERTIES = new Set(["size", "updatedAt", "isGenerated", "errorCount", "lastError", "lastErrorAt"]);
const ALL_PROPERTIES = ["id", "name", "blobId", "isActive", ...EXTRA_PROPERTIES];

class Failure extends Error {
  readonly error: SetError;
  constructor(error: SetError) {
    super(error.type);
    this.error = error;
  }
}

const fail = (type: string, extra: Omit<SetError, "type"> = {}): never => {
  throw new Failure({ type, ...extra });
};

// The check ------------------------------------------------------------------

/** Commands and tests, with the extension each needs (null: base language). */
const COMMANDS: Record<string, string | null> = {
  require: null, if: null, elsif: null, else: null, stop: null, keep: null, discard: null, redirect: null,
  fileinto: "fileinto", reject: "reject", ereject: "ereject", vacation: "vacation",
  setflag: "imap4flags", addflag: "imap4flags", removeflag: "imap4flags", set: "variables",
};
const TESTS: Record<string, string | null> = {
  address: null, allof: null, anyof: null, exists: null, false: null, header: null, not: null, size: null, true: null,
  envelope: "envelope", body: "body", hasflag: "imap4flags", string: "variables", date: "date", currentdate: "date",
  mailboxexists: "mailbox", specialuse_exists: "special-use", spamtest: "spamtest", hasattachment: "vnd.rustpost.attachment",
};
const TAGS: Record<string, string> = { ":mailboxid": "mailboxid", ":specialuse": "special-use", ":copy": "copy", ":create": "mailbox", ":value": "relational", ":count": "relational" };

type Token = { kind: "word" | "tag" | "string" | "number" | "punct"; text: string; line: number; column: number };

export interface CheckOutcome {
  errors: SieveDiagnostic[];
  warnings: SieveDiagnostic[];
  /** Commands used, for the run restrictions. */
  commands: Set<string>;
  tags: Set<string>;
  /** Literal `fileinto` targets without `:mailboxid`. */
  folders: string[];
  redirects: number;
}

function diagnostic(line: number, column: number, code: string, message: string): SieveDiagnostic {
  return { line, column, code, message };
}

/** Tokens with positions; errors for unterminated strings and comments. */
function tokenize(text: string, errors: SieveDiagnostic[]): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  let column = 1;
  const advance = (count: number) => {
    for (let n = 0; n < count; n++) {
      if (text[i] === "\n") {
        line++;
        column = 1;
      } else {
        column++;
      }
      i++;
    }
  };
  while (i < text.length) {
    const char = text[i]!;
    if (/\s/.test(char)) {
      advance(1);
    } else if (char === "#") {
      while (i < text.length && text[i] !== "\n") advance(1);
    } else if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) {
        errors.push(diagnostic(line, column, "unterminated_comment", "unterminated comment"));
        return tokens;
      }
      advance(end + 2 - i);
    } else if (char === '"') {
      const start = { line, column };
      advance(1);
      let value = "";
      let closed = false;
      while (i < text.length) {
        if (text[i] === "\\" && i + 1 < text.length) {
          value += text[i + 1];
          advance(2);
        } else if (text[i] === '"') {
          advance(1);
          closed = true;
          break;
        } else {
          value += text[i];
          advance(1);
        }
      }
      if (!closed) {
        errors.push(diagnostic(start.line, start.column, "unterminated_string", "unterminated string"));
        return tokens;
      }
      tokens.push({ kind: "string", text: value, ...start });
    } else if (text.startsWith("text:", i)) {
      const start = { line, column };
      const end = text.indexOf("\n.\r\n", i) >= 0 ? text.indexOf("\n.\r\n", i) : text.indexOf("\n.\n", i);
      if (end < 0) {
        errors.push(diagnostic(line, column, "unterminated_string", "unterminated multi-line string"));
        return tokens;
      }
      const body = text.slice(text.indexOf("\n", i) + 1, end + 1);
      advance(end + (text.startsWith("\n.\r\n", end) ? 4 : 3) - i);
      tokens.push({ kind: "string", text: body, ...start });
    } else if (/[0-9]/.test(char)) {
      const match = /^[0-9]+[KMG]?/i.exec(text.slice(i))![0];
      tokens.push({ kind: "number", text: match, line, column });
      advance(match.length);
    } else if (char === ":" && /[A-Za-z_]/.test(text[i + 1] ?? "")) {
      const match = /^:[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i))![0];
      tokens.push({ kind: "tag", text: match.toLowerCase(), line, column });
      advance(match.length);
    } else if (/[A-Za-z_]/.test(char)) {
      const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i))![0];
      tokens.push({ kind: "word", text: match.toLowerCase(), line, column });
      advance(match.length);
    } else if ("{}[](),;".includes(char)) {
      tokens.push({ kind: "punct", text: char, line, column });
      advance(1);
    } else {
      errors.push(diagnostic(line, column, "syntax", `unexpected character "${char}"`));
      return tokens;
    }
  }
  return tokens;
}

/** A rough check: not a parser, but it finds what the UI tests need. */
export function checkSieve(text: string, options: { mailboxPaths?: readonly string[]; maxRedirects?: number } = {}): CheckOutcome {
  const errors: SieveDiagnostic[] = [];
  const warnings: SieveDiagnostic[] = [];
  const tokens = tokenize(text, errors);
  const required = new Set<string>();
  const commands = new Set<string>();
  const tags = new Set<string>();
  const folders: string[] = [];
  let redirects = 0;
  const stack: Token[] = [];
  // Where a command may start: at the beginning, after ";", "{" or "}".
  let atCommand = true;
  let inTest = false;
  let current: string | null = null;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.kind === "punct") {
      if (token.text === "{" || token.text === "[" || token.text === "(") stack.push(token);
      if (token.text === "}" || token.text === "]" || token.text === ")") {
        const open = stack.pop();
        const pair = { "}": "{", "]": "[", ")": "(" }[token.text];
        if (!open || open.text !== pair) errors.push(diagnostic(token.line, token.column, "syntax", `unexpected "${token.text}"`));
      }
      if (token.text === "{") {
        inTest = false;
        atCommand = true;
      } else if (token.text === ";" || token.text === "}") {
        atCommand = true;
        current = null;
      }
      continue;
    }
    if (token.kind === "word") {
      if (atCommand) {
        if (!(token.text in COMMANDS)) {
          errors.push(diagnostic(token.line, token.column, "unknown_command", `unknown command "${token.text}"`));
        } else {
          const needs = COMMANDS[token.text];
          if (needs && !required.has(needs)) errors.push(diagnostic(token.line, token.column, "missing_require", `"${token.text}" needs require "${needs}"`));
          commands.add(token.text);
          current = token.text;
          if (token.text === "redirect") redirects++;
          if (token.text === "require") {
            for (let next = index + 1; next < tokens.length && tokens[next]!.text !== ";"; next++) {
              if (tokens[next]!.kind === "string") {
                const name = tokens[next]!.text;
                if (!SIEVE_EXTENSIONS.includes(name)) errors.push(diagnostic(tokens[next]!.line, tokens[next]!.column, "unsupported_extension", `unsupported extension "${name}"`));
                required.add(name);
              }
            }
          }
          if (token.text === "fileinto") {
            let byId = false;
            let next = index + 1;
            for (; next < tokens.length && tokens[next]!.kind === "tag"; next++) {
              if (tokens[next]!.text === ":mailboxid" || tokens[next]!.text === ":specialuse") {
                byId = true;
                next++;
              }
              if (tokens[next]?.text === ":create") byId = true;
            }
            const target = tokens[next];
            if (!byId && target?.kind === "string") {
              folders.push(target.text);
              if (options.mailboxPaths && !options.mailboxPaths.includes(target.text)) {
                warnings.push(diagnostic(target.line, target.column, "unknown_mailbox", `mailbox "${target.text}" does not exist`));
              }
            }
          }
          inTest = token.text === "if" || token.text === "elsif";
        }
        atCommand = false;
      } else if (inTest) {
        if (!(token.text in TESTS)) {
          errors.push(diagnostic(token.line, token.column, "unknown_test", `unknown test "${token.text}"`));
        } else {
          const needs = TESTS[token.text];
          if (needs && !required.has(needs)) errors.push(diagnostic(token.line, token.column, "missing_require", `"${token.text}" needs require "${needs}"`));
        }
      } else if (current !== "else") {
        errors.push(diagnostic(token.line, token.column, "syntax", `unexpected "${token.text}"`));
      }
      continue;
    }
    if (token.kind === "tag") {
      tags.add(token.text);
      const needs = TAGS[token.text];
      if (needs && !required.has(needs)) errors.push(diagnostic(token.line, token.column, "missing_require", `"${token.text}" needs require "${needs}"`));
    }
    if (atCommand) {
      errors.push(diagnostic(token.line, token.column, "syntax", "a command was expected"));
      atCommand = false;
    }
  }
  for (const open of stack) errors.push(diagnostic(open.line, open.column, "syntax", `"${open.text}" is not closed`));
  const max = options.maxRedirects ?? 4;
  if (redirects > max) warnings.push(diagnostic(1, 1, "redirect_limit", `only ${max} redirects are done per message`));
  errors.sort((a, b) => a.line - b.line || a.column - b.column);
  return { errors: errors.slice(0, 10), warnings, commands, tags, folders, redirects };
}

// The store -------------------------------------------------------------------

interface StoredScript {
  id: number;
  name: string;
  content: string;
  isActive: boolean;
  modseq: number;
  createdAt: number;
  updatedAt: number;
  errorCount: number;
  lastError: string | null;
  lastErrorAt: number | null;
}

interface StoredRun {
  id: number;
  mailboxId: string;
  name: string;
  script: string;
  total: number;
  createdAt: number;
  cancelledAt: number | null;
}

export interface MockSieveOptions {
  now: () => number;
  mailboxes: () => readonly Mailbox[];
  /** Uploaded bytes by blob id. */
  blob: (id: string) => ArrayBuffer | undefined;
  /** Messages in a mailbox, for runs. */
  countIn: (mailboxId: string) => number;
  /** Which sample scripts the account starts with. */
  seed?: "rules" | "handWritten" | "changed" | "none";
  /** An administrator paused the filters. */
  suspended?: string | null;
  /** Filters off for the account (no sieve capability at all). */
  filters?: boolean;
  /** Out of office allowed. */
  vacation?: boolean;
  redirect?: "any" | "local" | "off";
  /** How long a canned run takes, in ms (default 6 s). */
  runDurationMs?: number;
}

/** The sample rules of the demo account. */
export function sampleRules(): RuleSet {
  return {
    rules: [
      {
        id: "r1a2b3",
        name: "Newsletters",
        enabled: true,
        match: "all",
        conditions: [{ field: "listId", op: "contains", value: "rustweekly.example" }],
        exceptions: [],
        actions: [{ type: "markRead" }, { type: "move", mailboxId: "Mr4c8t", path: "Receipts" }],
        stop: true,
      },
      {
        id: "r4c5d6",
        name: "Forge notifications",
        enabled: true,
        match: "any",
        conditions: [
          { field: "from", op: "contains", value: "notifications@forge.example" },
          { field: "subject", op: "contains", value: "[rustpost/" },
        ],
        exceptions: [{ field: "subject", op: "contains", value: "CI failed" }],
        actions: [{ type: "keyword", value: "forge" }],
        stop: false,
      },
      {
        id: "r7e8f9",
        name: "Big attachments",
        enabled: false,
        match: "all",
        conditions: [{ field: "size", op: "over", bytes: 10 * 1024 * 1024 }],
        exceptions: [],
        actions: [{ type: "flag" }],
        stop: false,
      },
    ],
  };
}

export const HAND_WRITTEN = `# Written in Thunderbird's Sieve add-on
require ["fileinto", "imap4flags"];

if header :contains "subject" "[invoice]" {
    fileinto "Receipts";
    addflag "\\\\Flagged";
}
`.replace(/\n/g, "\r\n");

/** List-Id of the sample senders, for `header:List-Id:asText`. */
export function listIdOf(email: Pick<Email, "from">): string | null {
  const from = email.from?.[0]?.email.toLowerCase();
  if (from === "newsletter@rustweekly.example") return "The Rust Weekly <weekly.rustweekly.example>";
  if (from === "notifications@forge.example") return "rustpost/server <server.rustpost.forge.example>";
  return null;
}

export class MockSieve {
  #options: MockSieveOptions;
  #scripts: StoredScript[] = [];
  #runs: StoredRun[] = [];
  #vacation: VacationResponse = { id: "singleton", isEnabled: false, fromDate: null, toDate: null, subject: null, textBody: null, htmlBody: null, replyIntervalDays: 7 };
  #seq = 50;
  #vacationState = 1;
  suspended: string | null;
  filters: boolean;
  vacationAllowed: boolean;
  redirect: "any" | "local" | "off";
  maxSizeScript = 65536;
  maxNumberScripts = 20;
  /** Test hook: the next `SieveScript/set` fails with `stateMismatch` once. */
  failNextSetWithStateMismatch = false;

  constructor(options: MockSieveOptions) {
    this.#options = options;
    this.suspended = options.suspended ?? null;
    this.filters = options.filters ?? true;
    this.vacationAllowed = options.vacation ?? true;
    this.redirect = options.redirect ?? "any";
    const seed = options.seed ?? "rules";
    const now = options.now();
    if (seed === "rules" || seed === "changed") {
      let content = generate(sampleRules());
      if (seed === "changed") content = content.replace("addflag \"forge\";", "addflag \"forge\";\r\n    addflag \"\\\\Seen\";");
      this.#add("rustpost-rules", content, true, now - 3 * 86_400_000);
    }
    if (seed === "handWritten") {
      this.#add("thunderbird", HAND_WRITTEN, true, now - 10 * 86_400_000);
      this.#scripts[0]!.errorCount = 3;
      this.#scripts[0]!.lastError = 'line 4, column 5: mailbox "Receipts" does not exist';
      this.#scripts[0]!.lastErrorAt = now - 2 * 3_600_000;
    }
    if (seed !== "none" && seed !== "handWritten") this.#add("old-vacation", 'require ["vacation"];\r\nvacation :days 7 "I am away.";\r\n', false, now - 200 * 86_400_000);
  }

  #add(name: string, content: string, isActive: boolean, at: number) {
    const id = ++this.#seq;
    this.#scripts.push({ id, name, content, isActive, modseq: id, createdAt: at, updatedAt: at, errorCount: 0, lastError: null, lastErrorAt: null });
  }

  // Session -------------------------------------------------------------------

  sessionCapabilities(): Json {
    return { [SIEVE]: { implementation: "RustPost" }, [VACATION]: {}, [RUSTPOST_SIEVE]: {} };
  }

  ownCapabilities(): Json {
    const capabilities: Json = {};
    if (this.filters) {
      capabilities[SIEVE] = {
        maxSizeScriptName: 512,
        maxSizeScript: this.maxSizeScript,
        maxNumberScripts: this.maxNumberScripts,
        maxNumberRedirects: 4,
        sieveExtensions: SIEVE_EXTENSIONS,
        notificationMethods: null,
        externalLists: null,
      };
    }
    if (this.vacationAllowed) capabilities[VACATION] = {};
    if (this.filters || this.vacationAllowed) {
      capabilities[RUSTPOST_SIEVE] = {
        redirect: this.redirect,
        maxRedirectsPerDay: 100,
        suspended: this.suspended !== null,
        suspendReason: this.suspended,
        minReplyIntervalDays: 1,
        maxReplyIntervalDays: 30,
        maxRunMessages: 50000,
      };
    }
    return capabilities;
  }

  handles(name: string): boolean {
    return /^(SieveScript|VacationResponse|SieveRun)\//.test(name);
  }

  // Test hooks ----------------------------------------------------------------

  get scripts(): readonly Readonly<StoredScript>[] {
    return this.#scripts;
  }

  get vacation(): Readonly<VacationResponse> {
    return this.#vacation;
  }

  setVacation(value: Partial<VacationResponse>): void {
    this.#vacation = { ...this.#vacation, ...value };
    this.#vacationState++;
  }

  /** As if a ManageSieve client had changed the account in between. */
  changeElsewhere(change: () => void = () => {}): void {
    change();
    this.#seq++;
  }

  putScript(name: string, content: string, isActive = false): void {
    if (isActive) for (const script of this.#scripts) script.isActive = false;
    const existing = this.#scripts.find((script) => script.name === name);
    if (existing) {
      existing.content = content;
      existing.modseq = ++this.#seq;
      existing.isActive = isActive || existing.isActive;
    } else {
      this.#add(name, content, isActive, this.#options.now());
    }
  }

  /** Content of a script blob `H<id>-<modseq>`, for downloads. */
  download(blobId: string): string | null {
    const script = this.#scripts.find((candidate) => `H${candidate.id}-${candidate.modseq}` === blobId);
    return script ? script.content : null;
  }

  // Methods -------------------------------------------------------------------

  call(name: string, args: Json, created: Map<string, string>, using: string[]): [string, Json][] {
    if (args.accountId !== ACCOUNT_ID) throw new Error("accountNotFound");
    if (name.startsWith("SieveScript/")) {
      if (!using.includes(SIEVE)) throw new Error("unknownMethod");
      if (!this.filters) throw new Error("accountNotSupportedByMethod");
    } else if (name.startsWith("VacationResponse/")) {
      if (!using.includes(VACATION)) throw new Error("unknownMethod");
      if (!this.vacationAllowed) throw new Error("accountNotSupportedByMethod");
    } else {
      if (!using.includes(RUSTPOST_SIEVE)) throw new Error("unknownMethod");
      if (!this.filters) throw new Error("accountNotSupportedByMethod");
    }
    const extras = using.includes(RUSTPOST_SIEVE);
    switch (name) {
      case "SieveScript/get":
        return [[name, this.#scriptGet(args, extras)]];
      case "SieveScript/query":
        return [[name, this.#scriptQuery(args)]];
      case "SieveScript/set":
        return [[name, this.#scriptSet(args, created)]];
      case "SieveScript/validate":
        return [[name, this.#validate(args, extras)]];
      case "VacationResponse/get":
        return [[name, this.#vacationGet(args, extras)]];
      case "VacationResponse/set":
        return [[name, this.#vacationSet(args, extras)]];
      case "SieveRun/get":
        return [[name, this.#runGet(args)]];
      case "SieveRun/set":
        return [[name, this.#runSet(args, created)]];
      case "SieveScript/changes":
      case "SieveRun/changes":
      case "VacationResponse/changes":
        throw new Error("cannotCalculateChanges");
      default:
        throw new Error("unknownMethod");
    }
  }

  #state(): string {
    return String(this.#seq);
  }

  #view(script: StoredScript, properties: unknown, extras: boolean): Json {
    const full: Json = {
      id: `F${script.id}`,
      name: script.name,
      blobId: `H${script.id}-${script.modseq}`,
      isActive: script.isActive,
      size: new TextEncoder().encode(script.content).length,
      updatedAt: new Date(script.updatedAt).toISOString(),
      isGenerated: /^# rustpost-rules v1 sha256=/.test(script.content),
      errorCount: script.errorCount,
      lastError: script.lastError,
      lastErrorAt: script.lastErrorAt === null ? null : new Date(script.lastErrorAt).toISOString(),
    };
    const wanted = Array.isArray(properties) ? [...new Set(["id", ...(properties as string[])])] : ALL_PROPERTIES.filter((property) => extras || !EXTRA_PROPERTIES.has(property));
    return Object.fromEntries(wanted.filter((property) => property in full).map((property) => [property, full[property]]));
  }

  #scriptGet(args: Json, extras: boolean): Json {
    const properties = args.properties;
    if (Array.isArray(properties) && !extras && properties.some((property) => EXTRA_PROPERTIES.has(property as string))) throw new Error("invalidArguments");
    const ids = args.ids as string[] | null | undefined;
    const list = this.#scripts.filter((script) => !ids || ids.includes(`F${script.id}`)).map((script) => this.#view(script, properties, extras));
    const notFound = (ids ?? []).filter((id) => !this.#scripts.some((script) => `F${script.id}` === id));
    return { accountId: ACCOUNT_ID, state: this.#state(), list, notFound };
  }

  #scriptQuery(args: Json): Json {
    const filter = (args.filter ?? {}) as { name?: string; isActive?: boolean };
    const ids = this.#scripts
      .filter((script) => (filter.name === undefined || script.name.toLowerCase().includes(filter.name.toLowerCase())) && (filter.isActive === undefined || script.isActive === filter.isActive))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, Math.min(100, Number(args.limit ?? 100)))
      .map((script) => `F${script.id}`);
    return { accountId: ACCOUNT_ID, queryState: this.#state(), canCalculateChanges: false, position: 0, ids, total: ids.length };
  }

  #content(blobId: unknown): string {
    if (typeof blobId !== "string") fail("invalidProperties", { properties: ["blobId"] });
    const fromScript = this.download(blobId as string);
    if (fromScript !== null) return fromScript;
    const bytes = this.#options.blob(blobId as string);
    if (!bytes) fail("invalidProperties", { properties: ["blobId"], description: "No such blob" });
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r?\n/g, "\r\n");
    } catch {
      return fail("invalidProperties", { properties: ["blobId"], description: "The script is not UTF-8" });
    }
  }

  #checkName(name: unknown, selfId: number | null): string {
    if (typeof name !== "string" || name.length === 0 || new TextEncoder().encode(name).length > 512 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(name)) {
      fail("invalidProperties", { properties: ["name"] });
    }
    const clash = this.#scripts.find((script) => script.name === name && script.id !== selfId);
    if (clash) fail("alreadyExists", { existingId: `F${clash.id}` });
    return name as string;
  }

  #compile(content: string) {
    if (new TextEncoder().encode(content).length > this.maxSizeScript) fail("tooLarge");
    if (!content.trim()) fail("invalidSieve", { description: "The script is empty" });
    const outcome = checkSieve(content, { mailboxPaths: this.#paths() });
    const first = outcome.errors[0];
    if (first) fail("invalidSieve", { description: `line ${first.line}, column ${first.column}: ${first.message}`, rustpostDiagnostics: outcome.errors });
    return outcome;
  }

  #paths(): string[] {
    const mailboxes = this.#options.mailboxes();
    const path = (mailbox: Mailbox): string => {
      const parent = mailbox.parentId ? mailboxes.find((candidate) => candidate.id === mailbox.parentId) : undefined;
      return parent ? `${path(parent)}/${mailbox.name}` : mailbox.name;
    };
    return mailboxes.map(path);
  }

  #scriptSet(args: Json, created: Map<string, string>): Json {
    const oldState = this.#state();
    if (this.failNextSetWithStateMismatch) {
      this.failNextSetWithStateMismatch = false;
      this.#seq++;
      throw new Error("stateMismatch");
    }
    if (typeof args.ifInState === "string" && args.ifInState !== oldState) throw new Error("stateMismatch");
    const result: Record<string, Record<string, unknown> | string[] | null> = { created: null, updated: null, destroyed: null, notCreated: null, notUpdated: null, notDestroyed: null };
    const add = (key: string, id: string, value: unknown) => {
      result[key] ??= {};
      (result[key] as Json)[id] = value;
    };
    const now = this.#options.now();
    const suspended = () => {
      if (this.suspended !== null) fail("forbidden", { description: this.suspended });
    };
    for (const [creationId, object] of Object.entries((args.create ?? {}) as Record<string, Json>)) {
      try {
        suspended();
        const unknown = Object.keys(object).filter((key) => key !== "name" && key !== "blobId");
        if (unknown.length > 0) fail("invalidProperties", { properties: unknown });
        const content = this.#content(object.blobId);
        const id = this.#seq + 1;
        const name = this.#checkName(object.name ?? `script-${id}`, null);
        if (this.#scripts.length >= this.maxNumberScripts) fail("overQuota");
        this.#compile(content);
        this.#seq++;
        this.#scripts.push({ id, name, content, isActive: false, modseq: id, createdAt: now, updatedAt: now, errorCount: 0, lastError: null, lastErrorAt: null });
        created.set(creationId, `F${id}`);
        add("created", creationId, { id: `F${id}`, blobId: `H${id}-${id}`, isActive: false });
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        add("notCreated", creationId, error.error);
      }
    }
    for (const [id, patch] of Object.entries((args.update ?? {}) as Record<string, Json>)) {
      try {
        suspended();
        const script = this.#scripts.find((candidate) => `F${candidate.id}` === id) ?? fail("notFound");
        const unknown = Object.keys(patch).filter((key) => key !== "name" && key !== "blobId");
        if (unknown.length > 0) fail("invalidProperties", { properties: unknown });
        const name = "name" in patch ? this.#checkName(patch.name, script.id) : script.name;
        const content = "blobId" in patch ? this.#content(patch.blobId) : script.content;
        if ("blobId" in patch) this.#compile(content);
        this.#seq++;
        if (content !== script.content) {
          script.errorCount = 0;
          script.lastError = null;
          script.lastErrorAt = null;
        }
        Object.assign(script, { name, content, modseq: this.#seq, updatedAt: now });
        add("updated", id, null);
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        add("notUpdated", id, error.error);
      }
    }
    for (const id of (args.destroy ?? []) as string[]) {
      try {
        suspended();
        const script = this.#scripts.find((candidate) => `F${candidate.id}` === id) ?? fail("notFound");
        if (script.isActive) fail("sieveIsActive");
        this.#scripts = this.#scripts.filter((candidate) => candidate !== script);
        result.destroyed = [...((result.destroyed as string[] | null) ?? []), id];
        this.#seq++;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        add("notDestroyed", id, error.error);
      }
    }
    const failedAny = Boolean(result.notCreated || result.notUpdated || result.notDestroyed);
    const activation = (script: StoredScript, isActive: boolean) => {
      if (script.isActive === isActive) return;
      script.isActive = isActive;
      script.modseq = ++this.#seq;
      const key = `F${script.id}`;
      const createdKey = [...created.entries()].find(([, value]) => value === key)?.[0];
      if (createdKey && (result.created as Json | null)?.[createdKey]) {
        (result.created as Record<string, Json>)[createdKey] = { ...((result.created as Record<string, Json>)[createdKey] ?? {}), isActive, blobId: `H${script.id}-${script.modseq}` };
      } else {
        add("updated", key, { isActive });
      }
    };
    if (!failedAny && this.suspended === null) {
      if (args.onSuccessDeactivateScript === true) for (const script of this.#scripts) activation(script, false);
      const target = args.onSuccessActivateScript;
      if (typeof target === "string") {
        const id = target.startsWith("#") ? created.get(target.slice(1)) : target;
        const script = this.#scripts.find((candidate) => `F${candidate.id}` === id);
        if (script) {
          for (const other of this.#scripts) if (other !== script) activation(other, false);
          activation(script, true);
        }
      }
    }
    return { accountId: ACCOUNT_ID, oldState, newState: this.#state(), ...result };
  }

  #validate(args: Json, extras: boolean): Json {
    let error: SetError | null = null;
    let warnings: SieveDiagnostic[] = [];
    try {
      const content = this.#content(args.blobId);
      if (new TextEncoder().encode(content).length > this.maxSizeScript) fail("tooLarge");
      const outcome = checkSieve(content, { mailboxPaths: this.#paths() });
      warnings = outcome.warnings;
      const first = outcome.errors[0];
      if (first) error = { type: "invalidSieve", description: `line ${first.line}, column ${first.column}: ${first.message}`, rustpostDiagnostics: outcome.errors };
    } catch (failure) {
      if (!(failure instanceof Failure)) throw failure;
      if (failure.error.type === "invalidProperties") throw new Error("invalidArguments");
      error = failure.error;
    }
    return { accountId: ACCOUNT_ID, error, ...(extras ? { rustpostWarnings: warnings } : {}) };
  }

  // Vacation --------------------------------------------------------------------

  #vacationGet(args: Json, extras: boolean): Json {
    const ids = args.ids as string[] | null | undefined;
    const { replyIntervalDays, ...standard } = this.#vacation;
    const value = extras ? { ...standard, replyIntervalDays } : standard;
    const list = !ids || ids.includes("singleton") ? [value] : [];
    return { accountId: ACCOUNT_ID, state: `v${this.#vacationState}`, list, notFound: (ids ?? []).filter((id) => id !== "singleton") };
  }

  #vacationSet(args: Json, extras: boolean): Json {
    const oldState = `v${this.#vacationState}`;
    const result: Json = { accountId: ACCOUNT_ID, oldState, created: null, updated: null, destroyed: null, notCreated: null, notUpdated: null, notDestroyed: null };
    const forbidden = { type: "forbidden" };
    if (args.create) result.notCreated = Object.fromEntries(Object.keys(args.create as Json).map((id) => [id, forbidden]));
    if (args.destroy) result.notDestroyed = Object.fromEntries((args.destroy as string[]).map((id) => [id, forbidden]));
    for (const [id, patch] of Object.entries((args.update ?? {}) as Record<string, Json>)) {
      try {
        if (id !== "singleton") fail("notFound");
        if (this.suspended !== null) fail("forbidden", { description: this.suspended });
        const next = { ...this.#vacation };
        const allowed = ["isEnabled", "fromDate", "toDate", "subject", "textBody", "htmlBody", ...(extras ? ["replyIntervalDays"] : [])];
        const unknown = Object.keys(patch).filter((key) => !allowed.includes(key));
        if (unknown.length > 0) fail("invalidProperties", { properties: unknown });
        Object.assign(next, patch);
        if (typeof next.isEnabled !== "boolean") fail("invalidProperties", { properties: ["isEnabled"] });
        const date = (key: "fromDate" | "toDate") => {
          const value = next[key];
          if (value !== null && (typeof value !== "string" || Number.isNaN(Date.parse(value)))) fail("invalidProperties", { properties: [key] });
        };
        date("fromDate");
        date("toDate");
        if (next.fromDate && next.toDate && Date.parse(next.fromDate) >= Date.parse(next.toDate)) fail("invalidProperties", { properties: ["toDate"] });
        if (next.subject !== null && (typeof next.subject !== "string" || next.subject.length > 255 || /[\r\n]/.test(next.subject))) fail("invalidProperties", { properties: ["subject"] });
        if (next.textBody !== null && (typeof next.textBody !== "string" || new TextEncoder().encode(next.textBody).length > 16384)) fail("invalidProperties", { properties: ["textBody"] });
        if (next.htmlBody !== null) fail("invalidProperties", { properties: ["htmlBody"] });
        const interval = next.replyIntervalDays ?? 7;
        if (!Number.isInteger(interval) || interval < 1 || interval > 30) fail("invalidProperties", { properties: ["replyIntervalDays"] });
        this.#vacation = next;
        this.#vacationState++;
        result.updated = { singleton: null };
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        result.notUpdated = { [id]: error.error };
      }
    }
    return { ...result, newState: `v${this.#vacationState}` };
  }

  // Runs --------------------------------------------------------------------------

  #runView(run: StoredRun): SieveRun {
    const now = this.#options.now();
    const duration = this.#options.runDurationMs ?? 6000;
    const end = run.cancelledAt ?? now;
    const elapsed = Math.max(0, end - run.createdAt - 500);
    const processed = run.total === 0 ? 0 : Math.min(run.total, Math.floor((elapsed / duration) * run.total));
    const finished = run.cancelledAt === null && processed >= run.total && elapsed > 0;
    const state = run.cancelledAt !== null ? "cancelled" : finished ? "done" : elapsed === 0 ? "queued" : "running";
    return {
      id: `R${run.id}`,
      mailboxId: run.mailboxId,
      name: run.name,
      state,
      total: run.total,
      processed,
      matched: Math.floor(processed / 3),
      error: null,
      createdAt: new Date(run.createdAt).toISOString(),
      finishedAt: state === "done" ? new Date(run.createdAt + duration + 500).toISOString() : run.cancelledAt ? new Date(run.cancelledAt).toISOString() : null,
    };
  }

  #runGet(args: Json): Json {
    const ids = args.ids as string[] | null | undefined;
    const list = this.#runs
      .filter((run) => !ids || ids.includes(`R${run.id}`))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((run) => this.#runView(run));
    return { accountId: ACCOUNT_ID, state: this.#state(), list, notFound: (ids ?? []).filter((id) => !this.#runs.some((run) => `R${run.id}` === id)) };
  }

  /** Test hook: the runs as the server sees them now. */
  runs(): SieveRun[] {
    return this.#runs.map((run) => this.#runView(run));
  }

  #runSet(args: Json, created: Map<string, string>): Json {
    const oldState = this.#state();
    const result: Json = { accountId: ACCOUNT_ID, oldState, created: null, updated: null, destroyed: null, notCreated: null, notUpdated: null, notDestroyed: null };
    for (const [creationId, object] of Object.entries((args.create ?? {}) as Record<string, Json>)) {
      try {
        if (this.suspended !== null) fail("forbidden", { description: this.suspended });
        const mailboxId = object.mailboxId;
        if (typeof mailboxId !== "string" || !this.#options.mailboxes().some((mailbox) => mailbox.id === mailboxId)) fail("invalidProperties", { properties: ["mailboxId"] });
        if (typeof object.name !== "string" || object.name.length < 1 || object.name.length > 255) fail("invalidProperties", { properties: ["name"] });
        if (typeof object.script !== "string") fail("invalidProperties", { properties: ["script"] });
        const outcome = this.#compile(object.script as string);
        const forbidden = ["redirect", "vacation", "reject", "ereject"].find((command) => outcome.commands.has(command)) ?? (outcome.tags.has(":create") ? ":create" : null);
        if (forbidden) {
          fail("invalidSieve", { description: `line 1, column 1: "${forbidden}" is not allowed when running on a folder`, rustpostDiagnostics: [{ line: 1, column: 1, code: "not_allowed_in_run", message: `"${forbidden}" is not allowed in a run` }] });
        }
        if (this.#runs.some((run) => ["queued", "running"].includes(this.#runView(run).state))) fail("overQuota");
        const id = ++this.#seq;
        const run: StoredRun = { id, mailboxId: mailboxId as string, name: object.name as string, script: object.script as string, total: this.#options.countIn(mailboxId as string), createdAt: this.#options.now(), cancelledAt: null };
        this.#runs.push(run);
        created.set(creationId, `R${id}`);
        result.created = { ...((result.created as Json | null) ?? {}), [creationId]: { id: `R${id}`, state: "queued", total: run.total } };
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        result.notCreated = { ...((result.notCreated as Json | null) ?? {}), [creationId]: error.error };
      }
    }
    if (args.update) result.notUpdated = Object.fromEntries(Object.keys(args.update as Json).map((id) => [id, { type: "forbidden" }]));
    for (const id of (args.destroy ?? []) as string[]) {
      const run = this.#runs.find((candidate) => `R${candidate.id}` === id);
      if (!run) {
        result.notDestroyed = { ...((result.notDestroyed as Json | null) ?? {}), [id]: { type: "notFound" } };
        continue;
      }
      const state = this.#runView(run).state;
      if (state === "queued" || state === "running") run.cancelledAt = this.#options.now();
      else this.#runs = this.#runs.filter((candidate) => candidate !== run);
      this.#seq++;
      result.destroyed = [...((result.destroyed as string[] | null) ?? []), id];
    }
    return { ...result, newState: this.#state() };
  }
}
