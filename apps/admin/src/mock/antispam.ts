import type {
  AntispamSettings,
  Blocklist,
  BlocklistPreset,
  BlocklistProbe,
  HealthStatus,
  LookupResult,
  ReturnCode,
  SenderEntry,
} from "../api/antispam.ts";
import type { FieldError } from "../api/types.ts";

/**
 * The "Antispam" section of the admin contract, in memory. The mock also
 * plays the blocklists' DNS, as seen from a server behind a public
 * resolver: Spamhaus refuses the query (127.255.255.254) until the
 * blocklist has a Data Query Service key, Barracuda never answers, and
 * zones with telling names misbehave in the other ways:
 *
 * - a zone containing `wild` lists everything, one containing `missing`
 *   is not a blocklist, one containing `slow` does not answer, and one
 *   containing `v4only` has no IPv6 test entry;
 * - in the lookup tool, addresses ending in `.66` and the domain
 *   `spam.example` (and its subdomains) are listed.
 */

type Json = Record<string, unknown>;
export type Answer = { status: number; body?: unknown; errors?: FieldError[]; code?: string };

const SIGNALS: [string, number][] = [
  ["DMARC_FAIL", 3],
  ["SPF_FAIL", 3],
  ["SPF_SOFTFAIL", 1.5],
  ["NO_DKIM", 1],
  ["DNSBL_LISTED", 5],
  ["MISSING_DATE", 1],
  ["MISSING_MESSAGE_ID", 1],
  ["MISSING_FROM", 2.5],
  ["NO_RDNS", 2],
  ["HELO_IP", 2],
  ["HELO_UNRESOLVED", 1.5],
];

const code = (first: string, last: string, meaning: string): ReturnCode => ({ first, last, meaning });

export const PRESETS: BlocklistPreset[] = [
  {
    id: "spamhaus-zen",
    name: "Spamhaus ZEN",
    kind: "ip",
    zone: "zen.spamhaus.org",
    dqsZone: "zen.dq.spamhaus.net",
    ipv6: true,
    action: "reject",
    weight: 5,
    codes: [
      code("127.0.0.2", "127.0.0.2", "SBL"),
      code("127.0.0.3", "127.0.0.3", "CSS"),
      code("127.0.0.4", "127.0.0.7", "XBL"),
      code("127.0.0.9", "127.0.0.9", "DROP"),
      code("127.0.0.10", "127.0.0.11", "PBL"),
    ],
  },
  {
    id: "spamhaus-dbl",
    name: "Spamhaus DBL",
    kind: "domain",
    zone: "dbl.spamhaus.org",
    dqsZone: "dbl.dq.spamhaus.net",
    ipv6: false,
    action: "reject",
    weight: 5,
    codes: [
      code("127.0.1.2", "127.0.1.2", "spam domain"),
      code("127.0.1.4", "127.0.1.4", "phishing domain"),
      code("127.0.1.5", "127.0.1.5", "malware domain"),
      code("127.0.1.6", "127.0.1.6", "botnet C&C domain"),
    ],
  },
  {
    id: "spamcop",
    name: "SpamCop",
    kind: "ip",
    zone: "bl.spamcop.net",
    dqsZone: null,
    ipv6: false,
    action: "reject",
    weight: 5,
    codes: [code("127.0.0.2", "127.0.0.2", "listed")],
  },
  {
    id: "barracuda",
    name: "Barracuda Reputation Block List",
    kind: "ip",
    zone: "b.barracudacentral.org",
    dqsZone: null,
    ipv6: false,
    action: "reject",
    weight: 5,
    codes: [code("127.0.0.2", "127.0.0.2", "listed")],
  },
];

const ZONE = /^(?=.{3,190}$)[a-z0-9_-]{1,63}(?:\.[a-z0-9_-]{1,63})+$/;
const DOMAIN = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/;
const ADDRESS = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@/;
const IPV4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9a-f:]*:[0-9a-f:.]*$/i;
const DQS_KEY = /^[a-z0-9]{10,63}$/i;

function ipv4Number(text: string): number | null {
  if (!IPV4.test(text)) return null;
  return text.split(".").reduce((total, part) => total * 256 + Number(part), 0);
}

function validCode(text: unknown): number | null {
  const value = typeof text === "string" ? ipv4Number(text.trim()) : null;
  if (value === null) return null;
  const inside = value >>> 24 === 127;
  const refusal = value >>> 8 === 0x7fffff;
  return inside && !refusal ? value : null;
}

/** An address or CIDR network, normalized, or null. IPv6 is kept as typed. */
function normalizeNet(text: string): string | null {
  const [address = "", prefix, extra] = text.trim().toLowerCase().split("/");
  if (extra !== undefined || (prefix !== undefined && !/^\d{1,3}$/.test(prefix))) return null;
  const v4 = ipv4Number(address);
  if (v4 !== null) {
    const bits = prefix === undefined ? 32 : Number(prefix);
    if (bits > 32) return null;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    const network = (v4 & mask) >>> 0;
    const dotted = [24, 16, 8, 0].map((shift) => (network >>> shift) & 255).join(".");
    return bits === 32 ? dotted : `${dotted}/${bits}`;
  }
  if (!IPV6.test(address) || !address.includes(":")) return null;
  const bits = prefix === undefined ? 128 : Number(prefix);
  if (bits > 128) return null;
  return bits === 128 ? address : `${address}/${bits}`;
}

function ipv4InNet(ip: string, net: string): boolean {
  const [network = "", prefix = "32"] = net.split("/");
  const a = ipv4Number(ip);
  const b = ipv4Number(network);
  if (a === null || b === null) return ip === net;
  const bits = Number(prefix);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (a & mask) >>> 0 === (b & mask) >>> 0;
}

const within = (name: string, domain: string) => name === domain || name.endsWith(`.${domain}`);

export class MockAntispam {
  #now: () => number;
  #seq = 1;
  #saved = false;
  #enabled = true;
  #junk = 5;
  #reject = 12;
  #weights = new Map<string, number>(SIGNALS);
  #blocklists: Blocklist[] = [];
  #senders: SenderEntry[] = [];

  constructor(now: () => number) {
    this.#now = now;
    const day = 86_400_000;
    const at = (daysAgo: number) => new Date(now() - daysAgo * day).toISOString();
    // Spamhaus added and switched on without a key: mail showed that it
    // refuses this server's resolver, so it protects nothing.
    const zen = this.#fromPreset(PRESETS[0]!, at(12));
    zen.enabled = true;
    zen.health = { status: "refused", answer: "127.255.255.254", checkedAt: at(0.01), source: "traffic" };
    const own: Blocklist = {
      id: this.#id("bl"),
      name: "Office blocklist",
      kind: "ip",
      preset: null,
      zone: "bl.rustpost.test",
      dqsKey: null,
      queryZone: "bl.rustpost.test",
      enabled: true,
      ipv6: false,
      action: "score",
      weight: 2.5,
      codes: [],
      health: { status: "ok", answer: null, checkedAt: at(3), source: "test" },
      createdAt: at(40),
    };
    this.#blocklists = [own, zen];
    const sender = (list: string, kind: string, value: string, action: string | null, note: string, daysAgo: number): SenderEntry => ({
      id: this.#id("s"),
      list,
      kind,
      value,
      action,
      note,
      createdAt: at(daysAgo),
    });
    this.#senders = [
      sender("allow", "domain", "partner.example", null, "Our bank", 2),
      sender("allow", "ip", "203.0.113.10", null, "Branch office relay", 30),
      sender("block", "address", "offers@loud-marketing.example", "reject", "", 5),
      sender("block", "ip", "198.51.100.0/24", "junk", "Scanner network", 60),
    ];
  }

  #id(prefix: string): string {
    this.#seq += 1;
    return `0193b7${prefix}-${String(this.#seq).padStart(4, "0")}`;
  }

  #fromPreset(preset: BlocklistPreset, createdAt: string): Blocklist {
    return {
      id: this.#id("bl"),
      name: preset.name,
      kind: preset.kind,
      preset: preset.id,
      zone: preset.zone,
      dqsKey: null,
      queryZone: preset.zone,
      enabled: false,
      ipv6: preset.ipv6,
      action: preset.action,
      weight: preset.weight,
      codes: preset.codes.map((rule) => ({ ...rule })),
      health: { status: "untested", answer: null, checkedAt: null, source: null },
      createdAt,
    };
  }

  #settings(): AntispamSettings {
    return {
      enabled: this.#enabled,
      junkThreshold: this.#junk,
      rejectThreshold: this.#reject,
      source: this.#saved ? "database" : "file",
      defaults: { junkThreshold: 5, rejectThreshold: 12 },
      signals: SIGNALS.map(([name, standard]) => ({ name, weight: this.#weights.get(name) ?? standard, default: standard })),
    };
  }

  /** The thresholds the content filter's policy starts from. */
  thresholds(): { junk: number; reject: number } {
    return { junk: this.#junk, reject: this.#reject };
  }

  /** The sender lists as the content filter's export writes them. */
  senderList(): { list: string; kind: string; value: string; action: string | null; note: string }[] {
    return this.#senders.map((entry) => ({ list: entry.list, kind: entry.kind, value: entry.value, action: entry.action ?? "accept", note: entry.note }));
  }

  handle(method: string, segments: string[], body: Json, search: URLSearchParams): Answer {
    const [section, id, action] = segments;
    const route = `${method} ${section ?? ""}${id ? "/:id" : ""}${action ? `/${action}` : ""}`;
    switch (route) {
      case "GET settings":
        return { status: 200, body: this.#settings() };
      case "PATCH settings":
        return this.#updateSettings(body);
      case "GET blocklist-presets":
        return { status: 200, body: { items: PRESETS } };
      case "GET blocklists":
        return { status: 200, body: { items: this.#blocklists, nextCursor: null, total: this.#blocklists.length } };
      case "POST blocklists":
        return this.#createBlocklist(body);
      case "POST lookup":
        return this.#lookup(body);
      case "GET senders":
        return this.#listSenders(search);
      case "POST senders":
        return this.#createSender(body);
    }
    if (section === "senders" && id && !action && method === "DELETE") {
      if (!this.#senders.some((entry) => entry.id === id)) return { status: 404 };
      this.#senders = this.#senders.filter((entry) => entry.id !== id);
      this.#saved = true;
      return { status: 204 };
    }
    if (section === "blocklists" && id) {
      const list = this.#blocklists.find((candidate) => candidate.id === id);
      if (!list) return { status: 404 };
      if (!action && method === "GET") return { status: 200, body: list };
      if (!action && method === "PATCH") return this.#updateBlocklist(list, body);
      if (!action && method === "DELETE") {
        this.#blocklists = this.#blocklists.filter((candidate) => candidate !== list);
        this.#saved = true;
        return { status: 204 };
      }
      if (action === "test" && method === "POST") return { status: 200, body: this.#test(list) };
    }
    return { status: 404 };
  }

  #updateSettings(body: Json): Answer {
    const errors: FieldError[] = [];
    let { junk, reject, enabled } = { junk: this.#junk, reject: this.#reject, enabled: this.#enabled };
    const inRange = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1000;
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== "boolean") errors.push({ field: "enabled", code: "value.invalid" });
      else enabled = body.enabled;
    }
    if (body.junkThreshold !== undefined) {
      if (inRange(body.junkThreshold)) junk = body.junkThreshold;
      else errors.push({ field: "junkThreshold", code: typeof body.junkThreshold === "number" ? "threshold.range" : "value.invalid" });
    }
    if (body.rejectThreshold !== undefined) {
      if (inRange(body.rejectThreshold)) reject = body.rejectThreshold;
      else errors.push({ field: "rejectThreshold", code: typeof body.rejectThreshold === "number" ? "threshold.range" : "value.invalid" });
    }
    if (errors.length === 0 && junk > reject) errors.push({ field: "rejectThreshold", code: "threshold.order" });
    const weights = new Map(this.#weights);
    for (const [name, value] of Object.entries((body.weights ?? {}) as Json)) {
      const standard = SIGNALS.find(([signal]) => signal === name)?.[1];
      const field = `weights.${name}`;
      if (standard === undefined) errors.push({ field, code: "signal.unknown" });
      else if (value === null) weights.set(name, standard);
      else if (typeof value !== "number") errors.push({ field, code: "value.invalid" });
      else if (!(value >= 0 && value <= 100)) errors.push({ field, code: "weight.range" });
      else weights.set(name, value);
    }
    if (errors.length > 0) return { status: 422, errors };
    this.#enabled = enabled;
    this.#junk = junk;
    this.#reject = reject;
    this.#weights = weights;
    this.#saved = true;
    return { status: 200, body: this.#settings() };
  }

  #checkCodes(value: unknown, errors: FieldError[]): ReturnCode[] {
    if (!Array.isArray(value) || value.length > 32) {
      errors.push({ field: "codes", code: "value.invalid" });
      return [];
    }
    const rules: ReturnCode[] = [];
    value.forEach((raw: Json, index) => {
      const first = validCode(raw.first);
      if (raw.first === undefined) errors.push({ field: `codes[${index}].first`, code: "value.required" });
      else if (first === null) errors.push({ field: `codes[${index}].first`, code: "code.invalid" });
      const given = raw.last !== undefined && raw.last !== null;
      const last = given ? validCode(raw.last) : first;
      if (given && last === null) errors.push({ field: `codes[${index}].last`, code: "code.invalid" });
      const meaning = typeof raw.meaning === "string" ? raw.meaning.trim() : "";
      if (meaning.length > 100) errors.push({ field: `codes[${index}].meaning`, code: "value.invalid" });
      if (first !== null && last !== null) {
        if (last < first) errors.push({ field: `codes[${index}].last`, code: "code.order" });
        rules.push({ first: String(raw.first).trim(), last: given ? String(raw.last).trim() : String(raw.first).trim(), meaning });
      }
    });
    return rules;
  }

  #checkZone(value: unknown, errors: FieldError[], except?: Blocklist): string {
    const zone = typeof value === "string" ? value.trim().toLowerCase().replace(/\.$/, "") : "";
    if (!zone) errors.push({ field: "zone", code: "value.required" });
    else if (!ZONE.test(zone)) errors.push({ field: "zone", code: "zone.invalid" });
    else if (this.#blocklists.some((list) => list !== except && list.zone === zone)) errors.push({ field: "zone", code: "zone.taken" });
    return zone;
  }

  #checkName(value: unknown, errors: FieldError[]): string {
    const name = typeof value === "string" ? value.trim() : "";
    if (!name) errors.push({ field: "name", code: "value.required" });
    else if (name.length > 100) errors.push({ field: "name", code: "value.invalid" });
    return name;
  }

  #checkKey(value: unknown, preset: BlocklistPreset | undefined, errors: FieldError[]): string | null {
    const key = typeof value === "string" ? value.trim() : "";
    if (!key) return null;
    if (!preset?.dqsZone) errors.push({ field: "dqsKey", code: "dqs.unsupported" });
    else if (!DQS_KEY.test(key)) errors.push({ field: "dqsKey", code: "dqs.invalid" });
    return key.toLowerCase();
  }

  #checkEnums(body: Json, errors: FieldError[]) {
    if (body.action !== undefined && !["reject", "junk", "score"].includes(body.action as string)) errors.push({ field: "action", code: "value.invalid" });
    if (body.kind !== undefined && !["ip", "domain"].includes(body.kind as string)) errors.push({ field: "kind", code: "value.invalid" });
    if (body.weight !== undefined && !(typeof body.weight === "number" && body.weight >= 0 && body.weight <= 100)) {
      errors.push({ field: "weight", code: typeof body.weight === "number" ? "weight.range" : "value.invalid" });
    }
  }

  static #queryZone(list: Blocklist): string {
    const preset = PRESETS.find((candidate) => candidate.id === list.preset);
    return preset?.dqsZone && list.dqsKey ? `${list.dqsKey}.${preset.dqsZone}` : list.zone;
  }

  #createBlocklist(body: Json): Answer {
    const errors: FieldError[] = [];
    const preset = PRESETS.find((candidate) => candidate.id === body.preset);
    if (body.preset !== undefined && !preset) errors.push({ field: "preset", code: "preset.unknown" });
    const list: Blocklist = preset
      ? this.#fromPreset(preset, new Date(this.#now()).toISOString())
      : {
          id: this.#id("bl"),
          name: "",
          kind: "ip",
          preset: null,
          zone: "",
          dqsKey: null,
          queryZone: "",
          enabled: false,
          ipv6: false,
          action: "reject",
          weight: 5,
          codes: [],
          health: { status: "untested", answer: null, checkedAt: null, source: null },
          createdAt: new Date(this.#now()).toISOString(),
        };
    if (body.name !== undefined || !preset) list.name = this.#checkName(body.name, errors);
    list.zone = body.zone !== undefined || !preset ? this.#checkZone(body.zone, errors) : this.#checkZone(preset.zone, errors);
    this.#checkEnums(body, errors);
    if (preset && body.kind !== undefined && body.kind !== preset.kind && !errors.some((error) => error.field === "kind")) {
      errors.push({ field: "kind", code: "value.invalid" });
    }
    if (typeof body.kind === "string") list.kind = body.kind;
    if (typeof body.action === "string") list.action = body.action;
    if (typeof body.weight === "number") list.weight = body.weight;
    if (body.codes !== undefined) list.codes = this.#checkCodes(body.codes, errors);
    list.dqsKey = this.#checkKey(body.dqsKey, preset, errors);
    if (errors.length > 0) return { status: 422, errors };
    list.enabled = body.enabled === true;
    if (typeof body.ipv6 === "boolean") list.ipv6 = body.ipv6;
    if (list.kind !== "ip") list.ipv6 = false;
    list.queryZone = MockAntispam.#queryZone(list);
    this.#blocklists.push(list);
    this.#saved = true;
    return { status: 201, body: list };
  }

  #updateBlocklist(list: Blocklist, body: Json): Answer {
    const errors: FieldError[] = [];
    const next: Blocklist = { ...list };
    const preset = PRESETS.find((candidate) => candidate.id === list.preset);
    if (body.name !== undefined) next.name = this.#checkName(body.name, errors);
    if (body.zone !== undefined) next.zone = this.#checkZone(body.zone, errors, list);
    if (body.dqsKey !== undefined) next.dqsKey = this.#checkKey(body.dqsKey, preset, errors);
    this.#checkEnums(body, errors);
    if (typeof body.action === "string") next.action = body.action;
    if (typeof body.weight === "number") next.weight = body.weight;
    if (typeof body.enabled === "boolean") next.enabled = body.enabled;
    if (typeof body.ipv6 === "boolean") next.ipv6 = body.ipv6 && next.kind === "ip";
    if (body.codes !== undefined) next.codes = this.#checkCodes(body.codes, errors);
    if (errors.length > 0) return { status: 422, errors };
    next.queryZone = MockAntispam.#queryZone(next);
    if (next.queryZone !== list.queryZone) next.health = { status: "untested", answer: null, checkedAt: null, source: null };
    Object.assign(list, next);
    this.#saved = true;
    return { status: 200, body: list };
  }

  /** How the mock's DNS treats a blocklist. */
  static #behaviour(list: Blocklist): HealthStatus {
    const zone = list.queryZone;
    const under = (domain: string) => zone === domain || zone.endsWith(`.${domain}`);
    if (under("spamhaus.org")) return "refused";
    if (under("barracudacentral.org") || zone.includes("slow")) return "timeout";
    if (zone.includes("missing")) return "not_found";
    if (zone.includes("wild")) return "lists_everything";
    if (zone.includes("v4only") && list.ipv6) return "no_ipv6";
    return "ok";
  }

  #test(list: Blocklist) {
    const status = MockAntispam.#behaviour(list);
    const reverse = (ip: string) => ip.split(".").reverse().join(".");
    const entries: [string, string, boolean][] =
      list.kind === "domain"
        ? [
            [list.preset === "spamhaus-dbl" ? "dbltest.com" : "test", "", true],
            ["invalid", "", false],
          ]
        : [
            ["127.0.0.2", reverse("127.0.0.2"), true],
            ["127.0.0.1", reverse("127.0.0.1"), false],
            ...(list.ipv6 ? ([["::FFFF:7F00:2", "2.0.0.0.0.0.f.7.f.f.f.f.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0", true]] as [string, string, boolean][]) : []),
          ];
    const probes: BlocklistProbe[] = entries.map(([subject, reversed, listed]) => {
      const v6 = subject.includes(":");
      let outcome = listed ? "listed" : "not_listed";
      if (status === "refused") outcome = "refused";
      else if (status === "timeout") outcome = "timeout";
      else if (status === "not_found") outcome = "not_listed";
      else if (status === "lists_everything") outcome = "listed";
      else if (status === "no_ipv6" && v6) outcome = "not_listed";
      const answers = outcome === "refused" ? ["127.255.255.254"] : outcome === "listed" ? [list.kind === "domain" ? "127.0.1.2" : "127.0.0.2"] : [];
      return { subject, query: `${reversed || subject}.${list.queryZone}.`, expect: listed ? "listed" : "not_listed", outcome, answers };
    });
    const checkedAt = new Date(this.#now()).toISOString();
    const answer = status === "refused" ? "127.255.255.254" : null;
    list.health = { status, answer, checkedAt, source: "test" };
    return { status, answer, checkedAt, probes, blocklist: list };
  }

  #lookup(body: Json): Answer {
    const text = typeof body.value === "string" ? body.value.trim().toLowerCase().replace(/\.$/, "") : "";
    if (!text) return { status: 422, errors: [{ field: "value", code: "value.required" }] };
    const invalid: Answer = { status: 422, errors: [{ field: "value", code: "lookup.invalid" }] };
    let kind: "ip" | "domain" | "address";
    let domain = "";
    if (!text.includes("/") && normalizeNet(text)) kind = "ip";
    else if (text.includes("@")) {
      domain = text.slice(text.lastIndexOf("@") + 1);
      if (!ADDRESS.test(text) || !DOMAIN.test(domain)) return invalid;
      kind = "address";
    } else if (DOMAIN.test(text)) {
      kind = "domain";
      domain = text;
    } else return invalid;

    const v6 = kind === "ip" && text.includes(":");
    const listed = kind === "ip" ? text.endsWith(".66") : within(domain, "spam.example");
    const results: LookupResult[] = this.#blocklists
      .filter((list) => list.enabled && (kind === "ip" ? list.kind === "ip" && (!v6 || list.ipv6) : list.kind === "domain"))
      .map((list) => {
        const behaviour = MockAntispam.#behaviour(list);
        const base = { id: list.id, name: list.name, queryZone: list.queryZone, action: list.action };
        if (behaviour === "refused") return { ...base, outcome: "refused", answers: ["127.255.255.254"], meanings: [] };
        if (behaviour === "timeout") return { ...base, outcome: "timeout", answers: [], meanings: [] };
        if (!listed && behaviour !== "lists_everything") return { ...base, outcome: "not_listed", answers: [], meanings: [] };
        const rule = list.codes.find((candidate) => candidate.meaning === "XBL") ?? list.codes[0];
        const answer = rule?.first ?? (list.kind === "domain" ? "127.0.1.2" : "127.0.0.2");
        return { ...base, outcome: "listed", answers: [answer], meanings: rule?.meaning ? [rule.meaning] : [] };
      });
    const senders = this.#senders.filter((entry) => {
      if (kind === "ip") return entry.kind === "ip" && ipv4InNet(text, entry.value);
      if (entry.kind === "domain") return within(domain, entry.value);
      return kind === "address" && entry.kind === "address" && entry.value === text;
    });
    return { status: 200, body: { value: text, kind, results, senders } };
  }

  #listSenders(search: URLSearchParams): Answer {
    const list = search.get("list");
    if (list && list !== "allow" && list !== "block") return { status: 422, errors: [{ field: "list", code: "value.invalid" }] };
    const q = (search.get("q") ?? "").trim().toLowerCase();
    const items = [...this.#senders]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .filter((entry) => !list || entry.list === list)
      .filter((entry) => !q || entry.value.includes(q) || entry.note.toLowerCase().includes(q));
    return { status: 200, body: { items, nextCursor: null, total: items.length } };
  }

  #createSender(body: Json): Answer {
    const errors: FieldError[] = [];
    for (const [field, allowed] of [
      ["list", ["allow", "block"]],
      ["kind", ["address", "domain", "ip"]],
    ] as const) {
      if (body[field] === undefined) errors.push({ field, code: "value.required" });
      else if (!(allowed as readonly unknown[]).includes(body[field])) errors.push({ field, code: "value.invalid" });
    }
    const raw = typeof body.value === "string" ? body.value.trim().toLowerCase() : "";
    let value = raw.replace(/\.$/, "");
    if (!raw) errors.push({ field: "value", code: "value.required" });
    else if (body.kind === "address") {
      if (!ADDRESS.test(value) || !DOMAIN.test(value.slice(value.lastIndexOf("@") + 1))) errors.push({ field: "value", code: "address.invalid" });
    } else if (body.kind === "domain") {
      if (!DOMAIN.test(value)) errors.push({ field: "value", code: "domain.invalid" });
    } else if (body.kind === "ip") {
      const net = normalizeNet(raw);
      if (net) value = net;
      else errors.push({ field: "value", code: "cidr.invalid" });
    }
    const action = body.action === undefined || body.action === null ? null : body.action;
    if (action !== null && (body.list === "allow" || (action !== "reject" && action !== "junk"))) errors.push({ field: "action", code: "value.invalid" });
    const note = typeof body.note === "string" ? body.note.trim() : "";
    if (note.length > 200) errors.push({ field: "note", code: "value.invalid" });
    if (errors.length === 0 && this.#senders.some((entry) => entry.kind === body.kind && entry.value === value)) {
      errors.push({ field: "value", code: "sender.duplicate" });
    }
    if (errors.length > 0) return { status: 422, errors };
    const entry: SenderEntry = {
      id: this.#id("s"),
      list: body.list as string,
      kind: body.kind as string,
      value,
      action: body.list === "block" ? ((action as string | null) ?? "reject") : null,
      note,
      createdAt: new Date(this.#now()).toISOString(),
    };
    this.#senders.push(entry);
    this.#saved = true;
    return { status: 201, body: entry };
  }
}
