import { expect, test, type Browser, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

/**
 * Two users of a real server (RUSTPOST_REAL_SERVER=1, with
 * RUSTPOST_REAL_USERS="ana@…,bo@…" and RUSTPOST_REAL_PASSWORD): each creates
 * a key; Ana sends Bo a signed and encrypted message found by the server's
 * key lookup; Bo reads and verifies it; Ana reads her Sent copy.
 */

const enabled = process.env.RUSTPOST_REAL_SERVER === "1";
const [ANA, BO] = (process.env.RUSTPOST_REAL_USERS ?? "ana@example.test,bo@example.test").split(",");
const PASSWORD = process.env.RUSTPOST_REAL_PASSWORD ?? "password";
const PASSPHRASE = "correct horse battery staple";
const SCREENS = process.env.SCREENSHOT_DIR ?? path.join("test-results", "screens");
mkdirSync(SCREENS, { recursive: true });

test.skip(!enabled, "needs a real server (RUSTPOST_REAL_SERVER=1)");

async function signIn(browser: Browser, user: string): Promise<Page> {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log(`[${user}] page error: ${error.message}`));
  await page.goto("/");
  await page.getByLabel("Username").fill(user);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Password", { exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible({ timeout: 30_000 });
  return page;
}

async function createKey(page: Page) {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Encryption" }).click();
  const encryption = page.getByRole("region", { name: "Encryption" });
  await encryption.getByRole("button", { name: "Create key" }).click({ timeout: 30_000 });
  const create = page.getByRole("dialog", { name: "Create an OpenPGP key" });
  await create.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await create.getByLabel("Repeat the passphrase").fill(PASSPHRASE);
  await create.getByRole("checkbox", { name: /Keep a copy on the server/ }).check();
  await create.getByRole("button", { name: "Create key" }).click();
  const ready = page.getByRole("dialog", { name: "Your key is ready" });
  await expect(ready).toBeVisible({ timeout: 60_000 });
  await ready.getByRole("button", { name: "Done" }).click();
  await expect(encryption.locator("[data-key]")).toHaveCount(1);
  await page.getByRole("button", { name: "Close settings" }).click();
}

test("two users exchange signed and encrypted mail through the real server", async ({ browser }) => {
  const bo = await signIn(browser, BO!);
  await createKey(bo);
  const ana = await signIn(browser, ANA!);
  await createKey(ana);

  // Ana writes to Bo: the lookup finds Bo's key on this server (source local).
  await ana.getByRole("button", { name: "New message" }).click();
  const composer = ana.locator("[data-composer]");
  await composer.getByRole("combobox", { name: "To" }).fill(`${BO}, `);
  await composer.getByRole("textbox", { name: "Subject" }).fill("Real server crypto");
  await composer.getByRole("textbox", { name: "Message body" }).click();
  await ana.keyboard.type("Hello Bo, this travels encrypted.");
  await composer.getByRole("button", { name: "Sign", exact: true }).click();
  await composer.getByRole("button", { name: "Encrypt", exact: true }).click();
  await expect(composer.getByRole("button", { name: new RegExp(`${BO!.replace(".", "\\.")}, encryption key found`) })).toBeVisible({ timeout: 30_000 });
  await ana.screenshot({ path: path.join(SCREENS, "real-compose.png") });
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  const unlock = ana.getByRole("dialog", { name: "Unlock your keys" });
  await unlock.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await unlock.getByLabel("Passphrase", { exact: true }).press("Enter");
  await expect(ana.getByText("Message sent")).toBeVisible({ timeout: 60_000 });

  // Bo reads it: decrypt after unlock, the signature by a local user is verified.
  await bo.reload();
  const row = bo.getByRole("option", { name: /Encrypted message/ });
  await expect(row).toBeVisible({ timeout: 60_000 });
  await row.click();
  const panel = bo.getByRole("region", { name: "This message is encrypted" });
  await panel.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await panel.getByLabel("Passphrase", { exact: true }).press("Enter");
  const banner = bo.locator("[data-security-banner]");
  await expect(banner).toHaveAttribute("data-security-banner", "verified", { timeout: 60_000 });
  await expect(bo.getByRole("heading", { name: "Real server crypto" })).toBeVisible();
  await bo.screenshot({ path: path.join(SCREENS, "real-read.png") });

  // Ana's Sent copy decrypts with her key.
  await ana.getByRole("treeitem", { name: /Sent/ }).click();
  await ana.getByRole("option", { name: /Encrypted message|Real server crypto/ }).first().click();
  await expect(ana.locator("[data-security-banner]")).toHaveAttribute("data-security-banner", "verified", { timeout: 60_000 });
});
