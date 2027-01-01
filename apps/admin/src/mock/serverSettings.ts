import type { ServerInfo, StoredServerSettings } from "../api/serverSettings.ts";
import type { FieldError } from "../api/types.ts";
import type { Answer } from "./antispam.ts";

/** The server settings (server docs/server-settings.md), in memory. */

type Json = Record<string, unknown>;

/** RFC 3339 without fractions, as the server writes it. */
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

const RANGES: [group: string | null, name: string, low: number, high: number][] = [
  ["failedLogins", "perUser", 3, 1000],
  ["failedLogins", "perClient", 5, 10_000],
  ["failedLogins", "windowMinutes", 1, 240],
  ["connectionsPerClient", "imap", 5, 2048],
  ["connectionsPerClient", "smtp", 2, 512],
  ["connectionsPerClient", "submission", 2, 512],
  ["connectionsPerClient", "managesieve", 1, 1024],
  [null, "maxRecipientsPerHour", 1, 1_000_000],
];

/** The network as the server writes it, without host bits, or what is wrong with it. */
function parseNetwork(text: string): { network: string } | { code: string } {
  const [address = "", prefix, ...rest] = text.trim().split("/");
  const v4 = /^((0|[1-9]\d{0,2})\.){3}(0|[1-9]\d{0,2})$/.test(address) && address.split(".").every((part) => Number(part) <= 255);
  const v6 = !v4 && address.includes(":") && URL.canParse(`http://[${address}]/`);
  const full = v4 ? 32 : 128;
  const bits = prefix === undefined ? full : /^\d{1,3}$/.test(prefix) ? Number(prefix) : NaN;
  if (rest.length > 0 || !(v4 || v6) || !(bits <= full)) return { code: "cidr.invalid" };
  if (bits < (v4 ? 8 : 16)) return { code: "network.too_wide" };
  let plain = address.toLowerCase();
  if (v4) {
    const value = address.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
    const masked = value - (value % 2 ** (32 - bits));
    plain = [24, 16, 8, 0].map((shift) => Math.floor(masked / 2 ** shift) % 256).join(".");
  }
  return { network: bits === full ? plain : `${plain}/${bits}` };
}

const INFO: ServerInfo = {
  hostname: "mail.rustpost.test",
  version: "0.1.0",
  listeners: [
    { service: "smtp", address: "[::]:25" },
    { service: "submission", address: "[::]:587" },
    { service: "submissions", address: "[::]:465" },
    { service: "imap", address: "[::]:143" },
    { service: "imaps", address: "[::]:993" },
    { service: "managesieve", address: "[::]:4190" },
    { service: "http", address: "[::]:443" },
  ],
  database: { host: "postgres:5432", name: "rustpost" },
  blobs: { backend: "fs", location: "/var/lib/rustpost/blobs" },
  tls: "managed",
  queueWorker: true,
  features: [
    { name: "tracking", enabled: true },
    { name: "calendar", enabled: true },
    { name: "contacts", enabled: true },
    { name: "crypto", enabled: true },
    { name: "autoconfig", enabled: true },
    { name: "mcp", enabled: false },
  ],
};

export class MockServerSettings {
  #now: () => number;
  info = INFO;
  stored: StoredServerSettings = {
    failedLogins: { perUser: 10, perClient: 30, windowMinutes: 15 },
    connectionsPerClient: { imap: 128, smtp: 50, submission: 50, managesieve: 16 },
    trustedNetworks: [],
    trustMicrosoft: true,
    maxRecipientsPerHour: 1000,
    revision: 0,
    updatedAt: null,
  };

  constructor(now: () => number) {
    this.#now = now;
  }

  /** Test helper: another administrator saves. */
  changeAs(change: Partial<StoredServerSettings>): void {
    this.stored = { ...this.stored, ...change, revision: this.stored.revision + 1, updatedAt: iso(this.#now()) };
  }

  handle(method: string, body: Json): Answer {
    if (method === "GET") return { status: 200, body: this.stored };
    if (method !== "PUT") return { status: 404 };
    const errors: FieldError[] = [];
    for (const [group, name, low, high] of RANGES) {
      const value = group ? (body[group] as Json | undefined)?.[name] : body[name];
      if (typeof value !== "number" || !Number.isInteger(value) || value < low || value > high) {
        errors.push({ field: group ? `${group}.${name}` : name, code: "value.range" });
      }
    }
    if (typeof body.trustMicrosoft !== "boolean") errors.push({ field: "trustMicrosoft", code: "value.required" });
    if (typeof body.expectedRevision !== "number") errors.push({ field: "expectedRevision", code: "value.required" });
    const networks = Array.isArray(body.trustedNetworks) ? (body.trustedNetworks as { network: string; note?: string }[]) : null;
    if (!networks) errors.push({ field: "trustedNetworks", code: "value.required" });
    else if (networks.length > 200) errors.push({ field: "trustedNetworks", code: "network.limit" });
    const seen = new Set<string>();
    const trustedNetworks = (networks && networks.length <= 200 ? networks : []).map(({ network, note = "" }, index) => {
      const parsed = parseNetwork(network);
      const row = { network: "network" in parsed ? parsed.network : network, note: note.trim() };
      const code = "code" in parsed ? parsed.code : seen.has(row.network) ? "network.duplicate" : null;
      if (code) errors.push({ field: `trustedNetworks[${index}].network`, code });
      if ([...row.note].length > 200 || /\p{Cc}/u.test(row.note)) errors.push({ field: `trustedNetworks[${index}].note`, code: "value.invalid" });
      seen.add(row.network);
      return row;
    });
    if (errors.length > 0) return { status: 422, errors };
    if (body.expectedRevision !== this.stored.revision) return { status: 409, code: "settings.changed" };
    const { failedLogins, connectionsPerClient, trustMicrosoft, maxRecipientsPerHour } = body as unknown as StoredServerSettings;
    this.stored = {
      failedLogins,
      connectionsPerClient,
      trustedNetworks,
      trustMicrosoft,
      maxRecipientsPerHour,
      revision: this.stored.revision + 1,
      updatedAt: iso(this.#now()),
    };
    return { status: 200, body: this.stored };
  }
}
