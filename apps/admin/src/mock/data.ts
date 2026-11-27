import type { Grant } from "../api/types.ts";
import { ADMIN_PASSWORD, DEMO_PASSWORD } from "./credentials.ts";

export interface MockDomain {
  name: string;
  createdAt: string;
}

export interface MockUser {
  id: string;
  address: string;
  displayName: string;
  password: string;
  disabled: boolean;
  quotaBytes: number | null;
  usedBytes: number;
  messages: number;
  grants: Grant[];
  createdAt: string;
  lastLoginAt: string | null;
}

export interface MockAlias {
  address: string;
  userId: string;
}

export const SERVER_HOSTNAME = "mail.rustmail.test";
export const SERVER_VERSION = "0.4.0-dev";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

export const DOMAINS: MockDomain[] = [
  { name: "rustmail.test", createdAt: "2026-03-02T09:14:00Z" },
  { name: "example.org", createdAt: "2026-05-14T16:40:00Z" },
  { name: "acme.example", createdAt: "2026-09-30T11:05:00Z" },
];

type Seed = [local: string, domain: string, name: string, extra?: Partial<MockUser>];

const SERVER_ADMIN: Grant = { role: "server_admin", scope: "*" };
const domainAdmin = (scope: string): Grant => ({ role: "domain_admin", scope });

const SEEDS: Seed[] = [
  ["admin", "rustmail.test", "Alex Moreno", { grants: [SERVER_ADMIN], password: ADMIN_PASSWORD, quotaBytes: null }],
  ["priya", "rustmail.test", "Priya Natarajan", { grants: [SERVER_ADMIN, domainAdmin("acme.example")] }],
  ["ops", "rustmail.test", "Operations", { quotaBytes: 2 * GiB }],
  ["backup", "rustmail.test", "Backup reports", { lastLoginAt: null }],
  ["jonas", "rustmail.test", "Jonas Lindqvist"],
  ["lucia", "example.org", "Lucía Fernández", { grants: [domainAdmin("example.org")] }],
  ["ana", "example.org", "Ana Souza"],
  ["bruno", "example.org", "Bruno Costa"],
  ["chloe", "example.org", "Chloé Martin"],
  ["david", "example.org", "David Cohen"],
  ["elif", "example.org", "Elif Yılmaz"],
  ["farah", "example.org", "Farah Haddad"],
  ["gabriel", "example.org", "Gabriel Rossi"],
  ["hana", "example.org", "Hana Novak"],
  ["ines", "example.org", "Inés Duarte", { quotaBytes: 1 * GiB }],
  ["jamal", "example.org", "Jamal Bakr"],
  ["karin", "example.org", "Karin Holm"],
  ["leo", "example.org", "Leo Fischer"],
  ["mei", "example.org", "Mei Chen"],
  ["nadia", "example.org", "Nadia Petrova"],
  ["omar", "example.org", "Omar Farouk", { grants: [domainAdmin("example.org")] }],
  ["paula", "example.org", "Paula Ortiz"],
  ["quentin", "example.org", "Quentin Dubois"],
  ["rosa", "example.org", "Rosa Jiménez"],
  ["tomas.weber", "example.org", "Tomás Weber", { disabled: true, lastLoginAt: "2026-08-03T07:12:00Z" }],
  ["kenji", "acme.example", "Kenji Watanabe", { grants: [domainAdmin("acme.example")] }],
  ["amara", "acme.example", "Amara Okafor"],
  ["ben", "acme.example", "Ben Carter"],
  ["carmen", "acme.example", "Carmen Vidal"],
  ["dmitri", "acme.example", "Dmitri Volkov"],
  ["eva", "acme.example", "Eva Schmidt"],
  ["felix", "acme.example", "Felix Berg", { grants: [domainAdmin("example.org")] }],
  ["grace", "acme.example", "Grace Mensah"],
  ["hugo", "acme.example", "Hugo Lefèvre"],
  ["isabel", "acme.example", "Isabel Cruz"],
  ["jun", "acme.example", "Jun Park"],
  ["layla", "acme.example", "Layla Hassan"],
  ["marco", "acme.example", "Marco Bianchi"],
  ["noor", "acme.example", "Noor Rahman"],
  ["sofia", "acme.example", "Sofia Andersson", { quotaBytes: 5 * GiB }],
];

/** A deterministic pseudo-random number in [0, 1) for seed index `n`. */
function noise(n: number, salt: number): number {
  const x = Math.sin(n * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function userId(n: number): string {
  const hex = (value: number, width: number) => value.toString(16).padStart(width, "0").slice(-width);
  return `0193a4c2-${hex(0x7a00 + n, 4)}-7${hex(n * 37, 3)}-8${hex(n * 131, 3)}-${hex(n * 2654435761, 12)}`;
}

function isoDaysAgo(base: number, days: number): string {
  return new Date(base - days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function buildUsers(now: number): MockUser[] {
  return SEEDS.map(([local, domain, displayName, extra = {}], n) => {
    const quotas = [null, 10 * GiB, 5 * GiB, null, 20 * GiB];
    const quotaBytes = "quotaBytes" in extra ? (extra.quotaBytes ?? null) : (quotas[n % quotas.length] ?? null);
    const cap = quotaBytes ?? 8 * GiB;
    const usedBytes = Math.round(cap * (0.04 + 0.7 * noise(n, 1)) / MiB) * MiB;
    const created = DOMAINS.find((candidate) => candidate.name === domain)?.createdAt ?? "2026-03-02T09:14:00Z";
    return {
      id: userId(n + 1),
      address: `${local}@${domain}`,
      displayName,
      password: DEMO_PASSWORD,
      disabled: false,
      quotaBytes,
      usedBytes: n === 14 ? Math.round(quotaBytes ? quotaBytes * 0.93 : usedBytes) : usedBytes,
      messages: Math.round(300 + 9000 * noise(n, 2)),
      grants: [],
      createdAt: new Date(Date.parse(created) + n * 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
      lastLoginAt: isoDaysAgo(now, Math.floor(30 * noise(n, 3))),
      ...extra,
    };
  });
}

export function buildAliases(users: MockUser[]): MockAlias[] {
  const id = (address: string) => users.find((user) => user.address === address)?.id ?? "";
  return [
    ["postmaster@rustmail.test", "admin@rustmail.test"],
    ["abuse@rustmail.test", "admin@rustmail.test"],
    ["alerts@rustmail.test", "ops@rustmail.test"],
    ["sales@example.org", "lucia@example.org"],
    ["hello@example.org", "lucia@example.org"],
    ["info@example.org", "ana@example.org"],
    ["press@example.org", "chloe@example.org"],
    ["support@acme.example", "kenji@acme.example"],
    ["billing@acme.example", "eva@acme.example"],
    ["jobs@acme.example", "grace@acme.example"],
    ["k.watanabe@acme.example", "kenji@acme.example"],
  ].map(([address, owner]) => ({ address: address ?? "", userId: id(owner ?? "") }));
}

export function dnsRecords(domain: string) {
  return [
    { type: "MX", name: `${domain}.`, value: `10 ${SERVER_HOSTNAME}.`, purpose: "mx", required: true },
    { type: "TXT", name: `${domain}.`, value: "v=spf1 mx -all", purpose: "spf", required: true },
    {
      type: "TXT",
      name: `_dmarc.${domain}.`,
      value: `v=DMARC1; p=quarantine; rua=mailto:postmaster@${domain}`,
      purpose: "dmarc",
      required: true,
    },
    { type: "CNAME", name: `autoconfig.${domain}.`, value: `${SERVER_HOSTNAME}.`, purpose: "autoconfig", required: false },
    { type: "CNAME", name: `autodiscover.${domain}.`, value: `${SERVER_HOSTNAME}.`, purpose: "autoconfig", required: false },
    { type: "SRV", name: `_submissions._tcp.${domain}.`, value: `0 1 465 ${SERVER_HOSTNAME}.`, purpose: "srv", required: false },
    { type: "SRV", name: `_imaps._tcp.${domain}.`, value: `0 1 993 ${SERVER_HOSTNAME}.`, purpose: "srv", required: false },
    { type: "SRV", name: `_autodiscover._tcp.${domain}.`, value: `0 1 443 ${SERVER_HOSTNAME}.`, purpose: "srv", required: false },
  ];
}
