// Proves the i18n lint rule still rejects hard-coded text and accepts
// translated text, in every app and in the shared UI package. Runs ESLint
// with the real, type-aware config, which is too slow for the unit test runner.
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Real UI files, so the config applies exactly as in `npm run lint`.
const uiFiles = [
  "apps/webmail/src/shell/TopBar.tsx",
  "apps/admin/src/shell/TopBar.tsx",
  "packages/ui/src/components/ConfirmDialog.tsx",
];
const eslint = new ESLint({ cwd: root });

async function unlocalized(code, file) {
  const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
  return (result?.messages ?? []).filter((m) => m.ruleId === "lingui/no-unlocalized-strings");
}

for (const file of uiFiles) {
  const bad = await unlocalized(
    `
  import Button from "@mui/material/Button";
  export function Bad({ toast }: { toast: (text: string) => void }) {
    toast("Message deleted");
    return <Button title="Delete this message">Delete</Button>;
  }
`,
    file,
  );
  assert.equal(bad.length, 3, `hard-coded text must be rejected in ${file}`);

  const good = await unlocalized(
    `
  import { Trans, useLingui } from "@lingui/react/macro";
  import Button from "@mui/material/Button";
  export function Good() {
    const { t } = useLingui();
    return <Button variant="outlined" size="small" title={t\`Delete this message\`}><Trans>Delete</Trans></Button>;
  }
`,
    file,
  );
  assert.deepEqual(good, [], `translated text must be accepted in ${file}`);
}
console.log(`lint guard: ok (${uiFiles.length} files)`);
