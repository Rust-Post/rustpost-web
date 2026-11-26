import lingui from "eslint-plugin-lingui";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**"] },
  {
    files: ["apps/**/*.{ts,tsx}", "packages/**/*.{ts,tsx}"],
    extends: [tseslint.configs.recommended],
    plugins: { lingui },
    rules: {
      // Every user-visible string must go through a catalog.
      "lingui/no-unlocalized-strings": [
        "error",
        {
          ignoreNames: [{ regex: { pattern: "className|^aria-(?!label)|^data-" } }],
          // Strings without any letter (symbols, numbers) need no translation.
          ignore: ["^[^A-Za-z\\u00C0-\\uFFFF]*$"],
          ignoreFunctions: ["Error", "console.*"],
        },
      ],
    },
  },
  {
    // Logic without UI: its strings are identifiers, never shown to users.
    files: ["packages/i18n/**", "**/*.test.{ts,tsx}"],
    rules: { "lingui/no-unlocalized-strings": "off" },
  },
);
