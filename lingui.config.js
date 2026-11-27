import { formatter } from "@lingui/format-po";

/** @type {import('@lingui/conf').LinguiConfig} */
export default {
  sourceLocale: "en",
  locales: ["en", "es", "ar", "pseudo"],
  pseudoLocale: "pseudo",
  fallbackLocales: { default: "en" },
  // Origins without line numbers keep catalog diffs small.
  format: formatter({ lineNumbers: false }),
  catalogs: [
    {
      // The webmail. packages/ui belongs to the console's catalog until the
      // webmail moves to it.
      path: "<rootDir>/locales/{locale}/messages",
      include: ["apps/webmail/src", "packages"],
      exclude: ["**/node_modules/**", "**/*.test.*", "**/mock/**", "packages/ui/**"],
    },
    {
      // The admin console, with the shared components it uses.
      path: "<rootDir>/locales/{locale}/admin",
      include: ["apps/admin/src", "packages/ui/src"],
      exclude: ["**/node_modules/**", "**/*.test.*", "**/mock/**"],
    },
  ],
};
