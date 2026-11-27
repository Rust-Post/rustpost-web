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
      path: "<rootDir>/locales/{locale}/messages",
      include: ["apps/webmail/src", "packages"],
      exclude: ["**/node_modules/**", "**/*.test.*", "**/mock/**"],
    },
  ],
};
