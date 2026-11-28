import type { Grant, UserDirectory } from "../api/types.ts";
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
  directory: UserDirectory;
}

export interface MockAlias {
  address: string;
  userId: string;
}

export const SERVER_HOSTNAME = "mail.rustpost.test";
export const SERVER_VERSION = "0.4.0-dev";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

export const DOMAINS: MockDomain[] = [
  { name: "rustpost.test", createdAt: "2026-03-02T09:14:00Z" },
  { name: "example.org", createdAt: "2026-05-14T16:40:00Z" },
  { name: "acme.example", createdAt: "2026-09-30T11:05:00Z" },
];

type Seed = [local: string, domain: string, name: string, extra?: Partial<MockUser>];

const SERVER_ADMIN: Grant = { role: "server_admin", scope: "*" };
const domainAdmin = (scope: string): Grant => ({ role: "domain_admin", scope });

const SEEDS: Seed[] = [
  ["admin", "rustpost.test", "Alex Moreno", { grants: [SERVER_ADMIN], password: ADMIN_PASSWORD, quotaBytes: null }],
  ["priya", "rustpost.test", "Priya Natarajan", { grants: [SERVER_ADMIN, domainAdmin("acme.example")] }],
  ["ops", "rustpost.test", "Operations", { quotaBytes: 2 * GiB }],
  ["backup", "rustpost.test", "Backup reports", { lastLoginAt: null }],
  ["jonas", "rustpost.test", "Jonas Lindqvist"],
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

/** An entry with nothing filled in, shown in the directory. */
export function emptyDirectory(): UserDirectory {
  return { hidden: false, givenName: null, surname: null, title: null, department: null, workPhone: null, mobilePhone: null };
}

/** Directory details administrators filled in (contacts.md 6.1); everyone else is shown with nothing extra. */
const DIRECTORY: Record<string, Partial<UserDirectory>> = {
  "admin@rustpost.test": { givenName: "Alex", surname: "Moreno", title: "IT administrator", department: "IT", workPhone: "+34 910 000 100" },
  "ops@rustpost.test": { hidden: true },
  "backup@rustpost.test": { hidden: true },
  "jonas@rustpost.test": { givenName: "Jonas", surname: "Lindqvist", title: "Site reliability engineer", department: "Operations", workPhone: "+46 8 123 456 00", mobilePhone: "+46 70 123 45 67" },
  "lucia@example.org": { givenName: "Lucía", surname: "Fernández", title: "Account manager", department: "Sales", workPhone: "+34 910 000 000", mobilePhone: "+34 600 000 000" },
  "farah@example.org": { givenName: "Farah", surname: "Haddad", title: "Designer", department: "Product" },
  "kenji@acme.example": { givenName: "Kenji", surname: "Watanabe", title: "Office manager", department: "Administration", workPhone: "+81 3-1234-5678" },
  "tomas.weber@example.org": { hidden: true },
};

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
      directory: { ...emptyDirectory(), ...DIRECTORY[`${local}@${domain}`] },
      ...extra,
    };
  });
}

export function buildAliases(users: MockUser[]): MockAlias[] {
  const id = (address: string) => users.find((user) => user.address === address)?.id ?? "";
  return [
    ["postmaster@rustpost.test", "admin@rustpost.test"],
    ["abuse@rustpost.test", "admin@rustpost.test"],
    ["alerts@rustpost.test", "ops@rustpost.test"],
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
