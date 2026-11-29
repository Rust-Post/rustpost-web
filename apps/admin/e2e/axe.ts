import { expect, test, type Page } from "@playwright/test";

/**
 * Axe checks. `@axe-core/playwright` is not a dependency yet (docs/sieve.md
 * 7.9 and risk 10: its license must be reviewed before it is added), so
 * without it each check is recorded as skipped, with the reason, instead of
 * failing or silently passing.
 */

type Builder = new (options: { page: Page }) => { analyze: () => Promise<{ violations: { id: string; nodes: unknown[] }[] }> };

const REASON = "@axe-core/playwright is not installed: it is added only after its license is reviewed (docs/sieve.md 7.9, risk 10)";

async function loadAxe(): Promise<Builder | null> {
  // A variable keeps TypeScript and the bundler from resolving the package.
  const name = "@axe-core/playwright";
  try {
    return ((await import(name)) as { default: Builder }).default;
  } catch {
    return null;
  }
}

/** The reason axe can't run here, or null when it can. */
export async function axeUnavailable(): Promise<string | null> {
  return (await loadAxe()) ? null : REASON;
}

/** Runs axe on the page, or notes in the report that it was skipped. */
export async function checkAccessibility(page: Page, what: string): Promise<void> {
  const AxeBuilder = await loadAxe();
  if (!AxeBuilder) {
    test.info().annotations.push({ type: "skip", description: `axe on ${what}: ${REASON}` });
    return;
  }
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((violation) => `${violation.id} (${violation.nodes.length})`), `axe on ${what}`).toEqual([]);
}
