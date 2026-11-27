// Post-build checks of apps/admin/dist against the server contract
// (docs/admin-api.md, docs/web-api.md): nonce placeholders, no inline
// scripts, every asset under /admin/assets/, and no mock code in the bundle.
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
const failures = [];
const html = await readFile(path.join(dist, "index.html"), "utf8");

if (!/<meta property="csp-nonce" nonce="__CSP_NONCE__"/.test(html)) failures.push("index.html lacks the csp-nonce meta tag");
for (const match of html.matchAll(/<script\b[^>]*>/g)) {
  if (!/\bsrc="\/admin\/assets\//.test(match[0])) failures.push(`inline or non-asset script: ${match[0]}`);
  if (!match[0].includes('nonce="__CSP_NONCE__"')) failures.push(`script without nonce: ${match[0]}`);
}
for (const match of html.matchAll(/<style\b[^>]*>/g)) failures.push(`inline style element: ${match[0]}`);
for (const match of html.matchAll(/<link\b[^>]*>/g)) {
  const href = /href="([^"]+)"/.exec(match[0])?.[1] ?? "";
  if (!href.startsWith("/admin/assets/")) failures.push(`link outside /admin/assets/: ${match[0]}`);
}

const files = await readdir(path.join(dist, "assets"));
for (const file of files) {
  if (!/\.(js|css)$/.test(file)) continue;
  const text = await readFile(path.join(dist, "assets", file), "utf8");
  for (const marker of ["admin@rustpost.test", "rustpost.mock", "installMock", "MockAdminServer"]) {
    if (text.includes(marker)) failures.push(`mock code in ${file} (${marker})`);
  }
  if (/\beval\(|new Function\(/.test(text)) failures.push(`eval or new Function in ${file}`);
}

if (failures.length > 0) {
  console.error("dist check failed:\n  " + failures.join("\n  "));
  process.exit(1);
}
console.log(`dist check passed (${files.length} assets)`);
