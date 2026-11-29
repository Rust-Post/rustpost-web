import type { ContactCard } from "@rustpost/jmap-client";
import { ANA, DEMO_USER, IRENE, LUCAS, MARCO, type MockUser } from "./calendarData.ts";

/**
 * Sample data for the contacts mock: the demo user's books (about 300
 * contacts, groups in both stored forms, a book shared with Irene), books two
 * colleagues share with the demo user, a directory of 2,000 visible entries,
 * and recent recipients. Everything is generated from a fixed seed, so ids
 * and names are the same on every run.
 */

/** The contacts fields a seed sets; ids, books and times come from the store. */
export type CardFields = Omit<ContactCard, "id" | "addressBookIds" | "uid" | "created" | "updated" | "media" | "rustpost:hasKey"> & { uid?: string };

export interface CardSeed {
  /** For references between seeds (group members) and for tests. */
  key?: string;
  book: string;
  fields: CardFields;
  /** Generate an initials photo. */
  photo?: boolean;
  keys?: { mediaType: string; data: string }[];
  /** The stored vCard version; groups also pick their stored form from it. */
  version?: "3.0" | "4.0";
  /** Group members, by seed key; resolved to `urn:uuid:` UIDs. */
  memberKeys?: string[];
  /** Raw member values added as they are (an unresolvable UID). */
  extraMembers?: string[];
  /** Days before now it was created. */
  age?: number;
}

export interface BookSeed {
  key: string;
  owner: string;
  name: string;
  isDefault?: boolean;
  description?: string;
  /** Grantee account id to access. */
  shares?: Record<string, "read" | "write">;
}

export interface DirectorySeed {
  accountId: string;
  displayName: string;
  givenName: string | null;
  surname: string | null;
  emails: string[];
  title: string | null;
  department: string | null;
  workPhone: string | null;
  mobilePhone: string | null;
  hidden: boolean;
  disabled: boolean;
  hasKeys: boolean;
}

export interface RecentSeed {
  address: string;
  name: string | null;
  sendCount: number;
  /** Days since the last send. */
  lastSentDaysAgo: number;
}

export const DIRECTORY_ACCOUNT_ID = "dir-o1rustpost";
export const DIRECTORY_DOMAIN = "rustpost.test";

export const BOOK_SEEDS: BookSeed[] = [
  { key: "own", owner: DEMO_USER.accountId, name: "Contacts", isDefault: true },
  { key: "suppliers", owner: DEMO_USER.accountId, name: "Suppliers", description: "Print shops, venues and other suppliers", shares: { [IRENE.accountId]: "read" } },
  { key: "ana", owner: ANA.accountId, name: "Contacts", isDefault: true },
  { key: "platform", owner: ANA.accountId, name: "Platform team contacts", shares: { [DEMO_USER.accountId]: "write", [LUCAS.accountId]: "write" } },
  { key: "marco", owner: MARCO.accountId, name: "Contacts", isDefault: true },
  { key: "football", owner: MARCO.accountId, name: "Football club", shares: { [DEMO_USER.accountId]: "read" } },
  { key: "irene", owner: IRENE.accountId, name: "Contacts", isDefault: true },
  { key: "lucas", owner: LUCAS.accountId, name: "Contacts", isDefault: true },
];

/** A small deterministic PRNG (mulberry32). */
export function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A UUID-shaped, deterministic id. */
export function fakeUuid(n: number, salt = 0): string {
  const hex = (value: number, length: number) => (value >>> 0).toString(16).padStart(length, "0").slice(-length);
  const a = Math.imul(n + 1, 2654435761) ^ salt;
  const b = Math.imul(n + 7, 40503) ^ (salt * 31);
  return `${hex(a, 8)}-${hex(b, 4)}-4${hex(b >>> 4, 3)}-8${hex(a >>> 3, 3)}-${hex(Math.imul(a, 31), 6)}${hex(n, 6)}`;
}

const GIVEN = [
  "Álvaro", "Élodie", "Øyvind", "Ingrid", "Mateo", "Emma", "Olivia", "Noah", "Liam", "Chloé", "Zoë", "Björn", "Søren", "Inés", "Marta",
  "Pablo", "Javier", "Carmen", "Hugo", "Léa", "Jules", "Amélie", "François", "Giulia", "Luca", "Francesca", "Matteo", "Sven", "Astrid",
  "Freya", "Nils", "Anja", "Jan", "Petra", "Tomasz", "Agnieszka", "Zofia", "Dorota", "Mia", "Ben", "Finn", "Klara", "Jonas", "Elif",
  "Mehmet", "Ayşe", "Yusuf", "Hana", "Priya", "Arjun", "Kenji", "Yuki", "Wei", "Mei", "Diego", "Valentina", "Camila", "Santiago",
  "Isabela", "Rafael", "Beatriz", "Tiago", "Joana", "Quentin", "Ulla", "Xavier", "Yara", "Zeno", "Oskar", "Vera", "Ximena", "Raúl",
  "Úrsula", "Íñigo", "Ángela", "Daniela", "Emilio", "Gonzalo", "Nerea", "Rocío", "Teresa", "Victor", "Wanda", "Gustav", "Helga",
];
const SURNAMES = [
  "Ñúñez", "Martínez", "López", "Sánchez", "Pérez", "Gómez", "Díaz", "Moreno", "Muñoz", "Álvarez", "Alonso", "Gutiérrez", "Navarro",
  "Torres", "Domínguez", "Vázquez", "Ramos", "Gil", "Ramírez", "Serrano", "Blanco", "Suárez", "Molina", "Morales", "Ortega", "Delgado",
  "Castro", "Ortiz", "Rubio", "Marín", "Sanz", "Iglesias", "Medina", "Garrido", "Cortés", "Castillo", "Santos", "Lozano", "Guerrero",
  "Cano", "Prieto", "Méndez", "Cruz", "Calvo", "Gallego", "León", "Márquez", "Peña", "Flores", "Cabrera", "Campos", "Vega", "Fuentes",
  "Carrasco", "Caballero", "Reyes", "Nieto", "Aguilar", "Pascual", "Santana", "Herrero", "Lorenzo", "Hidalgo", "Montero", "Ibáñez",
  "Ferrer", "Durán", "Benítez", "Mora", "Vicente", "Arias", "Vargas", "Carmona", "Crespo", "Román", "Pastor", "Soto", "Sáez", "Velasco",
  "Müller", "Schmidt", "Dubois", "Rossi", "Bianchi", "Jensen", "Nielsen", "Hansen", "Andersson", "Johansson", "Novak", "Kowalski",
  "Nowak", "Yılmaz", "Kaya", "Østergaard", "Zimmermann", "Quinn", "Underwood", "Young", "Xu", "Ito", "Tanaka", "Kim", "Park", "Nguyen",
  "Okafor", "Haddad", "O'Brien", "D'Angelo", "Weiß", "Łukasik", "Ćirić",
];
/** Names in other scripts, so the jump bar has letters after Z. */
const OTHER_SCRIPTS: [given: string, surname: string][] = [
  ["ليلى", "حداد"], ["عمر", "منصور"], ["فاطمة", "الخطيب"], ["يوسف", "سليمان"], ["سارة", "منصور"], ["خالد", "حداد"], ["مريم", "سليمان"],
  ["أحمد", "الخطيب"], ["Дмитрий", "Петров"], ["Ольга", "Иванова"], ["Иван", "Смирнов"], ["Анна", "Кузнецова"], ["Сергей", "Петров"],
  ["Юлия", "Смирнова"], ["Νίκος", "Παπαδόπουλος"], ["Ελένη", "Οικονόμου"], ["Γιώργος", "Γεωργίου"], ["Μαρία", "Παπαδοπούλου"],
];
const COMPANIES = [
  "Brindlemoor", "Wrenhollow", "Quillfern Labs", "Acme Iberia", "Pellmoor", "Lumen Studio", "Orbital Freight", "Café La Esquina", "Copperfinch",
  "Kestrel Analytics", "Bodega Sol", "Fjord Design", "Atlas Legal", "Verde Energía", "Mosaic Media", "Hearth & Home", "Quarry Tools",
];
const UNITS = ["Sales", "Engineering", "Design", "Support", "Finance", "Marketing", "Operations", "Legal"];
const TITLES = [
  "Account manager", "Software engineer", "Designer", "Product manager", "Support specialist", "Accountant", "HR partner", "Sales lead",
  "Data analyst", "Office manager", "Legal counsel", "Marketing lead", "QA engineer", "Site reliability engineer", "Recruiter", "Founder",
];
const DOMAINS = ["example.com", "example.net", "example.org", "mail.example", "correo.example", "buzon.example"];
const CITIES: [street: string, locality: string, region: string, postcode: string, country: string, code: string][] = [
  ["Calle Colón 12", "Valencia", "Valencia", "46004", "Spain", "ES"],
  ["Gran Vía 28", "Madrid", "Madrid", "28013", "Spain", "ES"],
  ["Rue de Rivoli 99", "Paris", "", "75001", "France", "FR"],
  ["Via Roma 4", "Torino", "TO", "10121", "Italy", "IT"],
  ["Storgatan 7", "Malmö", "", "211 34", "Sweden", "SE"],
  ["Friedrichstraße 43", "Berlin", "", "10117", "Germany", "DE"],
  ["1 Market St", "San Francisco", "CA", "94105", "United States", "US"],
];
const KEYWORDS = ["Clients", "Friends", "Conference", "Suppliers", "Family", "Neighbours"];
const NOTES = [
  "Prefers calls in the morning.",
  "Met at the Valencia meetup. Slides: https://example.com/slides",
  "Vegetarian. Allergic to nuts.",
  "Ask about the Q1 renewal.",
  "Speaks Spanish and Portuguese.",
];

/** Lowercase ASCII for addresses: accents dropped, other scripts skipped. */
export function asciiLocal(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/ß/g, "ss")
    .replace(/[øØ]/g, "o")
    .replace(/[łŁ]/g, "l")
    .replace(/ı/g, "i")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 24);
}

function name(given: string, surname: string) {
  return {
    components: [
      { kind: "given", value: given },
      { kind: "surname", value: surname },
    ],
    full: `${given} ${surname}`,
    isOrdered: false,
  };
}

/** The contacts the UI tests rely on, with exact values. */
const FIXED: CardSeed[] = [
  {
    key: "bo",
    book: "own",
    photo: true,
    age: 400,
    fields: {
      kind: "individual",
      name: name("Bo", "Lind"),
      emails: {
        e1: { address: "bo.lind@example.net", contexts: { private: true }, pref: 1 },
        e2: { address: "bo@lind-design.se", contexts: { work: true } },
      },
      phones: { p1: { number: "+46 70 123 45 67", features: { mobile: true } } },
      organizations: { o1: { name: "Lind Design", units: [] } },
      titles: { t1: { name: "Art director", kind: "title" } },
      anniversaries: { birth: { kind: "birth", date: { "@type": "PartialDate", month: 3, day: 15 } } },
      notes: { n1: { note: "Met at the Malmö design week. Portfolio: https://lind-design.se" } },
      links: { l1: { uri: "https://lind-design.se" } },
      keywords: { Design: true },
    },
  },
  {
    key: "lucia",
    book: "own",
    age: 300,
    fields: {
      kind: "individual",
      name: name("Lucía", "Fernández"),
      emails: { e1: { address: "lucia.fernandez@acme-iberia.es", contexts: { work: true }, pref: 1 } },
      organizations: { o1: { name: "Acme Iberia", units: [] } },
      titles: { t1: { name: "Account manager", kind: "title" } },
      phones: { p1: { number: "+34 963 000 111", features: { voice: true }, contexts: { work: true } } },
      addresses: { a1: { components: [{ kind: "name", value: "Calle Colón 12" }, { kind: "locality", value: "Valencia" }, { kind: "postcode", value: "46004" }, { kind: "country", value: "Spain" }], countryCode: "ES", contexts: { work: true } } },
    },
  },
  {
    key: "ana",
    book: "own",
    age: 200,
    fields: {
      kind: "individual",
      name: name("Ana", "García"),
      emails: { e1: { address: "ana.garcia@rustpost.test", contexts: { work: true }, pref: 1 } },
      organizations: { o1: { name: "RustPost", units: [{ name: "Engineering" }] } },
    },
  },
  {
    key: "sofia",
    book: "own",
    photo: true,
    age: 150,
    fields: {
      kind: "individual",
      name: name("Sofía", "Romero"),
      emails: { e1: { address: "sofia.romero@example.com", contexts: { private: true }, pref: 1 } },
      phones: { p1: { number: "+34 600 111 222", features: { mobile: true } } },
      anniversaries: { birth: { kind: "birth", date: { "@type": "PartialDate", year: 1990, month: 7, day: 2 } } },
      keywords: { Friends: true },
    },
  },
  {
    key: "kai",
    book: "own",
    age: 90,
    keys: [{ mediaType: "application/pgp-keys", data: "bW9jayBwZ3Aga2V5IGZvciBLYWkgTcO8bGxlcg==" }],
    fields: {
      kind: "individual",
      name: name("Kai", "Müller"),
      emails: { e1: { address: "kai.mueller@example.de", contexts: { work: true }, pref: 1 } },
      titles: { t1: { name: "Security engineer", kind: "title" }, t2: { name: "Security champion", kind: "role" } },
      organizations: { o1: { name: "Pellmoor", units: [{ name: "Security" }] } },
    },
  },
];

function generatedPeople(count: number, book: string, seed: number, startIndex: number, avoid: Set<string>): CardSeed[] {
  const random = prng(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const out: CardSeed[] = [];
  const seen = new Set<string>(avoid);
  for (let index = 0; out.length < count; index++) {
    const other = index % 16 === 7 && out.length < count - 1;
    const [given, surname] = other ? pick(OTHER_SCRIPTS) : [pick(GIVEN), pick(SURNAMES)];
    const full = `${given} ${surname}`;
    if (seen.has(full)) continue;
    seen.add(full);
    const n = startIndex + out.length;
    const local = asciiLocal(given) && asciiLocal(surname) ? `${asciiLocal(given)}.${asciiLocal(surname)}` : `contact${n}`;
    const emails: NonNullable<CardFields["emails"]> = { e1: { address: `${local}@${pick(DOMAINS)}`, contexts: { private: true }, pref: 1 } };
    const company = random() < 0.6 ? pick(COMPANIES) : null;
    if (company && random() < 0.7) emails.e2 = { address: `${local.split(".")[0]}@${asciiLocal(company)}.example`, contexts: { work: true } };
    if (random() < 0.15) emails.e3 = { address: `${local}${n}@${pick(DOMAINS)}`, label: "old" };
    const fields: CardFields = { kind: "individual", name: name(given, surname), emails };
    if (company) fields.organizations = { o1: { name: company, units: random() < 0.4 ? [{ name: pick(UNITS) }] : [] } };
    if (company && random() < 0.7) fields.titles = { t1: { name: pick(TITLES), kind: "title" } };
    if (random() < 0.7) {
      const digits = () => String(100 + Math.floor(random() * 900));
      fields.phones = { p1: { number: `+34 6${digits().slice(1)} ${digits()} ${digits()}`, features: { mobile: true } } };
      if (random() < 0.3) fields.phones.p2 = { number: `+34 91${digits().slice(2)} ${digits()} ${digits()}`, features: { voice: true }, contexts: { work: true } };
    }
    if (random() < 0.25) {
      const [street, locality, region, postcode, country, code] = pick(CITIES);
      fields.addresses = {
        a1: {
          components: [
            { kind: "name", value: street },
            { kind: "locality", value: locality },
            ...(region ? [{ kind: "region", value: region }] : []),
            { kind: "postcode", value: postcode },
            { kind: "country", value: country },
          ],
          countryCode: code,
          contexts: { [random() < 0.5 ? "work" : "private"]: true },
        },
      };
    }
    if (random() < 0.3) {
      const date = { "@type": "PartialDate" as const, month: 1 + Math.floor(random() * 12), day: 1 + Math.floor(random() * 28), ...(random() < 0.7 ? { year: 1950 + Math.floor(random() * 55) } : {}) };
      fields.anniversaries = { birth: { kind: "birth", date } };
    }
    if (random() < 0.15) fields.notes = { n1: { note: pick(NOTES) } };
    if (company && random() < 0.2) fields.links = { l1: { uri: `https://${asciiLocal(company)}.example` } };
    if (random() < 0.25) fields.keywords = { [pick(KEYWORDS)]: true };
    if (random() < 0.08) fields.nicknames = { k1: { name: given.slice(0, 3) } };
    const latin = !other;
    out.push({ key: `${book}-${out.length}`, book, fields, photo: latin && random() < 0.36, age: Math.floor(random() * 900), version: random() < 0.2 ? "4.0" : "3.0" });
  }
  return out;
}

/** Contacts that are only an organization, some starting with digits or symbols ("#" in the jump bar). */
const ORGANIZATIONS: CardSeed[] = ["3 Oaks Plumbing", "24h Locksmith", "+Plus Print", "Ayuntamiento de Valencia", "Zeta Couriers"].map((org, index) => ({
  key: `org-${index}`,
  book: "own",
  age: 100 + index,
  fields: {
    kind: "individual",
    organizations: { o1: { name: org, units: [] } },
    emails: { e1: { address: `hello@${asciiLocal(org) || "org"}.example`, contexts: { work: true }, pref: 1 } },
  },
}));

const avoidNames = new Set(["Bo Lind", "Lucía Fernández", "Ana García", "Sofía Romero", "Kai Müller"]);

const OWN_GENERATED = generatedPeople(288, "own", 20261128, 1, avoidNames);

/** Every card seed, in creation order: fixed people, groups, then the generated ones. */
export function cardSeeds(): CardSeed[] {
  const suppliers = generatedPeople(13, "suppliers", 77, 1000, avoidNames);
  const platform = generatedPeople(11, "platform", 4242, 2000, avoidNames);
  const football = generatedPeople(10, "football", 1919, 3000, avoidNames);
  const groups: CardSeed[] = [
    {
      key: "analytics",
      book: "own",
      version: "3.0",
      age: 60,
      fields: { kind: "group", name: { full: "Analytics team" } },
      memberKeys: ["bo", "sofia", "own-3", "own-5", "own-8", "own-13"],
    },
    {
      key: "family",
      book: "own",
      version: "4.0",
      age: 50,
      fields: { kind: "group", name: { full: "Family" } },
      memberKeys: ["own-21", "own-34", "own-55"],
      extraMembers: [`urn:uuid:${fakeUuid(999_999, 5)}`],
    },
    {
      key: "printshops",
      book: "suppliers",
      version: "3.0",
      age: 40,
      fields: { kind: "group", name: { full: "Print shops" } },
      memberKeys: ["suppliers-0", "suppliers-1"],
    },
    {
      key: "oncall",
      book: "platform",
      version: "4.0",
      age: 30,
      fields: { kind: "group", name: { full: "On call" } },
      memberKeys: ["platform-0", "platform-1", "platform-2"],
    },
  ];
  return [...FIXED, ...groups, ...ORGANIZATIONS, ...OWN_GENERATED, ...suppliers, ...platform, ...football];
}

const DEPARTMENTS = ["Sales", "Engineering", "Design", "Product", "Support", "Finance", "People", "Marketing", "Legal", "Operations", "Data"];

function directoryUser(user: MockUser, title: string, department: string, index: number): DirectorySeed {
  const [givenName, ...rest] = user.name.split(" ");
  return {
    accountId: user.accountId,
    displayName: user.name,
    givenName: givenName ?? null,
    surname: rest.join(" ") || null,
    emails: user.addresses,
    title,
    department,
    workPhone: `+34 910 000 ${String(100 + index).padStart(3, "0")}`,
    mobilePhone: index % 2 === 0 ? `+34 600 000 ${String(100 + index).padStart(3, "0")}` : null,
    hidden: false,
    disabled: false,
    hasKeys: index === 1,
  };
}

/**
 * The directory: exactly 2,000 visible entries (the five local users first),
 * then one hidden and one disabled entry that must never show.
 */
export function directorySeeds(): DirectorySeed[] {
  const out: DirectorySeed[] = [
    directoryUser(DEMO_USER, "Operations lead", "Operations", 0),
    directoryUser(ANA, "Platform lead", "Engineering", 1),
    directoryUser(MARCO, "Sales lead", "Sales", 2),
    directoryUser(LUCAS, "Support specialist", "Support", 3),
    directoryUser(IRENE, "Designer", "Design", 4),
  ];
  const random = prng(2000);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const used = new Set(out.flatMap((entry) => entry.emails));
  let n = 0;
  const make = (hidden: boolean, disabled: boolean): DirectorySeed => {
    for (;;) {
      n++;
      const other = n % 12 === 5;
      const [given, surname] = other ? pick(OTHER_SCRIPTS) : [pick(GIVEN), pick(SURNAMES)];
      const base = asciiLocal(given) && asciiLocal(surname) ? `${asciiLocal(given)}.${asciiLocal(surname)}` : `user${n}`;
      let email = `${base}@${DIRECTORY_DOMAIN}`;
      for (let suffix = 2; used.has(email); suffix++) email = `${base}${suffix}@${DIRECTORY_DOMAIN}`;
      used.add(email);
      const department = pick(DEPARTMENTS);
      return {
        accountId: `A${(0x10000000 + n * 7919).toString(16)}`,
        displayName: `${given} ${surname}`,
        givenName: given,
        surname,
        emails: random() < 0.1 ? [email, `${department.toLowerCase()}-${n}@${DIRECTORY_DOMAIN}`] : [email],
        title: random() < 0.85 ? pick(TITLES) : null,
        department: random() < 0.9 ? department : null,
        workPhone: random() < 0.8 ? `+34 910 ${String(100 + (n % 900)).padStart(3, "0")} ${String(n % 1000).padStart(3, "0")}` : null,
        mobilePhone: random() < 0.4 ? `+34 6${String(10 + (n % 90))} ${String(n % 1000).padStart(3, "0")} ${String((n * 7) % 1000).padStart(3, "0")}` : null,
        hidden,
        disabled,
        hasKeys: random() < 0.05,
      };
    }
  };
  while (out.length < 2000) out.push(make(false, false));
  const hidden = make(true, false);
  hidden.displayName = "Hidden Person";
  hidden.givenName = "Hidden";
  hidden.surname = "Person";
  hidden.emails = [`hidden.person@${DIRECTORY_DOMAIN}`];
  const disabled = make(false, true);
  disabled.displayName = "Former Employee";
  disabled.givenName = "Former";
  disabled.surname = "Employee";
  disabled.emails = [`former.employee@${DIRECTORY_DOMAIN}`];
  out.push(hidden, disabled);
  return out;
}

export const RECENT_SEEDS: RecentSeed[] = [
  { address: "anabel@else.net", name: null, sendCount: 2, lastSentDaysAgo: 3 },
  { address: "kenji@wrenhollow.example", name: "Kenji Watanabe", sendCount: 5, lastSentDaysAgo: 10 },
  { address: "daniel.okafor@wrenhollow.example", name: "Daniel Okafor", sendCount: 12, lastSentDaysAgo: 2 },
  { address: "priya.n@quillfern-labs.example", name: "Priya Natarajan", sendCount: 8, lastSentDaysAgo: 1 },
  { address: "marco@brindlemoor.example", name: "Marco Rossi", sendCount: 3, lastSentDaysAgo: 40 },
  { address: "sofia@cafe-la-esquina.mx", name: "Sofía Herrera", sendCount: 4, lastSentDaysAgo: 5 },
  { address: "lucia.fernandez@acme-iberia.es", name: "Lucía Fernández", sendCount: 6, lastSentDaysAgo: 1 },
];

export const AVATAR_COLORS = ["#1A6BB8", "#2E7D32", "#B3261E", "#7B4FA3", "#00796B", "#8D6E00", "#C2410C", "#455A64", "#AD1457", "#5D4037"];
