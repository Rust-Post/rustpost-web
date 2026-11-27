// Fails when a catalog that must be complete has untranslated messages.
// Run after `lingui extract`, so the catalogs list every message in the code.
import { readFile } from "node:fs/promises";

/** Catalogs that ship complete. Arabic is partial until a native review. */
const COMPLETE = ["es"];
/** One catalog per app: the webmail's and the admin console's. */
const CATALOGS = ["messages", "admin"];

let failed = false;
for (const catalog of CATALOGS) {
  for (const locale of COMPLETE) {
    const po = await readFile(new URL(`../locales/${locale}/${catalog}.po`, import.meta.url), "utf8");
    const entries = po.split(/\n\n+/).filter((entry) => /^msgid "[^"]/m.test(entry) && !entry.startsWith("#~"));
    const missing = entries.filter((entry) => {
      const msgstr = entry.slice(entry.indexOf("\nmsgstr "));
      return /^\nmsgstr ""$/.test(msgstr.trimEnd());
    });
    if (missing.length > 0) {
      failed = true;
      console.error(`${locale}/${catalog}: ${missing.length} untranslated messages:`);
      for (const entry of missing) console.error("  " + (/^msgid (.*)$/m.exec(entry)?.[1] ?? entry));
    } else {
      console.log(`${locale}/${catalog}: all ${entries.length} messages translated`);
    }
  }
}
process.exit(failed ? 1 : 0);
