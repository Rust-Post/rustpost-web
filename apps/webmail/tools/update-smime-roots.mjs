// Generates src/crypto/smime/roots.generated.json from NSS certdata.txt
// (MPL-2.0): the roots whose CKA_TRUST_EMAIL_PROTECTION is
// CKT_NSS_TRUSTED_DELEGATOR, without those whose email distrust date has
// passed (docs/crypto.md 9.3). Run by hand per release and commit the output:
//
//   curl -o certdata.txt https://hg-edge.mozilla.org/projects/nss/raw-file/default/lib/ckfw/builtins/certdata.txt
//   node tools/update-smime-roots.mjs certdata.txt
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const input = process.argv[2];
if (!input) {
  console.error("usage: node tools/update-smime-roots.mjs <certdata.txt>");
  process.exit(2);
}
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "crypto", "smime", "roots.generated.json");
const text = readFileSync(input, "utf8");
if (!/Mozilla Public\s*#?\s*License, v\. 2\.0/.test(text)) throw new Error("not an MPL-2.0 certdata.txt");

/** Splits the file into objects: runs of attribute lines between blank lines starting with CKA_CLASS. */
function objects(source) {
  const lines = source.split(/\r?\n/);
  const found = [];
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("#") || line.trim() === "") {
      if (line.trim() === "" && current) {
        found.push(current);
        current = null;
      }
      continue;
    }
    const [name, type, ...rest] = line.split(/\s+/);
    if (name === "CKA_CLASS") {
      if (current) found.push(current);
      current = {};
    }
    if (!current) continue;
    if (type === "MULTILINE_OCTAL") {
      const bytes = [];
      while (lines[++i] !== "END") {
        for (const match of lines[i].matchAll(/\\([0-7]{3})/g)) bytes.push(parseInt(match[1], 8));
      }
      current[name] = Buffer.from(bytes);
    } else {
      current[name] = rest.join(" ") || type;
      current[`${name}:type`] = type;
    }
  }
  if (current) found.push(current);
  return found;
}

const all = objects(text);
const certificates = all.filter((object) => object.CKA_CLASS === "CKO_CERTIFICATE" && object.CKA_VALUE);
const trust = all.filter((object) => object.CKA_CLASS === "CKO_NSS_TRUST");
const now = new Date();

/** CKA_NSS_EMAIL_DISTRUST_AFTER is a UTCTime "YYMMDDHHMMSSZ" or CK_FALSE. */
function distrusted(certificate) {
  const value = certificate.CKA_NSS_EMAIL_DISTRUST_AFTER;
  if (!Buffer.isBuffer(value)) return false;
  const s = value.toString("ascii");
  const year = Number(s.slice(0, 2));
  const date = new Date(Date.UTC(year < 50 ? 2000 + year : 1900 + year, Number(s.slice(2, 4)) - 1, Number(s.slice(4, 6)), Number(s.slice(6, 8)), Number(s.slice(8, 10)), Number(s.slice(10, 12))));
  return date < now;
}

const sameBytes = (a, b) => Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.equals(b);

const roots = [];
for (const certificate of certificates) {
  // A trust object names its certificate by issuer and serial number (it
  // also carries SHA-1 and MD5 hashes of it, which are not needed for this).
  const entry = trust.find((object) => sameBytes(object.CKA_ISSUER, certificate.CKA_ISSUER) && sameBytes(object.CKA_SERIAL_NUMBER, certificate.CKA_SERIAL_NUMBER));
  if (!entry || entry.CKA_TRUST_EMAIL_PROTECTION !== "CKT_NSS_TRUSTED_DELEGATOR") continue;
  if (distrusted(certificate)) continue;
  roots.push({
    label: String(certificate.CKA_LABEL ?? "").replace(/^"|"$/g, ""),
    sha256: createHash("sha256").update(certificate.CKA_VALUE).digest("hex").toUpperCase(),
    der: certificate.CKA_VALUE.toString("base64"),
  });
}
roots.sort((a, b) => a.label.localeCompare(b.label));
const revision = /CVS_ID\s+"([^"]*)"/.exec(text)?.[1] ?? null;
writeFileSync(
  out,
  JSON.stringify({ source: "NSS lib/ckfw/builtins/certdata.txt", license: "MPL-2.0", revision, generatedAt: now.toISOString().slice(0, 10), roots }, null, 1) + "\n",
);
console.log(`${roots.length} email roots written to ${path.relative(process.cwd(), out)}`);
