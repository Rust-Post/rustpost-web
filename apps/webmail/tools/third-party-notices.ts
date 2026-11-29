import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

/**
 * Collects the npm packages that end up in the bundles (the page and the
 * crypto Worker) and emits `assets/third-party-notices-<hash>.txt` with each
 * package's name, version, license and license text (docs/crypto.md 8.6;
 * the LGPL of OpenPGP.js asks for the notice).
 */
export function thirdPartyNotices(): { collect: () => Plugin; emit: () => Plugin } {
  const packages = new Map<string, string>();

  const collect = (): Plugin => ({
    name: "rustpost:third-party-collect",
    apply: "build",
    generateBundle() {
      for (const id of this.getModuleIds()) {
        const clean = id.replace(/^\0/, "").split("?")[0]!;
        const index = clean.lastIndexOf("/node_modules/");
        if (index < 0) continue;
        const rest = clean.slice(index + "/node_modules/".length).split("/");
        const name = rest[0]!.startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0]!;
        packages.set(name, clean.slice(0, index + "/node_modules/".length) + name);
      }
    },
  });

  const emit = (): Plugin => ({
    name: "rustpost:third-party-emit",
    apply: "build",
    enforce: "post",
    generateBundle() {
      const sections = [...packages.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, dir]) => {
          const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { version?: string; license?: string | { type?: string } };
          const license = typeof manifest.license === "string" ? manifest.license : (manifest.license?.type ?? "see the license text");
          const file = existsSync(dir) ? readdirSync(dir).find((entry) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(entry)) : undefined;
          const text = file ? readFileSync(path.join(dir, file), "utf8").trim() : "";
          return `${name} ${manifest.version ?? ""}\nLicense: ${license}\n\n${text}`;
        });
      const header = "Third-party software in the RustPost webmail.\nThe webmail's own source is published under the AGPL-3.0-or-later; OpenPGP.js is used unmodified (LGPL-3.0-or-later).\n";
      this.emitFile({ type: "asset", name: "third-party-notices.txt", source: [header, ...sections].join(`\n\n${"=".repeat(72)}\n\n`) + "\n" });
    },
  });

  return { collect, emit };
}
