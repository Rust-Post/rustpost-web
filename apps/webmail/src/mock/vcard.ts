import type { Address, ContactCard, EmailAddressEntry, Phone } from "@rustpost/jmap-client";
import type { CardFields } from "./contactsData.ts";

/**
 * A small vCard writer (for the mock's `.vcf` downloads) and reader (for
 * imports). The real server keeps the client's text verbatim (contacts.md
 * 2.2); the mock only needs something a person or a test can read. Mock only.
 */

export type VcardVersion = "3.0" | "4.0";

function escapeText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

function unescapeText(value: string): string {
  return value.replace(/\\([\\,;nN])/g, (_match, char: string) => (char === "n" || char === "N" ? "\n" : char));
}

/** Folds a content line at 75 octets (RFC 6350 §3.2), never inside a UTF-8 sequence. */
function fold(line: string): string {
  const encoder = new TextEncoder();
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const length = encoder.encode(char).length;
    const limit = parts.length === 0 ? 75 : 74;
    if (size + length > limit) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += length;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

export function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

function types(contexts: Partial<Record<string, true>> | null | undefined, extra: string[], version: VcardVersion): string[] {
  const out = [...extra];
  if (contexts?.work) out.push(version === "3.0" ? "WORK" : "work");
  if (contexts?.private) out.push(version === "3.0" ? "HOME" : "home");
  return out;
}

function prefParam(pref: number | null | undefined, version: VcardVersion): { type: string[]; param: string } {
  if (pref !== 1 && !(version === "4.0" && typeof pref === "number")) return { type: [], param: "" };
  return version === "3.0" ? { type: ["pref"], param: "" } : { type: [], param: `;PREF=${pref}` };
}

const componentOf = (components: { kind: string; value: string }[] | undefined, kind: string) =>
  (components ?? []).filter((component) => component.kind === kind).map((component) => component.value).join(" ");

export interface VcardExtras {
  version: VcardVersion;
  photo?: { type: string; data: Uint8Array } | null;
  keys?: { mediaType: string; data: string }[];
}

/** One card as vCard text. Groups use `KIND`/`MEMBER` in 4.0 and Apple's X- form in 3.0. */
export function writeVcard(card: Partial<ContactCard>, extras: VcardExtras): string {
  const version = extras.version;
  const lines: string[] = ["BEGIN:VCARD", `VERSION:${version}`, "PRODID:-//RustPost//Contacts//EN"];
  if (card.uid) lines.push(`UID:${card.uid}`);
  const full = card.name?.full ?? Object.values(card.organizations ?? {})[0]?.name ?? Object.values(card.emails ?? {})[0]?.address ?? "";
  lines.push(`FN:${escapeText(full)}`);
  const components = card.name?.components;
  if (components?.length) {
    const n = ["surname", "given", "given2", "title", "credential"].map((kind) => escapeText(componentOf(components, kind)));
    lines.push(`N:${n.join(";")}`);
  } else if (card.kind !== "group") {
    lines.push(`N:;${escapeText(full)};;;`);
  }
  if (card.kind === "group") {
    lines.push(version === "4.0" ? "KIND:group" : "X-ADDRESSBOOKSERVER-KIND:group");
    for (const member of Object.keys(card.members ?? {})) lines.push(`${version === "4.0" ? "MEMBER" : "X-ADDRESSBOOKSERVER-MEMBER"}:${member}`);
  } else if (version === "4.0") {
    lines.push("KIND:individual");
  }
  const nickname = Object.values(card.nicknames ?? {})[0]?.name;
  if (nickname) lines.push(`NICKNAME:${escapeText(nickname)}`);
  const org = Object.values(card.organizations ?? {})[0];
  if (org) lines.push(`ORG:${[org.name ?? "", ...(org.units ?? []).map((unit) => unit.name)].map(escapeText).join(";")}`);
  for (const title of Object.values(card.titles ?? {})) lines.push(`${title.kind === "role" ? "ROLE" : "TITLE"}:${escapeText(title.name)}`);
  let item = 0;
  const labelled = (line: string, label: string | null | undefined) => {
    if (!label) return lines.push(line);
    if (version === "4.0") {
      const colon = line.indexOf(":");
      return lines.push(`${line.slice(0, colon)};LABEL="${label.replace(/"/g, "'")}"${line.slice(colon)}`);
    }
    item++;
    lines.push(`item${item}.${line}`, `item${item}.X-ABLabel:${escapeText(label)}`);
    return lines.length;
  };
  for (const email of Object.values(card.emails ?? {}) as EmailAddressEntry[]) {
    const pref = prefParam(email.pref, version);
    const list = types(email.contexts, version === "3.0" ? ["INTERNET"] : [], version).concat(pref.type);
    labelled(`EMAIL${list.length ? `;TYPE=${list.join(",")}` : ""}${pref.param}:${email.address}`, email.label);
  }
  for (const phone of Object.values(card.phones ?? {}) as Phone[]) {
    const features = Object.keys(phone.features ?? {}).map((feature) => (feature === "mobile" ? "cell" : feature));
    const list = types(phone.contexts, version === "3.0" ? features.map((feature) => feature.toUpperCase()) : features, version);
    const pref = prefParam(phone.pref, version);
    labelled(`TEL${[...list, ...pref.type].length ? `;TYPE=${[...list, ...pref.type].join(",")}` : ""}${pref.param}:${phone.number}`, phone.label);
  }
  for (const address of Object.values(card.addresses ?? {}) as Address[]) {
    const fields = ["postOfficeBox", "apartment", "name", "locality", "region", "postcode", "country"].map((kind) => escapeText(componentOf(address.components, kind)));
    const list = types(address.contexts, [], version);
    labelled(`ADR${list.length ? `;TYPE=${list.join(",")}` : ""}:${fields.join(";")}`, address.label);
  }
  const birth = card.anniversaries?.birth?.date;
  if (birth?.month && birth.day) {
    const mm = String(birth.month).padStart(2, "0");
    const dd = String(birth.day).padStart(2, "0");
    if (birth.year) lines.push(`BDAY:${String(birth.year).padStart(4, "0")}-${mm}-${dd}`);
    else lines.push(version === "4.0" ? `BDAY:--${mm}${dd}` : `BDAY;X-APPLE-OMIT-YEAR=1604:1604-${mm}-${dd}`);
  }
  for (const note of Object.values(card.notes ?? {})) lines.push(`NOTE:${escapeText(note.note)}`);
  for (const link of Object.values(card.links ?? {})) lines.push(`URL:${link.uri}`);
  const keywords = Object.keys(card.keywords ?? {});
  if (keywords.length) lines.push(`CATEGORIES:${keywords.map(escapeText).join(",")}`);
  if (extras.photo) {
    const data = base64(extras.photo.data);
    const subtype = extras.photo.type.replace(/^image\//, "").toUpperCase();
    lines.push(version === "4.0" ? `PHOTO:data:${extras.photo.type};base64,${data}` : `PHOTO;ENCODING=b;TYPE=${subtype}:${data}`);
  }
  for (const key of extras.keys ?? []) {
    lines.push(version === "4.0" ? `KEY:data:${key.mediaType};base64,${key.data}` : `KEY;ENCODING=b;TYPE=${key.mediaType === "application/pgp-keys" ? "PGP-KEYS" : "X509"}:${key.data}`);
  }
  if (card.updated) lines.push(`REV:${card.updated.replace(/[-:]/g, "").replace(/\.\d+/, "")}`);
  lines.push("END:VCARD");
  return lines.map(fold).join("\r\n") + "\r\n";
}

// Reading ----------------------------------------------------------------------

interface ContentLine {
  name: string;
  params: Record<string, string[]>;
  value: string;
}

function decodeQuotedPrintable(value: string): string {
  const bytes: number[] = [];
  const raw = value.replace(/=\r?\n/g, "");
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index]!;
    if (char === "=" && /^[0-9A-Fa-f]{2}$/.test(raw.slice(index + 1, index + 3))) {
      bytes.push(Number.parseInt(raw.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      bytes.push(...new TextEncoder().encode(char));
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function parseLine(line: string): ContentLine | null {
  // The value starts at the first colon outside quotes.
  let quoted = false;
  let colon = -1;
  for (let index = 0; index < line.length; index++) {
    if (line[index] === '"') quoted = !quoted;
    else if (line[index] === ":" && !quoted) {
      colon = index;
      break;
    }
  }
  if (colon < 0) return null;
  const [rawName, ...rawParams] = line.slice(0, colon).split(";");
  const name = (rawName ?? "").replace(/^[^.]+\./, "").toUpperCase();
  const params: Record<string, string[]> = {};
  for (const param of rawParams) {
    const equals = param.indexOf("=");
    // vCard 2.1 writes bare types: `TEL;CELL;WORK:...`.
    const key = (equals < 0 ? "TYPE" : param.slice(0, equals)).toUpperCase();
    const values = (equals < 0 ? param : param.slice(equals + 1)).replace(/^"|"$/g, "").split(",");
    params[key] = [...(params[key] ?? []), ...values.map((value) => value.toLowerCase())];
  }
  let value = line.slice(colon + 1);
  if (params.ENCODING?.includes("quoted-printable")) value = decodeQuotedPrintable(value);
  return { name, params, value };
}

/** Splits a structured value at unescaped semicolons. */
function structured(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  for (let index = 0; index < value.length; index++) {
    const char = value[index]!;
    if (char === "\\" && index + 1 < value.length) {
      current += char + value[index + 1];
      index++;
    } else if (char === ";") {
      parts.push(unescapeText(current));
      current = "";
    } else current += char;
  }
  parts.push(unescapeText(current));
  return parts;
}

function contextsOf(params: Record<string, string[]>): Partial<Record<"work" | "private", true>> | undefined {
  const typeList = params.TYPE ?? [];
  const out: Partial<Record<"work" | "private", true>> = {};
  if (typeList.includes("work")) out.work = true;
  if (typeList.includes("home")) out.private = true;
  return Object.keys(out).length ? out : undefined;
}

export type ParsedCard =
  | { ok: true; version: VcardVersion; fields: CardFields }
  | { ok: false; description: string };

/** Every card of a `.vcf` file; 2.1 cards come back as 3.0. */
export function parseVcf(text: string): ParsedCard[] {
  // 2.1 quoted-printable soft breaks first, then RFC folding.
  const unfolded = text.replace(/\r\n|\r/g, "\n").replace(/\n[ \t]/g, "");
  const physical = unfolded.split("\n");
  const lines: string[] = [];
  for (const line of physical) {
    const previous = lines[lines.length - 1];
    if (previous !== undefined && /ENCODING=QUOTED-PRINTABLE/i.test(previous) && previous.endsWith("=")) lines[lines.length - 1] = `${previous.slice(0, -1)}${line}`;
    else lines.push(line);
  }
  const cards: ParsedCard[] = [];
  let current: ContentLine[] | null = null;
  for (const raw of lines) {
    if (!raw.trim()) continue;
    const line = parseLine(raw.trim());
    if (!line) continue;
    if (line.name === "BEGIN" && line.value.toUpperCase() === "VCARD") current = [];
    else if (line.name === "END" && line.value.toUpperCase() === "VCARD") {
      if (current) cards.push(toCard(current));
      current = null;
    } else current?.push(line);
  }
  return cards;
}

function toCard(lines: ContentLine[]): ParsedCard {
  const value = (name: string) => lines.find((line) => line.name === name);
  const versionText = value("VERSION")?.value.trim();
  if (!versionText) return { ok: false, description: "The card has no VERSION." };
  if (!["2.1", "3.0", "4.0"].includes(versionText)) return { ok: false, description: `vCard ${versionText} is not supported.` };
  const version: VcardVersion = versionText === "4.0" ? "4.0" : "3.0";
  const kindLine = value("KIND") ?? value("X-ADDRESSBOOKSERVER-KIND");
  const isGroup = kindLine?.value.trim().toLowerCase() === "group";
  const fields: CardFields = { kind: isGroup ? "group" : "individual" };
  const uid = value("UID")?.value.trim();
  if (uid) fields.uid = uid;
  const fn = value("FN") ? unescapeText(value("FN")!.value).trim() : "";
  const n = value("N") ? structured(value("N")!.value) : [];
  const components = (["surname", "given", "given2", "title", "credential"] as const)
    .map((kind, index) => ({ kind, value: (n[index] ?? "").trim() }))
    .filter((component) => component.value);
  const order = ["title", "given", "given2", "surname", "credential"];
  components.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  if (fn || components.length) fields.name = { ...(components.length ? { components } : {}), ...(fn ? { full: fn } : {}), isOrdered: false };
  const nickname = value("NICKNAME");
  if (nickname) fields.nicknames = { k1: { name: unescapeText(nickname.value) } };
  const org = value("ORG");
  if (org) {
    const [orgName = "", ...units] = structured(org.value);
    if (orgName || units.length) fields.organizations = { o1: { name: orgName, units: units.filter(Boolean).map((unit) => ({ name: unit })) } };
  }
  const title = value("TITLE");
  if (title) fields.titles = { t1: { name: unescapeText(title.value), kind: "title" } };
  const emails = lines.filter((line) => line.name === "EMAIL");
  if (emails.length) {
    fields.emails = Object.fromEntries(
      emails.map((line, index) => [`e${index + 1}`, { address: line.value.trim(), ...(contextsOf(line.params) ? { contexts: contextsOf(line.params) } : {}), ...(line.params.TYPE?.includes("pref") || line.params.PREF?.[0] === "1" ? { pref: 1 } : {}) }]),
    );
  }
  const phones = lines.filter((line) => line.name === "TEL");
  if (phones.length) {
    fields.phones = Object.fromEntries(
      phones.map((line, index) => {
        const typeList = line.params.TYPE ?? [];
        const features: Phone["features"] = {};
        if (typeList.includes("cell")) features.mobile = true;
        if (typeList.includes("fax")) features.fax = true;
        if (typeList.includes("pager")) features.pager = true;
        if (typeList.includes("voice")) features.voice = true;
        return [`p${index + 1}`, { number: line.value.replace(/^tel:/i, "").trim(), ...(Object.keys(features).length ? { features } : {}), ...(contextsOf(line.params) ? { contexts: contextsOf(line.params) } : {}) }];
      }),
    );
  }
  const addresses = lines.filter((line) => line.name === "ADR");
  if (addresses.length) {
    const kinds = ["postOfficeBox", "apartment", "name", "locality", "region", "postcode", "country"];
    fields.addresses = Object.fromEntries(
      addresses.map((line, index) => {
        const parts = structured(line.value);
        return [`a${index + 1}`, { components: kinds.flatMap((kind, at) => (parts[at]?.trim() ? [{ kind, value: parts[at]!.trim() }] : [])), ...(contextsOf(line.params) ? { contexts: contextsOf(line.params) } : {}) }];
      }),
    );
  }
  const bday = value("BDAY");
  if (bday) {
    const text = bday.value.trim();
    const omitYear = bday.params["X-APPLE-OMIT-YEAR"] !== undefined;
    const full = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(text);
    const noYear = /^--(\d{2})-?(\d{2})/.exec(text);
    const date = full ? { year: omitYear ? undefined : Number(full[1]), month: Number(full[2]), day: Number(full[3]) } : noYear ? { month: Number(noYear[1]), day: Number(noYear[2]) } : null;
    if (date) fields.anniversaries = { birth: { kind: "birth", date: { "@type": "PartialDate", ...(date.year ? { year: date.year } : {}), month: date.month, day: date.day } } };
  }
  const note = value("NOTE");
  if (note) fields.notes = { n1: { note: unescapeText(note.value) } };
  const urls = lines.filter((line) => line.name === "URL");
  if (urls.length) fields.links = Object.fromEntries(urls.map((line, index) => [`l${index + 1}`, { uri: line.value.trim() }]));
  const categories = value("CATEGORIES");
  if (categories) {
    const labels = categories.value.split(/(?<!\\),/).map((label) => unescapeText(label).trim()).filter(Boolean);
    if (labels.length) fields.keywords = Object.fromEntries(labels.map((label) => [label, true as const]));
  }
  if (isGroup) {
    const members = lines.filter((line) => line.name === "MEMBER" || line.name === "X-ADDRESSBOOKSERVER-MEMBER").map((line) => line.value.trim());
    fields.members = Object.fromEntries(members.map((member) => [member, true as const]));
    if (!fn) return { ok: false, description: "The group has no name." };
  } else if (!fields.name && !fields.organizations && !fields.emails) {
    return { ok: false, description: "The card has no name, organization or email." };
  }
  return { ok: true, version, fields };
}
