import { sha256Hex } from "./sha256.ts";

/**
 * The webmail's rules and the Sieve it writes for them (sieve.md 5.7). Pure:
 * no I/O, no translation. The generated script starts with a two-line
 * marker that holds the rule set as JSON and a SHA-256 over everything
 * after it, so the editor can read its own script back and recognise any
 * other change.
 */

export const RULES_SCRIPT_NAME = "rustpost-rules";
export const MARKER_PREFIX = "# rustpost-rules v1 sha256=";
export const MAX_RULES = 200;
export const MAX_CONDITIONS = 10;
export const MAX_ACTIONS = 10;
export const MAX_RULE_NAME = 100;
export const MAX_FORWARD = 4;

export type TextOp = "contains" | "notContains" | "is" | "isNot";
export type HeaderOp = TextOp | "exists" | "notExists";

export type Condition =
  | { field: "from" | "toCc" | "subject" | "listId"; op: TextOp; value: string }
  | { field: "header"; name: string; op: HeaderOp; value?: string }
  | { field: "body"; op: "contains" | "notContains"; value: string }
  | { field: "size"; op: "over" | "under"; bytes: number }
  | { field: "attachment" | "spam"; op: "is"; value: boolean };

export type ConditionField = Condition["field"];

export type Action =
  | { type: "move" | "copy"; mailboxId: string; path: string }
  | { type: "delete" | "markRead" | "flag" | "discard" }
  | { type: "keyword"; value: string }
  | { type: "forward"; to: string[]; keepCopy: boolean };

export type ActionType = Action["type"];

export interface Rule {
  /** Client-made, stable across edits. */
  id: string;
  name: string;
  enabled: boolean;
  match: "all" | "any";
  conditions: Condition[];
  /** "Except if any of these". */
  exceptions: Condition[];
  actions: Action[];
  stop: boolean;
}

export interface RuleSet {
  rules: Rule[];
}

const CRLF = "\r\n";

/** A Sieve quoted string: only `\` and `"` are escaped (RFC 5228 §2.4.2). */
export function quote(value: string): string {
  return `"${value.replace(/[\\"]/g, (char) => `\\${char}`)}"`;
}

/** Text for a comment line: no line breaks can end it early. */
function commentText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ");
}

function textTest(kind: "address" | "header", part: string, op: TextOp, value: string): { test: string; negate: boolean } {
  const match = op === "is" || op === "isNot" ? ":is" : ":contains";
  const prefix = kind === "address" ? "address :all" : "header";
  return { test: `${prefix} ${match} ${part} ${quote(value)}`, negate: op === "notContains" || op === "isNot" };
}

/** One condition as a Sieve test, and the capabilities it needs. */
export function conditionTest(condition: Condition, uses: Set<string>): string {
  let result: { test: string; negate: boolean };
  switch (condition.field) {
    case "from":
      result = textTest("address", quote("from"), condition.op, condition.value);
      break;
    case "toCc":
      result = textTest("address", `[${quote("to")}, ${quote("cc")}]`, condition.op, condition.value);
      break;
    case "subject":
      result = textTest("header", quote("subject"), condition.op, condition.value);
      break;
    case "listId":
      result = textTest("header", quote("list-id"), condition.op, condition.value);
      break;
    case "header":
      if (condition.op === "exists" || condition.op === "notExists") {
        result = { test: `exists ${quote(condition.name)}`, negate: condition.op === "notExists" };
      } else {
        result = textTest("header", quote(condition.name), condition.op, condition.value ?? "");
      }
      break;
    case "body":
      uses.add("body");
      result = { test: `body :text :contains ${quote(condition.value)}`, negate: condition.op === "notContains" };
      break;
    case "size":
      result = { test: `size :${condition.op} ${Math.max(0, Math.floor(condition.bytes))}`, negate: false };
      break;
    case "attachment":
      uses.add("vnd.rustpost.attachment");
      result = { test: "hasattachment", negate: !condition.value };
      break;
    case "spam":
      uses.add("spamtest");
      uses.add("relational");
      uses.add("comparator-i;ascii-numeric");
      result = { test: `spamtest :value ${quote(condition.value ? "ge" : "lt")} :comparator ${quote("i;ascii-numeric")} ${quote("6")}`, negate: false };
      break;
  }
  return result.negate ? `not ${result.test}` : result.test;
}

/** The `if` test of a rule (sieve.md 5.7's table). */
export function ruleTest(rule: Rule, uses: Set<string>): string {
  const conditions = rule.conditions.map((condition) => conditionTest(condition, uses));
  const exceptions = rule.exceptions.map((condition) => conditionTest(condition, uses));
  const matched = conditions.length === 1 ? conditions[0]! : `${rule.match === "all" ? "allof" : "anyof"} (${conditions.join(", ")})`;
  if (exceptions.length === 0) return matched;
  const except = `not anyof (${exceptions.join(", ")})`;
  if (rule.match === "all" && conditions.length > 1) return `allof (${conditions.join(", ")}, ${except})`;
  return `allof (${matched}, ${except})`;
}

/** The commands inside a rule's block, in the fixed order: flags, fileinto, redirect, discard, stop. */
export function ruleCommands(rule: Rule, uses: Set<string>, options: { forward?: boolean; stop?: boolean } = {}): string[] {
  const flags: string[] = [];
  const files: string[] = [];
  const redirects: string[] = [];
  const discards: string[] = [];
  for (const action of rule.actions) {
    switch (action.type) {
      case "markRead":
        uses.add("imap4flags");
        flags.push(`addflag ${quote("\\Seen")};`);
        break;
      case "flag":
        uses.add("imap4flags");
        flags.push(`addflag ${quote("\\Flagged")};`);
        break;
      case "keyword":
        uses.add("imap4flags");
        flags.push(`addflag ${quote(action.value.toLowerCase())};`);
        break;
      case "move":
        uses.add("fileinto");
        uses.add("mailboxid");
        files.push(`fileinto :mailboxid ${quote(action.mailboxId)} ${quote(action.path)};`);
        break;
      case "copy":
        uses.add("fileinto");
        uses.add("copy");
        uses.add("mailboxid");
        files.push(`fileinto :copy :mailboxid ${quote(action.mailboxId)} ${quote(action.path)};`);
        break;
      case "delete":
        uses.add("fileinto");
        uses.add("special-use");
        files.push(`fileinto :specialuse ${quote("\\Trash")} ${quote("Trash")};`);
        break;
      case "forward":
        if (options.forward === false) break;
        if (action.keepCopy) uses.add("copy");
        for (const address of action.to) redirects.push(action.keepCopy ? `redirect :copy ${quote(address)};` : `redirect ${quote(address)};`);
        break;
      case "discard":
        discards.push("discard;");
        break;
    }
  }
  const stop = options.stop !== false && rule.stop ? ["stop;"] : [];
  return [...flags, ...files, ...redirects, ...discards, ...stop];
}

function requireLine(uses: Set<string>): string[] {
  if (uses.size === 0) return [];
  return [`require [${[...uses].sort().map(quote).join(", ")}];`];
}

/** The rule set in a fixed key order, so the marker JSON is canonical. */
export function canonicalRuleSet(ruleSet: RuleSet): RuleSet {
  const condition = (c: Condition): Condition => {
    switch (c.field) {
      case "header":
        return c.op === "exists" || c.op === "notExists" ? { field: "header", name: c.name, op: c.op } : { field: "header", name: c.name, op: c.op, value: c.value ?? "" };
      case "size":
        return { field: "size", op: c.op, bytes: c.bytes };
      case "attachment":
      case "spam":
        return { field: c.field, op: "is", value: c.value };
      case "body":
        return { field: "body", op: c.op, value: c.value };
      default:
        return { field: c.field, op: c.op, value: c.value };
    }
  };
  const action = (a: Action): Action => {
    switch (a.type) {
      case "move":
      case "copy":
        return { type: a.type, mailboxId: a.mailboxId, path: a.path };
      case "keyword":
        return { type: "keyword", value: a.value };
      case "forward":
        return { type: "forward", to: [...a.to], keepCopy: a.keepCopy };
      default:
        return { type: a.type };
    }
  };
  return {
    rules: ruleSet.rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      match: rule.match,
      conditions: rule.conditions.map(condition),
      exceptions: rule.exceptions.map(condition),
      actions: rule.actions.map(action),
      stop: rule.stop,
    })),
  };
}

/** The code part: everything after the marker's second line (what the hash covers). */
function codePart(ruleSet: RuleSet): string {
  const uses = new Set<string>();
  const blocks: string[] = [];
  ruleSet.rules.forEach((rule, index) => {
    const title = `# Rule ${index + 1}: ${commentText(rule.name)}`;
    if (!rule.enabled) {
      blocks.push(`${title} (disabled)`);
      return;
    }
    const test = ruleTest(rule, uses);
    const commands = ruleCommands(rule, uses);
    blocks.push([title, `if ${test} {`, ...commands.map((command) => `    ${command}`), "}"].join(CRLF));
  });
  const head = requireLine(uses).map((line) => line + CRLF + CRLF).join("");
  return CRLF + head + (blocks.length > 0 ? blocks.join(CRLF + CRLF) + CRLF : "");
}

/** The whole script: marker, blank line, require, one block per rule. CRLF line ends. */
export function generate(ruleSet: RuleSet): string {
  const canonical = canonicalRuleSet(ruleSet);
  const code = codePart(canonical);
  const hash = sha256Hex(code);
  return `${MARKER_PREFIX}${hash}${CRLF}# ${JSON.stringify(canonical)}${CRLF}${code}`;
}

/**
 * The rule set of a script this editor wrote, or null when the marker is
 * missing or malformed, the hash does not match, or the JSON is not a valid
 * rule set. Bare LF line ends (a server that normalises, a download that
 * lost the CR) are read as CRLF.
 */
export function readBack(text: string): RuleSet | null {
  const normalized = text.replace(/\r?\n/g, CRLF);
  const first = normalized.indexOf(CRLF);
  if (first < 0) return null;
  const second = normalized.indexOf(CRLF, first + 2);
  if (second < 0) return null;
  const markerLine = normalized.slice(0, first);
  const jsonLine = normalized.slice(first + 2, second);
  const code = normalized.slice(second + 2);
  const marker = /^# rustpost-rules v1 sha256=([0-9a-f]{64})$/.exec(markerLine);
  if (!marker || !jsonLine.startsWith("# ")) return null;
  if (sha256Hex(code) !== marker[1]) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonLine.slice(2));
  } catch {
    return null;
  }
  return parseRuleSet(parsed);
}

const TEXT_OPS = new Set(["contains", "notContains", "is", "isNot"]);
const isString = (value: unknown): value is string => typeof value === "string";
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function parseCondition(raw: unknown): Condition | null {
  if (!isObject(raw)) return null;
  const { field, op, value } = raw;
  switch (field) {
    case "from":
    case "toCc":
    case "subject":
    case "listId":
      return isString(op) && TEXT_OPS.has(op) && isString(value) ? { field, op: op as TextOp, value } : null;
    case "header":
      if (!isString(raw.name)) return null;
      if (op === "exists" || op === "notExists") return { field, name: raw.name, op };
      return isString(op) && TEXT_OPS.has(op) && isString(value) ? { field, name: raw.name, op: op as TextOp, value } : null;
    case "body":
      return (op === "contains" || op === "notContains") && isString(value) ? { field, op, value } : null;
    case "size":
      return (op === "over" || op === "under") && Number.isSafeInteger(raw.bytes) && (raw.bytes as number) >= 0 ? { field, op, bytes: raw.bytes as number } : null;
    case "attachment":
    case "spam":
      return op === "is" && typeof value === "boolean" ? { field, op, value } : null;
    default:
      return null;
  }
}

function parseAction(raw: unknown): Action | null {
  if (!isObject(raw)) return null;
  switch (raw.type) {
    case "move":
    case "copy":
      return isString(raw.mailboxId) && isString(raw.path) ? { type: raw.type, mailboxId: raw.mailboxId, path: raw.path } : null;
    case "delete":
    case "markRead":
    case "flag":
    case "discard":
      return { type: raw.type };
    case "keyword":
      return isString(raw.value) ? { type: "keyword", value: raw.value } : null;
    case "forward":
      return Array.isArray(raw.to) && raw.to.length >= 1 && raw.to.length <= MAX_FORWARD && raw.to.every(isString) && typeof raw.keepCopy === "boolean"
        ? { type: "forward", to: raw.to as string[], keepCopy: raw.keepCopy }
        : null;
    default:
      return null;
  }
}

/** Checks the JSON shape of section 5.7; null when anything does not fit. */
export function parseRuleSet(raw: unknown): RuleSet | null {
  if (!isObject(raw) || !Array.isArray(raw.rules) || raw.rules.length > MAX_RULES) return null;
  const rules: Rule[] = [];
  for (const item of raw.rules) {
    if (!isObject(item)) return null;
    const { id, name, enabled, match, stop } = item;
    if (!isString(id) || !isString(name) || typeof enabled !== "boolean" || (match !== "all" && match !== "any") || typeof stop !== "boolean") return null;
    if (!Array.isArray(item.conditions) || !Array.isArray(item.exceptions) || !Array.isArray(item.actions)) return null;
    if (item.conditions.length > MAX_CONDITIONS || item.exceptions.length > MAX_CONDITIONS || item.actions.length > MAX_ACTIONS) return null;
    const conditions = item.conditions.map(parseCondition);
    const exceptions = item.exceptions.map(parseCondition);
    const actions = item.actions.map(parseAction);
    if (conditions.includes(null) || exceptions.includes(null) || actions.includes(null)) return null;
    rules.push({ id, name, enabled, match, conditions: conditions as Condition[], exceptions: exceptions as Condition[], actions: actions as Action[], stop });
  }
  return { rules };
}

/**
 * One rule as a script for "Run on a folder" (sieve.md 5.4, 7.6): no marker,
 * no forward actions (forwarding is not done for existing messages), no
 * `stop`. It runs even when the rule is off. Null when nothing is left to do.
 */
export function oneRuleScript(rule: Rule): string | null {
  const uses = new Set<string>();
  const test = ruleTest(rule, uses);
  const commands = ruleCommands(rule, uses, { forward: false, stop: false });
  if (commands.length === 0) return null;
  return [...requireLine(uses), `if ${test} {`, ...commands.map((command) => `    ${command}`), "}", ""].join(CRLF);
}

/** A new rule id: "r" and five hex digits, unique among `taken`. */
export function newRuleId(taken: Iterable<string> = [], random: () => number = Math.random): string {
  const used = new Set(taken);
  for (;;) {
    const id = `r${Math.floor(random() * 0xfffff).toString(16).padStart(5, "0")}`;
    if (!used.has(id)) return id;
  }
}

// Validation ------------------------------------------------------------------

/** Field names (RFC 5322 §3.6.8: printable ASCII except colon). */
export const HEADER_NAME = /^[\x21-\x39\x3b-\x7e]{1,76}$/;
/** JMAP keywords (RFC 8621 §4.1.1): IMAP atoms, 1 to 255 characters. */
export const KEYWORD = /^[\x21-\x7e]{1,255}$/;
const KEYWORD_FORBIDDEN = /[()\]{%*"\\]/;
/** A plain address check, as the composer uses: something@domain.tld. */
export const ADDRESS = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;

export function validKeyword(value: string): boolean {
  return KEYWORD.test(value) && !KEYWORD_FORBIDDEN.test(value);
}

/** Problem codes the editor translates. */
export type RuleProblem =
  | "nameRequired"
  | "nameTooLong"
  | "noConditions"
  | "noActions"
  | "valueRequired"
  | "headerName"
  | "sizeValue"
  | "folderRequired"
  | "keyword"
  | "forwardRequired"
  | "forwardTooMany"
  | "forwardAddress"
  | "forwardOwn"
  | "forwardOff"
  | "oneDestination";

export interface ProblemAt {
  problem: RuleProblem;
  /** Where it belongs: "name", "conditions", "condition-2", "exception-0", "action-1", "actions". */
  at: string;
}

export function conditionProblems(condition: Condition, at: string): ProblemAt[] {
  switch (condition.field) {
    case "header": {
      const problems: ProblemAt[] = [];
      if (!HEADER_NAME.test(condition.name)) problems.push({ problem: "headerName", at });
      if (condition.op !== "exists" && condition.op !== "notExists" && !(condition.value ?? "").trim()) problems.push({ problem: "valueRequired", at });
      return problems;
    }
    case "size":
      return Number.isFinite(condition.bytes) && condition.bytes > 0 ? [] : [{ problem: "sizeValue", at }];
    case "attachment":
    case "spam":
      return [];
    default:
      return condition.value.trim() ? [] : [{ problem: "valueRequired", at }];
  }
}

/** Everything wrong with a rule, in the order the editor shows its fields. */
export function ruleProblems(rule: Rule, context: { ownAddresses: readonly string[]; redirect: "any" | "local" | "off" }): ProblemAt[] {
  const problems: ProblemAt[] = [];
  if (!rule.name.trim()) problems.push({ problem: "nameRequired", at: "name" });
  else if (rule.name.length > MAX_RULE_NAME) problems.push({ problem: "nameTooLong", at: "name" });
  if (rule.conditions.length === 0) problems.push({ problem: "noConditions", at: "conditions" });
  rule.conditions.forEach((condition, index) => problems.push(...conditionProblems(condition, `condition-${index}`)));
  rule.exceptions.forEach((condition, index) => problems.push(...conditionProblems(condition, `exception-${index}`)));
  if (rule.actions.length === 0) problems.push({ problem: "noActions", at: "actions" });
  const own = new Set(context.ownAddresses.map((address) => address.toLowerCase()));
  rule.actions.forEach((action, index) => {
    const at = `action-${index}`;
    if ((action.type === "move" || action.type === "copy") && !action.mailboxId) problems.push({ problem: "folderRequired", at });
    if (action.type === "keyword" && !validKeyword(action.value)) problems.push({ problem: "keyword", at });
    if (action.type === "forward") {
      if (context.redirect === "off") problems.push({ problem: "forwardOff", at });
      if (action.to.length === 0) problems.push({ problem: "forwardRequired", at });
      else if (action.to.length > MAX_FORWARD) problems.push({ problem: "forwardTooMany", at });
      else if (action.to.some((address) => !ADDRESS.test(address))) problems.push({ problem: "forwardAddress", at });
      else if (action.to.some((address) => own.has(address.toLowerCase()))) problems.push({ problem: "forwardOwn", at });
    }
  });
  const destinations = rule.actions.filter((action) => action.type === "move" || action.type === "delete" || action.type === "discard");
  if (destinations.length > 1) problems.push({ problem: "oneDestination", at: "actions" });
  return problems;
}
