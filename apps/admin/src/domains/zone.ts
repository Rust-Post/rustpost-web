import type { DnsRecord } from "../api/types.ts";

/**
 * Records with nothing to copy: a `DS` record is made by the zone's signer,
 * so the console only says what to do.
 */
export function isInstruction(record: Pick<DnsRecord, "purpose" | "value">): boolean {
  return record.purpose === "dnssec" && record.value === "";
}

const TTL = 3600;

/** TXT data as zone-file strings: quoted, escaped, split at 255 bytes. */
function txtData(value: string): string {
  const chunks: string[] = [];
  for (let start = 0; start < value.length; start += 255) chunks.push(value.slice(start, start + 255));
  return (chunks.length > 0 ? chunks : [""]).map((chunk) => `"${chunk.replace(/(["\\])/g, "\\$1")}"`).join(" ");
}

/**
 * The records in BIND zone-file syntax, aligned in columns, for pasting. A
 * record with nothing to copy (the `DS` of DNSSEC, which the zone's signer
 * makes) becomes a comment that says `note` instead.
 */
export function zoneFile(domain: string, records: readonly DnsRecord[], note = "sign the zone with DNSSEC and publish its DS record at your registrar"): string {
  const absolute = (name: string) => (name.endsWith(".") ? name : `${name}.`);
  const comments = records.filter(isInstruction).map((record) => `; ${absolute(record.name)} ${record.type}: ${note}`);
  const rows = records.filter((record) => !isInstruction(record)).map((record) => [
    absolute(record.name),
    String(TTL),
    "IN",
    record.type,
    record.type === "TXT" ? txtData(record.value) : record.value,
  ]);
  const widths = [0, 1, 2, 3].map((column) => Math.max(...rows.map((row) => row[column]!.length)));
  const lines = rows.map((row) => row.map((cell, column) => (column < 4 ? cell.padEnd(widths[column]!) : cell)).join("  "));
  return [`; ${domain}`, ...lines, ...comments, ""].join("\n");
}
