// Proves the i18n lint rule still rejects hard-coded text and accepts
// translated text. Runs ESLint with the real, type-aware config, which is
// too slow for the unit test runner.
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// A real UI file, so the config applies exactly as in `npm run lint`.
const uiFile = path.join(root, "apps/webmail/src/shell/TopBar.tsx");
const eslint = new ESLint({ cwd: root });

async function unlocalized(code) {
  const [result] = await eslint.lintText(code, { filePath: uiFile });
  return (result?.messages ?? []).filter((m) => m.ruleId === "lingui/no-unlocalized-strings");
}

const bad = await unlocalized(`
  import Button from "@mui/material/Button";
  export function Bad({ toast }: { toast: (text: string) => void }) {
    toast("Message deleted");
    return <Button title="Delete this message">Delete</Button>;
  }
`);
assert.equal(bad.length, 3, "hard-coded text must be rejected");

const good = await unlocalized(`
  import { Trans, useLingui } from "@lingui/react/macro";
  import Button from "@mui/material/Button";
  export function Good() {
    const { t } = useLingui();
    return <Button variant="outlined" size="small" title={t\`Delete this message\`}><Trans>Delete</Trans></Button>;
  }
`);
assert.deepEqual(good, [], "translated text must be accepted");
console.log("lint guard: ok");
