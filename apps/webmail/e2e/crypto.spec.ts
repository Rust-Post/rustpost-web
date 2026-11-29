import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { checkAccessibility } from "./axe.ts";

/**
 * OpenPGP and S/MIME in the webmail against the mock (docs/crypto.md 9.3):
 * reading every banner state, unlocking, composing with Sign and Encrypt and
 * per-recipient status, the Encryption settings page, by keyboard, in LTR and
 * Arabic RTL and on a phone.
 */

const SCREENS = process.env.SCREENSHOT_DIR ?? path.join("test-results", "screens");
mkdirSync(SCREENS, { recursive: true });
const PASSPHRASE = "demo passphrase";

/** The protected samples sit a few weeks back in the inbox: search brings them up. */
async function find(page: Page, text: string) {
  const search = page.getByRole("searchbox").first();
  await search.fill(text);
  await search.press("Enter");
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SCREENS, `crypto-${name}.png`) });
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Blocked script execution in 'about:srcdoc'")) errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

async function signIn(page: Page, settings: Record<string, unknown> = {}, labels = { username: "Username", password: "Password", submit: "Sign in" }) {
  await page.addInitScript((json) => {
    // Also runs in the sandboxed message frames, which have no storage.
    try {
      localStorage.setItem("rustpost.settings", json);
    } catch {
      // ignored
    }
  }, JSON.stringify(settings));
  await page.goto("/");
  await page.getByLabel(labels.username).fill("demo@rustpost.test");
  await page.getByLabel(labels.password, { exact: true }).fill("demo");
  await page.getByLabel(labels.password, { exact: true }).press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
}

test("reading: verified, not verified, invalid, S/MIME untrusted, partial, and decrypting after unlock", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  const banner = page.locator("[data-security-banner]");

  // Encrypted and signed by a local user: the unlock panel, then success.
  await find(page, "Ana García");
  await page.getByRole("option", { name: /Ana García, Encrypted message/ }).click();
  const panel = page.getByRole("region", { name: "This message is encrypted" });
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await shot(page, "unlock-panel");
  await checkAccessibility(page, "the unlock panel");
  await panel.getByLabel("Passphrase", { exact: true }).fill("wrong passphrase");
  await panel.getByLabel("Passphrase", { exact: true }).press("Enter");
  await expect(panel.getByRole("alert")).toHaveText("Wrong passphrase.", { timeout: 30_000 });
  await panel.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await panel.getByLabel("Passphrase", { exact: true }).press("Enter");
  await expect(banner).toHaveAttribute("data-security-banner", "verified", { timeout: 60_000 });
  await expect(banner.getByRole("status")).toHaveText("Encrypted · Signed by Ana García <ana.garcia@rustpost.test>");
  await expect(page.getByRole("heading", { name: "Salary review — confidential" })).toBeVisible();
  await expect(page.getByRole("option", { name: /Salary review — confidential/ })).toBeVisible();
  await shot(page, "banner-decrypted-verified");

  await banner.getByRole("button", { name: "Details" }).click();
  const details = page.getByRole("dialog", { name: "Security details" });
  await expect(details.getByText("Subject: [...]")).toBeVisible();
  await shot(page, "details-dialog");
  await checkAccessibility(page, "the details dialog");
  await page.keyboard.press("Escape");

  // Signed by a WKD key: valid, not verified.
  await find(page, "Signed release notes");
  await page.getByRole("option", { name: /Signed release notes 4\.2/ }).click();
  await expect(banner).toHaveAttribute("data-security-banner", "unverified", { timeout: 30_000 });
  await expect(banner.getByRole("status")).toHaveText("Signed by bo@remote.test · key not verified");
  await shot(page, "banner-unverified");
  await checkAccessibility(page, "the banner, not verified");

  // Changed in transit: invalid.
  await find(page, "Bank details");
  await page.getByRole("option", { name: /Bank details for the invoice/ }).click();
  await expect(banner).toHaveAttribute("data-security-banner", "invalid", { timeout: 30_000 });
  await expect(page.getByRole("alert").filter({ hasText: "The signature is not valid" })).toHaveCount(1);
  await shot(page, "banner-invalid");
  await checkAccessibility(page, "the banner, invalid");

  // S/MIME from an untrusted CA, with "Trust it".
  await find(page, "Contract countersigned");
  await page.getByRole("option", { name: /Contract countersigned/ }).click();
  await expect(banner).toHaveAttribute("data-security-banner", "untrusted", { timeout: 30_000 });
  await shot(page, "banner-smime-untrusted");
  await banner.getByRole("button", { name: "Trust it for marta@partner.test" }).click();
  await expect(banner).toHaveAttribute("data-security-banner", "verified", { timeout: 30_000 });

  // Inline PGP with text outside the block.
  await find(page, "Inline signed note");
  await page.getByRole("option", { name: /Inline signed note/ }).click();
  await expect(banner).toHaveAttribute("data-security-banner", "partial", { timeout: 30_000 });
  await expect(page.getByText("Text above the signed block is not protected.")).toBeVisible();

  // Lock with Alt+Shift+L: the decrypted content goes away.
  await find(page, "Bo Ek");
  await page.getByRole("option", { name: /Bo Ek, Encrypted message/ }).click();
  await expect(banner).toHaveAttribute("data-security-banner", "encryptedUnsigned", { timeout: 30_000 });
  await shot(page, "banner-encrypted-unsigned");
  await page.keyboard.press("Alt+Shift+L");
  await expect(page.getByRole("region", { name: "This message is encrypted" })).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});

test("by keyboard: create a key, send a signed and encrypted reply, read it back from Sent", async ({ page }) => {
  const errors = watchConsole(page);
  await page.addInitScript(() => {
    try {
      localStorage.setItem("rustpost.mock.crypto", "nokey");
    } catch {
      // sandboxed frames
    }
  });
  await signIn(page);

  // Settings → Security → Encryption → Create key.
  await page.getByRole("button", { name: "Settings" }).focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Settings" });
  await sheet.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Encryption" }).focus();
  await page.keyboard.press("Enter");
  const encryption = sheet.getByRole("region", { name: "Encryption" });
  await expect(encryption.getByText("You have no OpenPGP key yet.", { exact: false })).toBeVisible({ timeout: 30_000 });
  await encryption.getByRole("button", { name: "Create key" }).focus();
  await page.keyboard.press("Enter");
  const create = page.getByRole("dialog", { name: "Create an OpenPGP key" });
  await create.getByLabel("Passphrase", { exact: true }).focus();
  await page.keyboard.type("correct horse battery staple");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.type("correct horse battery staple");
  await shot(page, "create-key");
  await create.getByRole("button", { name: "Create key" }).focus();
  await page.keyboard.press("Enter");
  const backup = page.getByRole("dialog", { name: "Download a backup" });
  await expect(backup).toBeVisible({ timeout: 60_000 });
  await expect(backup.getByRole("button", { name: "Done" })).toBeDisabled();
  const download = page.waitForEvent("download");
  await backup.getByRole("button", { name: "Download secret key" }).focus();
  await page.keyboard.press("Enter");
  expect((await download).suggestedFilename()).toMatch(/^[0-9A-F]{40}-secret\.asc$/);
  await backup.getByRole("button", { name: "Done" }).focus();
  await page.keyboard.press("Enter");
  await expect(encryption.getByRole("list", { name: "My OpenPGP keys" }).getByRole("listitem")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  // Reply to Bo with Sign and Encrypt (Alt+Shift+S, Alt+Shift+E), send with Ctrl+Enter.
  await find(page, "Signed release notes");
  await page.getByRole("option", { name: /Signed release notes 4\.2/ }).click();
  await expect(page.locator("[data-security-banner]")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("listbox").focus();
  await page.keyboard.press("r");
  const composer = page.locator("[data-composer]");
  await expect(composer.getByRole("textbox", { name: "Message body" })).toBeFocused();
  await page.keyboard.type("Thanks, the checksums match.");
  await page.keyboard.press("Alt+Shift+S");
  await page.keyboard.press("Alt+Shift+E");
  await expect(composer.getByRole("button", { name: "Encrypt", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(composer.getByRole("button", { name: "Sign", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(composer.getByRole("button", { name: /bo@remote\.test>, encryption key found/ })).toBeVisible({ timeout: 30_000 });
  await shot(page, "compose-reply-encrypted");
  await page.keyboard.press("Control+Enter");
  const unlock = page.getByRole("dialog", { name: "Unlock your keys" });
  await expect(unlock.getByLabel("Passphrase", { exact: true })).toBeFocused({ timeout: 30_000 });
  await checkAccessibility(page, "the unlock dialog");
  await page.keyboard.type("correct horse battery staple");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Message sent")).toBeVisible({ timeout: 60_000 });

  // Sent: the copy is encrypted to the sender too, and signed.
  await page.getByRole("treeitem", { name: /Sent/ }).click();
  await page.getByRole("option", { name: /Bo Ek, Encrypted message|Re: Signed release notes/ }).first().click();
  const banner = page.locator("[data-security-banner]");
  await expect(banner).toHaveAttribute("data-security-banner", "verified", { timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Re: Signed release notes 4.2" })).toBeVisible();
  await expect(page.frameLocator('iframe[title="Message body"]').getByText("Thanks, the checksums match.")).toBeVisible();
  await shot(page, "sent-copy-decrypted");
  expect(errors).toEqual([]);
});

test("compose: recipient key states and the dialog for missing keys", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.locator("[data-composer]");
  await composer.getByRole("combobox", { name: "To" }).fill("bo@remote.test, ana.garcia@rustpost.test, eva@other.test, ");
  await composer.getByRole("textbox", { name: "Subject" }).fill("Quarterly numbers");
  await composer.getByRole("button", { name: "Encrypt", exact: true }).click();
  await expect(composer.getByRole("button", { name: /eva@other\.test, no encryption key/ })).toBeVisible({ timeout: 30_000 });
  await expect(composer.getByRole("button", { name: /bo@remote\.test, encryption key found/ })).toBeVisible();
  await expect(composer.getByRole("button", { name: /ana\.garcia@rustpost\.test, encryption key found/ })).toBeVisible();
  await shot(page, "compose-chip-states");
  await checkAccessibility(page, "the compose toolbar with chip states");
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /1 recipient has no encryption key: eva@other\.test/ });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await shot(page, "compose-missing-keys");
  await dialog.getByRole("button", { name: "Remove them" }).click();
  await expect(page.getByText("Message sent")).toBeVisible({ timeout: 60_000 });
});

test("Encryption settings page", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Encryption" }).click();
  const encryption = page.getByRole("region", { name: "Encryption" });
  await expect(encryption.getByRole("list", { name: "My OpenPGP keys" }).getByRole("listitem")).toHaveCount(1, { timeout: 30_000 });
  await expect(encryption.getByText("Copy on server")).toBeVisible();
  await shot(page, "settings-page");
  await checkAccessibility(page, "the Encryption page");
  await encryption.getByRole("heading", { name: "Preferences" }).scrollIntoViewIfNeeded();
  await shot(page, "settings-preferences");
  await encryption.getByRole("button", { name: "Import certificate (.p12, .pfx)" }).click();
  await expect(page.getByRole("dialog", { name: "Import an S/MIME certificate" })).toBeVisible();
});

test.describe("Arabic, right to left", () => {
  const labels = { username: "اسم المستخدم", password: "كلمة المرور", submit: "تسجيل الدخول" };

  test("banners, compose toolbar with chip states and the settings page", async ({ page }) => {
    await signIn(page, { locale: "ar" }, labels);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    const banner = page.locator("[data-security-banner]");
    await find(page, "Signed release notes");
    await page.getByRole("option", { name: /Signed release notes 4\.2/ }).click();
    await expect(banner).toHaveAttribute("data-security-banner", "unverified", { timeout: 30_000 });
    await shot(page, "rtl-banner-unverified");
    await find(page, "Bank details");
    await page.getByRole("option", { name: /Bank details for the invoice/ }).click();
    await expect(banner).toHaveAttribute("data-security-banner", "invalid", { timeout: 30_000 });
    await shot(page, "rtl-banner-invalid");
    await checkAccessibility(page, "the banner, RTL");

    await page.locator("button").filter({ hasText: /رسالة جديدة/ }).click();
    const composer = page.locator("[data-composer]");
    await composer.locator("input[role=combobox]").first().fill("bo@remote.test, eva@other.test, ");
    await composer.locator("[data-security-toggle=encrypt]").click();
    await expect(composer.locator("[data-chip-status=missing]")).toBeVisible({ timeout: 30_000 });
    await expect(composer.locator("[data-chip-status=ready]")).toBeVisible();
    await shot(page, "rtl-compose");
    await checkAccessibility(page, "the compose toolbar, RTL");
    await page.keyboard.press("Escape");
  });

  test("settings page", async ({ page }) => {
    await signIn(page, { locale: "ar" }, labels);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("rustpost:encryption-page")));
    await expect(page.locator("[data-key]")).toHaveCount(1, { timeout: 30_000 });
    await shot(page, "rtl-settings-page");
    await checkAccessibility(page, "the Encryption page, RTL");
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("banner, compose security menu and settings sections", async ({ page }) => {
    await signIn(page);
    await find(page, "Signed release notes");
    await page.getByRole("option", { name: /Signed release notes 4\.2/ }).click();
    const banner = page.locator("[data-security-banner]");
    await expect(banner).toHaveAttribute("data-security-banner", "unverified", { timeout: 30_000 });
    await shot(page, "phone-banner");
    await banner.getByRole("button").click();
    await expect(page.getByRole("dialog", { name: "Security details" })).toBeVisible();
    await shot(page, "phone-details");
    await page.getByRole("button", { name: "Close" }).first().click();

    await page.evaluate(() => window.dispatchEvent(new CustomEvent("rustpost:encryption-page")));
    const encryption = page.locator("[data-settings-page=encryption]");
    await expect(encryption.getByRole("button", { name: "My OpenPGP keys" })).toBeVisible({ timeout: 30_000 });
    await expect(encryption.locator("[data-key]")).toHaveCount(1, { timeout: 30_000 });
    await shot(page, "phone-settings");
    await page.getByRole("button", { name: "Close settings" }).click();
  });

  test("compose: Sign and Encrypt in the overflow menu", async ({ page }) => {
    await signIn(page);
    await page.getByRole("button", { name: "New message" }).click();
    const composer = page.locator("[data-composer]");
    await composer.getByRole("combobox", { name: "To" }).fill("bo@remote.test, ");
    await composer.getByRole("button", { name: "Security options" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Encrypt" }).click();
    await page.keyboard.press("Escape");
    await expect(composer.getByLabel("This message will be encrypted")).toBeVisible();
    await expect(composer.locator("[data-chip-status=ready]")).toBeVisible({ timeout: 30_000 });
    await shot(page, "phone-compose");
  });
});
