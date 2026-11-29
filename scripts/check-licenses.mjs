// The dependency license policy (docs/crypto.md 8.6), run in CI after `npm ci`.
// Reads package-lock.json: production dependencies must carry one of the
// allowed licenses, LGPL-3.0-or-later only for the package `openpgp`, and
// development dependencies may also be Python-2.0 and CC-BY-4.0. A package
// that gains an install script fails too, unless it is one already reviewed.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));

const PRODUCTION = new Set([
  "MIT",
  "MIT-0",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "MPL-2.0",
  "(MPL-2.0 OR Apache-2.0)",
]);
const DEVELOPMENT = new Set([...PRODUCTION, "Python-2.0", "CC-BY-4.0"]);
/** Licenses allowed for one package only, by name. */
const BY_NAME = { openpgp: new Set(["LGPL-3.0+", "LGPL-3.0-or-later"]) };
/** Packages whose manifest names no license, read from their LICENSE file once. */
const REVIEWED = { "cli-table": "MIT" };
/** Install scripts reviewed once: the bundler's native binary and macOS file events, both development only. */
const INSTALL_SCRIPTS = new Set(["esbuild", "fsevents"]);

function nameOf(lockPath, entry) {
  if (entry.name) return entry.name;
  const index = lockPath.lastIndexOf("node_modules/");
  return lockPath.slice(index + "node_modules/".length);
}

/** The lock file's license, or the one in the installed package.json (old `licenses` arrays too). */
function licenseOf(lockPath, entry, name) {
  if (typeof entry.license === "string") return entry.license;
  if (REVIEWED[name]) return REVIEWED[name];
  const manifest = path.join(root, lockPath, "package.json");
  if (!existsSync(manifest)) return null;
  const pkg = JSON.parse(readFileSync(manifest, "utf8"));
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license?.type) return pkg.license.type;
  if (Array.isArray(pkg.licenses) && pkg.licenses.length > 0) {
    const types = pkg.licenses.map((license) => license.type ?? license);
    return types.length === 1 ? types[0] : `(${types.join(" OR ")})`;
  }
  return null;
}

const failures = [];
let production = 0;
let development = 0;
for (const [lockPath, entry] of Object.entries(lock.packages ?? {})) {
  if (!lockPath.includes("node_modules/") || entry.link) continue;
  const name = nameOf(lockPath, entry);
  // Our own workspaces are AGPL and not dependencies in this sense.
  if (name.startsWith("@rustpost/")) continue;
  const dev = entry.dev === true || entry.devOptional === true;
  const license = licenseOf(lockPath, entry, name);
  const allowed = BY_NAME[name]?.has(license) || (dev ? DEVELOPMENT : PRODUCTION).has(license);
  if (!allowed) failures.push(`${name}@${entry.version}: ${license ?? "no license"} (${dev ? "development" : "production"})`);
  if (entry.hasInstallScript && !(dev && INSTALL_SCRIPTS.has(name))) failures.push(`${name}@${entry.version}: has an install script`);
  if (dev) development++;
  else production++;
}

if (failures.length > 0) {
  console.error("license check failed:\n  " + failures.join("\n  "));
  process.exit(1);
}
console.log(`license check: ok (${production} production, ${development} development packages)`);
