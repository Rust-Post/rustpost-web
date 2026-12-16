import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { checkAccessibility } from "./axe.ts";

const SCREENS = process.env.SCREENSHOT_DIR ?? path.join("test-results", "screens");
mkdirSync(SCREENS, { recursive: true });

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400); // let transitions settle
  await page.screenshot({ path: path.join(SCREENS, `${name}.png`), fullPage: true });
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

async function signIn(page: Page, locale: string, as = "admin@rustpost.test") {
  await page.addInitScript((json) => localStorage.setItem("rustpost.admin.settings", json), JSON.stringify({ locale }));
  // The mock keeps the session in sessionStorage, so sign in once.
  await page.addInitScript((username) => sessionStorage.setItem("rustpost.mock.admin.session", username), as);
}

/** The page's main area must not need sideways scrolling. */
async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.locator("main").evaluate((main) => main.scrollWidth - main.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test("certificates: status, DNS check, upload with the DANE warning, key rotation", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page, "en");
  await page.goto("./");
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Certificates" }).click();
  await expect(page).toHaveURL(/\/admin\/certificates$/);
  const served = page.getByRole("region", { name: "Served certificate" });
  await expect(served.getByText("CN=E7, O=Let's Encrypt, C=US")).toBeVisible();
  await expect(served.getByText("_25._tcp.mail.rustpost.test.")).toBeVisible();
  await checkAccessibility(page, "the certificates page");
  await shot(page, "certificates-01-acme");

  const acme = page.getByRole("region", { name: "Automatic certificate (ACME)" });
  await acme.getByRole("button", { name: "Check DNS" }).click();
  await expect(acme.getByText(/mail\.rustpost\.test resolves to/)).toBeVisible();
  await expect(acme.getByRole("group", { name: "example.org" }).getByText("Points elsewhere")).toBeVisible();
  await shot(page, "certificates-02-dns-check");

  // Keyboard: the renewal starts from the keyboard, and the page follows the order.
  await acme.getByRole("button", { name: "Renew now" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Renewal asked for. The page follows its progress.")).toBeVisible();

  const upload = page.getByRole("region", { name: "Upload a certificate" });
  await upload.getByLabel("Certificate chain (PEM)").fill("-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----");
  await upload.getByLabel("Private key (PEM)").fill("-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----");
  await upload.getByRole("button", { name: "Upload certificate" }).click();
  const dialog = page.getByRole("dialog", { name: "Use a certificate no TLSA record accepts?" });
  await expect(dialog).toBeVisible();
  await shot(page, "certificates-03-dane-warning");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();

  const rotation = page.getByRole("region", { name: "Key rotation" });
  await rotation.getByRole("button", { name: "Make a new key" }).click();
  const steps = rotation.getByRole("list", { name: "Steps to change the key" });
  await expect(steps.getByRole("button", { name: "Switch now" })).toBeDisabled();
  await shot(page, "certificates-04-key-rotation");
  expect(errors).toEqual([]);
});

test("certificates: a domain admin doesn't get the page", async ({ page }) => {
  await signIn(page, "en", "lucia@example.org");
  await page.goto("./certificates");
  await expect(page.getByText("Page not found")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Certificates" })).toHaveCount(0);
});

// English and Spanish, and the test-only right-to-left pseudo-locale.
for (const locale of ["en", "es", "pseudo-x-rtl"]) {
  test(`certificates fit a phone, ${locale}`, async ({ page }) => {
    const errors = watchConsole(page);
    await page.setViewportSize({ width: 360, height: 740 });
    await signIn(page, locale);
    await page.goto("./certificates");
    await expect(page.locator("html")).toHaveAttribute("dir", locale === "pseudo-x-rtl" ? "rtl" : "ltr");
    await expect(page.getByRole("region").first()).toBeVisible();
    await expect(page.getByRole("main").getByRole("button").first()).toBeVisible();
    await expectNoSidewaysScroll(page);
    await shot(page, `certificates-phone-${locale}`);
    expect(errors).toEqual([]);
  });
}
