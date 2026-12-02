// Post-build checks of apps/webmail/dist against the server contract
// (docs/web-api.md): nonce placeholders, no inline scripts, assets under
// /assets/ (besides the icons and manifest from public/), and no mock code in
// the production bundle.
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
const BASE = "/";
/** The only files outside assets/: icons and the manifest, copied from public/. */
const PUBLIC_FILES = [
  "favicon.ico",
  "icon-32.png",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable-192.png",
  "icon-maskable-512.png",
  "apple-touch-icon.png",
  "site.webmanifest",
];
const failures = [];
const html = await readFile(path.join(dist, "index.html"), "utf8");

if (!/<meta property="csp-nonce" nonce="__CSP_NONCE__"/.test(html)) failures.push("index.html lacks the csp-nonce meta tag");
for (const match of html.matchAll(/<script\b[^>]*>/gi)) {
  if (!/\bsrc="\/assets\//.test(match[0])) failures.push(`inline or non-asset script: ${match[0]}`);
  if (!match[0].includes('nonce="__CSP_NONCE__"')) failures.push(`script without nonce: ${match[0]}`);
}
for (const match of html.matchAll(/<style\b[^>]*>/gi)) failures.push(`inline style element: ${match[0]}`);
const links = [...html.matchAll(/<link\b[^>]*>/gi)].map((match) => match[0]);
for (const link of links) {
  const href = /href="([^"]+)"/.exec(link)?.[1] ?? "";
  const isPublic = PUBLIC_FILES.some((file) => href === `${BASE}${file}`);
  if (!href.startsWith(`${BASE}assets/`) && !isPublic) failures.push(`link outside ${BASE}assets/: ${link}`);
}
for (const [rel, file] of [
  ["icon", "favicon.ico"],
  ["icon", "icon-32.png"],
  ["apple-touch-icon", "apple-touch-icon.png"],
  ["manifest", "site.webmanifest"],
]) {
  if (!links.some((link) => link.includes(`rel="${rel}"`) && link.includes(`href="${BASE}${file}"`))) {
    failures.push(`index.html lacks <link rel="${rel}" href="${BASE}${file}">`);
  }
}
for (const scheme of ["light", "dark"]) {
  if (!new RegExp(`<meta name="theme-color" media="\\(prefers-color-scheme: ${scheme}\\)" content="#[0-9a-f]{6}"`).test(html)) {
    failures.push(`index.html lacks the ${scheme} theme-color`);
  }
}

const rootEntries = await readdir(dist);
for (const entry of rootEntries) {
  if (entry !== "index.html" && entry !== "assets" && !PUBLIC_FILES.includes(entry)) failures.push(`unexpected file in dist: ${entry}`);
}
for (const file of PUBLIC_FILES) {
  if (!rootEntries.includes(file)) failures.push(`missing ${file} (from public/)`);
}
if (rootEntries.includes("site.webmanifest")) {
  const manifest = JSON.parse(await readFile(path.join(dist, "site.webmanifest"), "utf8"));
  if (manifest.start_url !== BASE || manifest.scope !== BASE) failures.push(`site.webmanifest: start_url and scope must be ${BASE}`);
  for (const icon of manifest.icons ?? []) {
    if (!rootEntries.includes(icon.src)) failures.push(`site.webmanifest names a missing icon: ${icon.src}`);
  }
}

const files = await readdir(path.join(dist, "assets"));
for (const file of files) {
  if (!/\.(js|css)$/.test(file)) continue;
  const text = await readFile(path.join(dist, "assets", file), "utf8");
  for (const marker of ["demo@rustpost.test", "rustpost.mock", "rp_mock_session", "installMock"]) {
    if (text.includes(marker)) failures.push(`mock code in ${file} (${marker})`);
  }
  // The right-to-left pseudo-locale is for development and tests only.
  if (text.includes("pseudo-x-rtl")) failures.push(`test-only locale in ${file} (pseudo-x-rtl)`);
  if (/\beval\(|new Function\(/.test(text)) failures.push(`eval or new Function in ${file}`);
}

// Crypto (docs/crypto.md 8.6): OpenPGP.js, PKI.js, the roots and the MIME code
// load in their own chunks, never from the entry chunk; the Worker exists;
// eckey-utils is not bundled; the third-party notices are generated.
const assetText = new Map();
for (const file of files.filter((name) => name.endsWith(".js"))) assetText.set(file, await readFile(path.join(dist, "assets", file), "utf8"));
const MARKERS = {
  "OpenPGP.js": "OpenPGP.js",
  "PKI.js": "CertificateChainValidationEngine",
  "the S/MIME roots": "Actalis Authentication Root CA",
  "postal-mime": "maxNestingDepth",
};
/** Files reached from `file`: static imports only, or dynamic ones too. */
function closure(file, dynamic) {
  const seen = new Set();
  const queue = [file];
  while (queue.length > 0) {
    const current = queue.pop();
    if (seen.has(current) || !assetText.has(current)) continue;
    seen.add(current);
    const text = assetText.get(current);
    const patterns = [/(?:from|import)\s*"\.\/([^"]+\.js)"/g];
    if (dynamic) patterns.push(/import\(\s*[`"']\.\/([^`"']+\.js)[`"']\s*\)/g);
    for (const pattern of patterns) for (const match of text.matchAll(pattern)) queue.push(match[1]);
  }
  return seen;
}
const entry = /<script[^>]*src="\/assets\/([^"]+\.js)"/.exec(html)?.[1];
if (!entry) failures.push("index.html names no entry script");
else {
  for (const file of closure(entry, false)) {
    for (const [name, marker] of Object.entries(MARKERS)) {
      if (assetText.get(file).includes(marker)) failures.push(`${name} is in ${file}, which the entry chunk imports`);
    }
  }
}
const workers = [...assetText.values()].flatMap((text) => [...text.matchAll(/new Worker\(new URL\(`\/assets\/([^`]+\.js)`/g)].map((match) => match[1]));
if (workers.length !== 1) failures.push(`expected one crypto Worker, found ${workers.length}`);
for (const worker of workers) {
  if (!assetText.has(worker)) failures.push(`the Worker script ${worker} is missing`);
  const reached = [...closure(worker, true)].map((file) => assetText.get(file)).join("\n");
  for (const name of ["OpenPGP.js", "PKI.js"]) {
    if (!reached.includes(MARKERS[name])) failures.push(`the Worker does not load ${name}`);
  }
}
for (const [file, text] of assetText) {
  // OpenPGP.js names eckey-utils only behind nodeRequire, for Node.
  if (text.replaceAll("nodeRequire(`eckey-utils`)", "").includes("eckey-utils")) failures.push(`eckey-utils in ${file}`);
}
const notices = files.find((name) => /^third-party-notices-[\w-]+\.txt$/.test(name));
if (!notices) failures.push("assets/third-party-notices-<hash>.txt is missing");
else {
  const text = await readFile(path.join(dist, "assets", notices), "utf8");
  if (!/^openpgp 6\.3\.3\nLicense: LGPL-3\.0\+$/m.test(text)) failures.push("the notices lack OpenPGP.js and its LGPL");
  for (const name of ["pkijs", "asn1js", "postal-mime"]) if (!new RegExp(`^${name} `, "m").test(text)) failures.push(`the notices lack ${name}`);
  if (/^eckey-utils /m.test(text)) failures.push("eckey-utils is bundled");
}

if (failures.length > 0) {
  console.error("dist check failed:\n  " + failures.join("\n  "));
  process.exit(1);
}
console.log(`dist check passed (${files.length} assets)`);
