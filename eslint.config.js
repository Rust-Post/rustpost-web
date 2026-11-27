import lingui from "eslint-plugin-lingui";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/dist/**", "**/node_modules/**", "**/test-results/**", "**/playwright-report/**"],
  },
  {
    files: ["apps/**/*.{ts,tsx}", "packages/**/*.{ts,tsx}"],
    extends: [tseslint.configs.recommended],
    languageOptions: {
      // Type information lets the lingui rule skip string-literal union
      // values such as `variant="outlined"`, which are not user-visible text.
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { lingui, "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      // Every user-visible string must go through a catalog.
      "lingui/no-unlocalized-strings": [
        "error",
        {
          useTsTypes: true,
          ignoreNames: [
            { regex: { pattern: "className|^aria-(?!label$|description$|valuetext$|roledescription$)|^data-" } },
            // Styling and identifiers, never shown as text.
            { regex: { pattern: "^(sx|style|component|role|id|key|type|href|src|target|rel|name|value|autoComplete|inputMode|enterKeyHint|htmlFor|edge|variant|color|size|fontSize|severity|margin|placement|anchorOrigin|transformOrigin|vertical|horizontal|position|orientation|tabIndex|sandbox|loading|referrerPolicy|lang|dir|code|behavior|credentials|autoCapitalize|sensitivity|anchor|maxWidth|align|underline|cacheKey|page|tone)$" } },
            // UPPER_CASE constants hold keys, URLs and identifiers.
            { regex: { pattern: "^[A-Z0-9_]+$" } },
          ],
          // Strings without any letter (symbols, numbers) need no translation.
          ignore: ["^[^A-Za-z\\u00C0-\\uFFFF]*$"],
          ignoreFunctions: [
            "Error",
            "console.*",
            "styled",
            "keyframes",
            "alpha",
            "document.querySelector",
            "*.addEventListener",
            "*.removeEventListener",
            "*.getAttribute",
            "*.setAttribute",
            "*.hasAttribute",
            "*.removeAttribute",
            "*.matchMedia",
            "*.startsWith",
            "*.endsWith",
            "*.includes",
            "*.split",
            "*.call",
            "useMediaQuery",
            "useState",
            "setNarrowView",
            "*.querySelector",
            "*.querySelectorAll",
            "*.closest",
            "*.getElementById",
            "import.meta.glob",
            "*.breakpoints.*",
            "document.createElement",
            "document.execCommand",
            "useLoad",
            "useCursorPages",
            "formErrors",
          ],
          ignoreMethodsOnTypes: ["Map.get", "Map.has", "Map.set", "Set.has", "URLSearchParams.get", "Headers.get"],
        },
      ],
    },
  },
  {
    // Logic without UI: its strings are identifiers, CSS or sample data,
    // never interface text.
    files: [
      "packages/i18n/**",
      "packages/jmap-client/**",
      "apps/webmail/tools/**",
      "apps/webmail/e2e/**",
      "apps/webmail/*.config.ts",
      "apps/webmail/src/mock/**",
      "apps/webmail/src/sanitize/**",
      "apps/webmail/src/theme/**",
      "apps/webmail/src/i18n/**",
      "apps/webmail/src/mail/store.ts",
      "apps/webmail/src/mail/shortcuts.ts",
      "apps/webmail/src/mail/format.ts",
      "apps/webmail/src/settings.ts",
      "apps/webmail/src/csp.ts",
      "apps/webmail/src/api.ts",
      "apps/webmail/src/main.tsx",
      "apps/admin/tools/**",
      "apps/admin/e2e/**",
      "apps/admin/*.config.ts",
      "apps/admin/src/mock/**",
      "apps/admin/src/i18n/i18n.tsx",
      "apps/admin/src/api/admin.ts",
      "apps/admin/src/api/http.ts",
      "apps/admin/src/api/types.ts",
      "apps/admin/src/settings.ts",
      "apps/admin/src/router.tsx",
      "apps/admin/src/roles.ts",
      "apps/admin/src/links.ts",
      "apps/admin/src/format.ts",
      "apps/admin/src/main.tsx",
      "apps/admin/src/domains/zone.ts",
      "apps/admin/src/components/styles.ts",
      "apps/admin/src/users/password.ts",
      "packages/ui/src/theme/**",
      "**/*.test.{ts,tsx}",
      "**/test/**",
    ],
    rules: { "lingui/no-unlocalized-strings": "off" },
  },
);
