import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkSieve } from "../../mock/sieve.ts";
import { sha256Hex } from "./sha256.ts";
import { canonicalRuleSet, generate, MARKER_PREFIX, oneRuleScript, readBack, ruleProblems, type Action, type Condition, type Rule, type RuleSet } from "./sieve.ts";

/**
 * Golden scripts for every row of the table in sieve.md 5.7 and for
 * combinations. The files in __fixtures__ are byte for byte what `generate`
 * writes (CRLF); the server's rp-sieve compiles the same files
 * (crates/rp-sieve/tests/webmail/*.sieve). `UPDATE_FIXTURES=1` rewrites them.
 */

const FIXTURES = path.join(path.dirname(new URL(import.meta.url).pathname), "__fixtures__");

const rule = (patch: Partial<Rule> = {}): Rule => ({
  id: "r00001",
  name: "Rule",
  enabled: true,
  match: "all",
  conditions: [{ field: "from", op: "contains", value: "news@" }],
  exceptions: [],
  actions: [{ type: "markRead" }],
  stop: false,
  ...patch,
});
const when = (condition: Condition, name: string) => rule({ name, conditions: [condition] });
const doing = (action: Action, name: string) => rule({ name, actions: [action] });

const CASES: Record<string, RuleSet> = {
  "from-contains": { rules: [when({ field: "from", op: "contains", value: "news@" }, "From contains")] },
  "from-is": { rules: [when({ field: "from", op: "is", value: "ana@example.org" }, "From is")] },
  "from-not-contains": { rules: [when({ field: "from", op: "notContains", value: "example.org" }, "From does not contain")] },
  "from-is-not": { rules: [when({ field: "from", op: "isNot", value: "ana@example.org" }, "From is not")] },
  "tocc-contains": { rules: [when({ field: "toCc", op: "contains", value: "team@example.org" }, "To or Cc contains")] },
  "tocc-is": { rules: [when({ field: "toCc", op: "is", value: "team@example.org" }, "To or Cc is")] },
  "subject-contains": { rules: [when({ field: "subject", op: "contains", value: "[ext]" }, "Subject contains")] },
  "subject-is-not": { rules: [when({ field: "subject", op: "isNot", value: "Hello" }, "Subject is not")] },
  "header-exists": { rules: [when({ field: "header", name: "X-Mailer", op: "exists" }, "Header exists")] },
  "header-not-exists": { rules: [when({ field: "header", name: "X-Mailer", op: "notExists" }, "Header does not exist")] },
  "header-contains": { rules: [when({ field: "header", name: "X-Mailer", op: "contains", value: "Mutt" }, "Header contains")] },
  "listid-contains": { rules: [when({ field: "listId", op: "contains", value: "news.example.org" }, "Mailing list")] },
  "body-contains": { rules: [when({ field: "body", op: "contains", value: "unsubscribe" }, "Body contains")] },
  "body-not-contains": { rules: [when({ field: "body", op: "notContains", value: "unsubscribe" }, "Body does not contain")] },
  "size-over": { rules: [when({ field: "size", op: "over", bytes: 5242880 }, "Larger than 5 MB")] },
  "size-under": { rules: [when({ field: "size", op: "under", bytes: 10240 }, "Smaller than 10 KB")] },
  "attachment-true": { rules: [when({ field: "attachment", op: "is", value: true }, "Has an attachment")] },
  "attachment-false": { rules: [when({ field: "attachment", op: "is", value: false }, "Has no attachment")] },
  "spam-true": { rules: [when({ field: "spam", op: "is", value: true }, "Spam")] },
  "spam-false": { rules: [when({ field: "spam", op: "is", value: false }, "Not spam")] },
  "action-mark-read": { rules: [doing({ type: "markRead" }, "Mark as read")] },
  "action-flag": { rules: [doing({ type: "flag" }, "Flag")] },
  "action-keyword": { rules: [doing({ type: "keyword", value: "project-x" }, "Keyword")] },
  "action-move": { rules: [doing({ type: "move", mailboxId: "M12", path: "Newsletters" }, "Move")] },
  "action-copy": { rules: [doing({ type: "copy", mailboxId: "M14", path: "Archive/Lists" }, "Copy")] },
  "action-delete": { rules: [doing({ type: "delete" }, "Delete")] },
  "action-forward-keep": { rules: [doing({ type: "forward", to: ["ana@elsewhere.example", "bo@elsewhere.example"], keepCopy: true }, "Forward, keep a copy")] },
  "action-forward-no-copy": { rules: [doing({ type: "forward", to: ["ana@elsewhere.example"], keepCopy: false }, "Forward")] },
  "action-discard": { rules: [doing({ type: "discard" }, "Discard")] },
  stop: { rules: [rule({ name: "Stop", stop: true })] },
  "match-all": {
    rules: [rule({ name: "All", conditions: [{ field: "from", op: "contains", value: "news@" }, { field: "subject", op: "contains", value: "weekly" }] })],
  },
  "match-any": {
    rules: [rule({ name: "Any", match: "any", conditions: [{ field: "from", op: "contains", value: "news@" }, { field: "listId", op: "contains", value: "news" }] })],
  },
  "exceptions-single": {
    rules: [rule({ name: "One condition, one exception", exceptions: [{ field: "subject", op: "contains", value: "urgent" }] })],
  },
  "exceptions-all": {
    rules: [
      rule({
        name: "All with exceptions",
        conditions: [{ field: "from", op: "contains", value: "news@" }, { field: "size", op: "over", bytes: 1048576 }],
        exceptions: [{ field: "subject", op: "contains", value: "urgent" }, { field: "spam", op: "is", value: true }],
      }),
    ],
  },
  "exceptions-any": {
    rules: [
      rule({
        name: "Any with exceptions",
        match: "any",
        conditions: [{ field: "from", op: "contains", value: "a@" }, { field: "from", op: "contains", value: "b@" }],
        exceptions: [{ field: "attachment", op: "is", value: true }],
      }),
    ],
  },
  disabled: { rules: [rule({ name: "Off", enabled: false }), rule({ id: "r00002", name: "On", actions: [{ type: "flag" }] })] },
  "several-actions": {
    rules: [
      rule({
        name: "Several actions",
        // Written out of order on purpose: the block is always flags, fileinto, redirect, discard, stop.
        actions: [
          { type: "forward", to: ["ana@elsewhere.example"], keepCopy: true },
          { type: "copy", mailboxId: "M14", path: "Archive/Lists" },
          { type: "markRead" },
          { type: "move", mailboxId: "M12", path: "Newsletters" },
          { type: "keyword", value: "Project-X" },
          { type: "flag" },
        ],
        stop: true,
      }),
    ],
  },
  "several-rules": {
    rules: [
      rule({ id: "r00001", name: "Newsletters", conditions: [{ field: "listId", op: "contains", value: "news.example.org" }], actions: [{ type: "markRead" }, { type: "move", mailboxId: "M12", path: "Newsletters" }], stop: true }),
      rule({ id: "r00002", name: "Big", conditions: [{ field: "size", op: "over", bytes: 10485760 }], actions: [{ type: "flag" }] }),
      rule({ id: "r00003", name: "Spam to trash", conditions: [{ field: "spam", op: "is", value: true }], actions: [{ type: "delete" }], stop: true }),
      rule({ id: "r00004", name: "Paused", enabled: false, conditions: [{ field: "body", op: "contains", value: "lottery" }], actions: [{ type: "discard" }] }),
    ],
  },
  "names-and-escapes": {
    rules: [
      rule({
        name: 'Quote " backslash \\ comment */ var ${x} – ñandú 日本 שלום مرحبا',
        conditions: [
          { field: "subject", op: "contains", value: 'say "hi" \\ ${name} */ * ?' },
          { field: "from", op: "is", value: "josé@ejemplo.es" },
        ],
        actions: [{ type: "move", mailboxId: "M77", path: 'Proyectos/"Clientes" \\ 2027' }],
      }),
    ],
  },
  empty: { rules: [] },
  "example-5-7": {
    rules: [
      {
        id: "r7f3a",
        name: "Newsletters",
        enabled: true,
        match: "all",
        conditions: [{ field: "listId", op: "contains", value: "news.example.org" }],
        exceptions: [],
        actions: [{ type: "markRead" }, { type: "move", mailboxId: "M12", path: "Newsletters" }],
        stop: true,
      },
    ],
  },
};

describe("generate", () => {
  if (process.env.UPDATE_FIXTURES) {
    mkdirSync(FIXTURES, { recursive: true });
    for (const [name, ruleSet] of Object.entries(CASES)) writeFileSync(path.join(FIXTURES, `${name}.sieve`), generate(ruleSet));
  }

  it.each(Object.keys(CASES))("writes the golden script %s", (name) => {
    const file = path.join(FIXTURES, `${name}.sieve`);
    expect(existsSync(file), `${file} is missing; run with UPDATE_FIXTURES=1`).toBe(true);
    expect(generate(CASES[name]!)).toBe(readFileSync(file, "utf8"));
  });

  it("has a fixture for every case and no stray fixtures", () => {
    expect(readdirSync(FIXTURES).filter((file) => file.endsWith(".sieve")).sort()).toEqual(Object.keys(CASES).map((name) => `${name}.sieve`).sort());
  });

  it("writes the example of section 5.7 exactly", () => {
    const text = generate(CASES["example-5-7"]!);
    const code = [
      "",
      'require ["fileinto", "imap4flags", "mailboxid"];',
      "",
      "# Rule 1: Newsletters",
      'if header :contains "list-id" "news.example.org" {',
      '    addflag "\\\\Seen";',
      '    fileinto :mailboxid "M12" "Newsletters";',
      "    stop;",
      "}",
      "",
    ].join("\r\n");
    expect(text).toBe(
      `${MARKER_PREFIX}${sha256Hex(code)}\r\n# {"rules":[{"id":"r7f3a","name":"Newsletters","enabled":true,"match":"all","conditions":[{"field":"listId","op":"contains","value":"news.example.org"}],"exceptions":[],"actions":[{"type":"markRead"},{"type":"move","mailboxId":"M12","path":"Newsletters"}],"stop":true}]}\r\n${code}`,
    );
  });

  it("uses CRLF only, one sorted require with exactly what is used, and the fixed order inside a block", () => {
    const text = generate(CASES["several-actions"]!);
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(text).toContain('require ["copy", "fileinto", "imap4flags", "mailboxid"];');
    const block = text.slice(text.indexOf("if "));
    const order = ['addflag "\\\\Seen"', 'addflag "project-x"', 'addflag "\\\\Flagged"', "fileinto :copy", "fileinto :mailboxid", "redirect :copy", "stop;"].map((part) => block.indexOf(part));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(generate(CASES["spam-true"]!)).toContain('require ["comparator-i;ascii-numeric", "imap4flags", "relational", "spamtest"];');
    expect(generate(CASES["empty"]!)).not.toContain("require");
  });

  it("escapes only backslash and quote, and keeps user text literal", () => {
    const text = generate(CASES["names-and-escapes"]!);
    expect(text).toContain('header :contains "subject" "say \\"hi\\" \\\\ ${name} */ * ?"');
    expect(text).toContain('fileinto :mailboxid "M77" "Proyectos/\\"Clientes\\" \\\\ 2027";');
    expect(text).not.toContain("variables");
    expect(text).not.toContain("encoded-character");
    expect(text.split("\r\n").filter((line) => line.startsWith("# Rule 1:"))).toHaveLength(1);
  });

  it("produces scripts the mock's checker accepts", () => {
    for (const ruleSet of Object.values(CASES)) expect(checkSieve(generate(ruleSet)).errors).toEqual([]);
  });
});

/** A seeded generator, so a failure can be replayed. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    return state / 0x100000000;
  };
}

const TEXTS = ["news@", "ä ö ü", '"quoted"', "back\\slash", "${x}", "*/", "שלום", "مرحبا", "日本語", "a".repeat(40), "", " spaced "];

function randomRuleSet(next: () => number): RuleSet {
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const text = () => pick(TEXTS) + (next() < 0.5 ? String(Math.floor(next() * 1000)) : "");
  const condition = (): Condition => {
    switch (pick(["from", "toCc", "subject", "listId", "header", "body", "size", "attachment", "spam"] as const)) {
      case "header":
        return next() < 0.5 ? { field: "header", name: "X-Test", op: pick(["exists", "notExists"] as const) } : { field: "header", name: "X-Test", op: pick(["contains", "is"] as const), value: text() };
      case "body":
        return { field: "body", op: pick(["contains", "notContains"] as const), value: text() };
      case "size":
        return { field: "size", op: pick(["over", "under"] as const), bytes: Math.floor(next() * 1e8) };
      case "attachment":
        return { field: "attachment", op: "is", value: next() < 0.5 };
      case "spam":
        return { field: "spam", op: "is", value: next() < 0.5 };
      default:
        return { field: pick(["from", "toCc", "subject", "listId"] as const), op: pick(["contains", "notContains", "is", "isNot"] as const), value: text() };
    }
  };
  const action = (): Action => {
    switch (pick(["move", "copy", "delete", "markRead", "flag", "keyword", "forward", "discard"] as const)) {
      case "move":
      case "copy":
        return { type: pick(["move", "copy"] as const), mailboxId: `M${Math.floor(next() * 99)}`, path: text() };
      case "keyword":
        return { type: "keyword", value: "kw" + Math.floor(next() * 9) };
      case "forward":
        return { type: "forward", to: ["a@example.org", "b@example.org"].slice(0, 1 + Math.floor(next() * 2)), keepCopy: next() < 0.5 };
      default:
        return { type: pick(["delete", "markRead", "flag", "discard"] as const) };
    }
  };
  const many = <T,>(make: () => T, min: number, max: number) => Array.from({ length: min + Math.floor(next() * (max - min + 1)) }, make);
  return {
    rules: many(
      () => ({
        id: `r${Math.floor(next() * 0xfffff).toString(16)}`,
        name: text() || "x",
        enabled: next() < 0.8,
        match: next() < 0.5 ? "all" : "any",
        conditions: many(condition, 1, 4),
        exceptions: many(condition, 0, 2),
        actions: many(action, 1, 4),
        stop: next() < 0.5,
      }),
      0,
      8,
    ),
  };
}

describe("readBack", () => {
  it("reads back what generate wrote, for random rule sets", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const ruleSet = randomRuleSet(random(seed));
      expect(readBack(generate(ruleSet)), `seed ${seed}`).toEqual(canonicalRuleSet(ruleSet));
    }
  });

  it("reads every fixture back", () => {
    for (const [name, ruleSet] of Object.entries(CASES)) expect(readBack(readFileSync(path.join(FIXTURES, `${name}.sieve`), "utf8")), name).toEqual(ruleSet);
  });

  it("returns null when anything after the marker changes", () => {
    const text = generate(CASES["several-rules"]!);
    const start = text.indexOf("\r\n", text.indexOf("\r\n") + 2) + 2;
    const next = random(7);
    for (let trial = 0; trial < 200; trial++) {
      const at = start + Math.floor(next() * (text.length - start));
      const changed = text.slice(0, at) + (text[at] === "x" ? "y" : "x") + text.slice(at + 1);
      expect(readBack(changed)).toBeNull();
    }
    expect(readBack(text + "keep;\r\n")).toBeNull();
    expect(readBack(text.replace("stop;", "keep;"))).toBeNull();
  });

  it("returns null for a wrong hash, a broken marker or JSON that is not a rule set", () => {
    const text = generate(CASES["stop"]!);
    expect(readBack(text.replace(/sha256=[0-9a-f]{8}/, "sha256=00000000"))).toBeNull();
    expect(readBack(text.replace("v1", "v2"))).toBeNull();
    expect(readBack("require \"fileinto\";\r\n")).toBeNull();
    expect(readBack("")).toBeNull();
    const code = "\r\nkeep;\r\n";
    expect(readBack(`${MARKER_PREFIX}${sha256Hex(code)}\r\n# {"rules":[{"id":"x"}]}\r\n${code}`)).toBeNull();
    expect(readBack(`${MARKER_PREFIX}${sha256Hex(code)}\r\n# not json\r\n${code}`)).toBeNull();
    expect(readBack(`${MARKER_PREFIX}${sha256Hex(code)}\r\n# {"rules":[]}\r\n${code}`)).toEqual({ rules: [] });
  });

  it("accepts LF line ends (they are read as CRLF)", () => {
    const text = generate(CASES["several-rules"]!);
    expect(readBack(text.replace(/\r\n/g, "\n"))).toEqual(CASES["several-rules"]);
  });
});

describe("oneRuleScript", () => {
  it("leaves out the marker, forward actions and stop", () => {
    const script = oneRuleScript(CASES["several-actions"]!.rules[0]!)!;
    expect(script).not.toContain("rustpost-rules");
    expect(script).not.toContain("redirect");
    expect(script).not.toContain("stop");
    expect(script.startsWith('require ["copy", "fileinto", "imap4flags", "mailboxid"];\r\nif ')).toBe(true);
    expect(checkSieve(script).errors).toEqual([]);
  });

  it("matches the example of section 5.4", () => {
    expect(oneRuleScript(CASES["example-5-7"]!.rules[0]!)).toBe(
      'require ["fileinto", "imap4flags", "mailboxid"];\r\nif header :contains "list-id" "news.example.org" {\r\n    addflag "\\\\Seen";\r\n    fileinto :mailboxid "M12" "Newsletters";\r\n}\r\n',
    );
  });

  it("is null when only forwarding was left", () => {
    expect(oneRuleScript(CASES["action-forward-keep"]!.rules[0]!)).toBeNull();
  });
});

describe("ruleProblems", () => {
  const context = { ownAddresses: ["demo@rustpost.test"], redirect: "any" as const };

  it("accepts a complete rule", () => {
    expect(ruleProblems(CASES["several-rules"]!.rules[0]!, context)).toEqual([]);
  });

  it("finds every problem with where it belongs", () => {
    const problems = ruleProblems(
      rule({
        name: " ",
        conditions: [{ field: "header", name: "Bad Name:", op: "contains", value: "" }, { field: "size", op: "over", bytes: Number.NaN }],
        actions: [
          { type: "move", mailboxId: "", path: "" },
          { type: "keyword", value: "has space" },
          { type: "forward", to: ["demo@rustpost.test"], keepCopy: true },
          { type: "forward", to: ["not an address"], keepCopy: true },
          { type: "discard" },
          { type: "delete" },
        ],
      }),
      context,
    );
    expect(problems.map((problem) => `${problem.at}:${problem.problem}`)).toEqual([
      "name:nameRequired",
      "condition-0:headerName",
      "condition-0:valueRequired",
      "condition-1:sizeValue",
      "action-0:folderRequired",
      "action-1:keyword",
      "action-2:forwardOwn",
      "action-3:forwardAddress",
      "actions:oneDestination",
    ]);
    expect(ruleProblems(rule({ conditions: [], actions: [] }), context).map((problem) => problem.problem)).toEqual(["noConditions", "noActions"]);
    expect(ruleProblems(doing({ type: "forward", to: ["a@b.example"], keepCopy: true }, "x"), { ...context, redirect: "off" }).map((problem) => problem.problem)).toEqual(["forwardOff"]);
  });
});
