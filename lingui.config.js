/** @type {import('@lingui/conf').LinguiConfig} */
export default {
  sourceLocale: "en",
  locales: ["en", "es", "ar", "pseudo"],
  pseudoLocale: "pseudo",
  fallbackLocales: { default: "en" },
  catalogs: [
    {
      path: "<rootDir>/locales/{locale}/messages",
      include: ["apps", "packages"],
    },
  ],
};
