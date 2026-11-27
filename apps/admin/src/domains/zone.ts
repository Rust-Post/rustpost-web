import type { DnsRecord } from "../api/types.ts";

const TTL = 3600;

/** TXT data as zone-file strings: quoted, escaped, split at 255 bytes. */
function txtData(value: string): string {
  const chunks: string[] = [];
  for (let start = 0; start < value.length; start += 255) chunks.push(value.slice(start, start + 255));
  return (chunks.length > 0 ? chunks : [""]).map((chunk) => `"${chunk.replace(/(["\\])/g, "\\$1")}"`).join(" ");
}

/** The records in BIND zone-file syntax, aligned in columns, for pasting. */
export function zoneFile(domain: string, records: readonly DnsRecord[]): string {
  const rows = records.map((record) => [
    record.name.endsWith(".") ? record.name : `${record.name}.`,
    String(TTL),
    "IN",
    record.type,
    record.type === "TXT" ? txtData(record.value) : record.value,
  ]);
  const widths = [0, 1, 2, 3].map((column) => Math.max(...rows.map((row) => row[column]!.length)));
  const lines = rows.map((row) => row.map((cell, column) => (column < 4 ? cell.padEnd(widths[column]!) : cell)).join("  "));
  return [`; ${domain}`, ...lines, ""].join("\n");
}
