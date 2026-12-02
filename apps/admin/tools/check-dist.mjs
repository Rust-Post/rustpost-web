// Post-build checks of apps/admin/dist against the server contract
// (docs/admin-api.md, docs/web-api.md): nonce placeholders, no inline
// scripts, every asset under /admin/assets/ (besides the icons and manifest
// from public/), and no mock code in the bundle.
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
const BASE = "/admin/";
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
  if (!/\bsrc="\/admin\/assets\//.test(match[0])) failures.push(`inline or non-asset script: ${match[0]}`);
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
  for (const marker of ["admin@rustpost.test", "rustpost.mock", "installMock", "MockAdminServer"]) {
    if (text.includes(marker)) failures.push(`mock code in ${file} (${marker})`);
  }
  // The right-to-left pseudo-locale is for development and tests only.
  if (text.includes("pseudo-x-rtl")) failures.push(`test-only locale in ${file} (pseudo-x-rtl)`);
  if (/\beval\(|new Function\(/.test(text)) failures.push(`eval or new Function in ${file}`);
}

if (failures.length > 0) {
  console.error("dist check failed:\n  " + failures.join("\n  "));
  process.exit(1);
}
console.log(`dist check passed (${files.length} assets)`);
