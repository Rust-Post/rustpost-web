// Fails when a catalog that must be complete has untranslated messages.
// Run after `lingui extract`, so the catalogs list every message in the code.
import { readFile } from "node:fs/promises";

/** Catalogs that ship complete. Arabic is partial until a native review. */
const COMPLETE = ["es"];

let failed = false;
for (const locale of COMPLETE) {
  const po = await readFile(new URL(`../locales/${locale}/messages.po`, import.meta.url), "utf8");
  const entries = po.split(/\n\n+/).filter((entry) => /^msgid "[^"]/m.test(entry));
  const missing = entries.filter((entry) => {
    const msgstr = entry.slice(entry.indexOf("\nmsgstr "));
    return /^\nmsgstr ""$/.test(msgstr.trimEnd()) && !entry.startsWith("#~");
  });
  if (missing.length > 0) {
    failed = true;
    console.error(`${locale}: ${missing.length} untranslated messages:`);
    for (const entry of missing) console.error("  " + (/^msgid (.*)$/m.exec(entry)?.[1] ?? entry));
  } else {
    console.log(`${locale}: all ${entries.length} messages translated`);
  }
}
process.exit(failed ? 1 : 0);
