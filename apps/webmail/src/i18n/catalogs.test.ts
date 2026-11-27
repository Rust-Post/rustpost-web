import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** msgid → msgstr of the live (not obsolete) entries of a catalog. */
function catalog(locale: string): Map<string, string> {
  const po = readFileSync(resolve(process.cwd(), process.cwd().endsWith("webmail") ? "../.." : ".", `locales/${locale}/messages.po`), "utf8");
  const entries = new Map<string, string>();
  for (const entry of po.split(/\n\n+/)) {
    if (entry.startsWith("#~")) continue;
    const id = /^msgid "(.*)"$/m.exec(entry)?.[1];
    const context = /^msgctxt "(.*)"$/m.exec(entry)?.[1];
    const text = /^msgstr "(.*)"$/m.exec(entry)?.[1];
    if (id) entries.set(context ? `${context}|${id}` : id, text ?? "");
  }
  return entries;
}

describe("translation coverage", () => {
  const english = catalog("en");

  it("ships Spanish complete", () => {
    const spanish = catalog("es");
    const missing = [...english.keys()].filter((id) => !spanish.get(id));
    expect(missing).toEqual([]);
  });

  it("covers Arabic and keeps placeholders in every translation", () => {
    const arabic = catalog("ar");
    const translated = [...english.keys()].filter((id) => arabic.get(id));
    expect(translated.length / english.size).toBeGreaterThan(0.95);
    for (const locale of ["es", "ar"]) {
      for (const [id, text] of catalog(locale)) {
        if (!text) continue;
        const placeholders = (value: string) => [...value.matchAll(/\{(\w+)[,}]/g)].map((match) => match[1]).sort();
        expect(placeholders(text), `${locale}: ${id}`).toEqual(expect.arrayContaining(placeholders(id)));
      }
    }
  });

  it("translates the folder name Archive apart from the Archive command", () => {
    const spanish = catalog("es");
    expect(spanish.get("Archive")).toBe("Archivar");
    expect(spanish.get("folder name|Archive")).toBe("Archivo");
  });
});
