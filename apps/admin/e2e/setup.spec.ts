import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { checkAccessibility } from "./axe.ts";

const SCREENS = process.env.SCREENSHOT_DIR ?? path.join("test-results", "screens");
mkdirSync(SCREENS, { recursive: true });

/** The mock's token (src/mock/setup.ts). */
const LINK = "./setup#token=demo-setup-token";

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

test("first-run setup, from the link to the DNS records, by keyboard", async ({ page }) => {
  const errors = watchConsole(page);
  await page.goto(LINK);
  await expect(page.getByRole("heading", { name: "Step 1 of 6: Database" })).toBeFocused();
  await expect(page).toHaveURL(/\/admin\/setup$/);
  await shot(page, "setup-01-database");
  await checkAccessibility(page, "setup wizard");

  // From the step's heading, Tab reaches the first field; Enter there submits.
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("PostgreSQL address")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Step 2 of 6: Server and domain" })).toBeFocused();
  await page.getByLabel("Server host name").press("Enter");
  await expect(page.getByRole("heading", { name: "Step 3 of 6: Message storage" })).toBeVisible();
  await page.getByRole("button", { name: "Test storage" }).click();
  await expect(page.getByRole("status")).toContainText("Test passed");
  await shot(page, "setup-03-storage");
  await page.getByRole("button", { name: "Next" }).click();

  await expect(page.getByRole("heading", { name: "Step 4 of 6: Certificate" })).toBeVisible();
  await page.getByRole("radio", { name: "Make a self-signed certificate now" }).check();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "Step 5 of 6: Administrator" })).toBeVisible();
  await page.getByRole("textbox", { name: "Password", exact: true }).fill("correct horse battery");
  await page.getByRole("textbox", { name: "Password again" }).fill("correct horse battery");
  await page.getByRole("textbox", { name: "Password again" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Step 6 of 6: Review" })).toBeVisible();
  await shot(page, "setup-06-review");
  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(page.getByRole("heading", { name: "RustPost is set up" })).toBeFocused();
  await expect(page.getByText("10 mail.example.org.").first()).toBeVisible();
  await shot(page, "setup-07-done");
  expect(errors).toEqual([]);
});

test("the wizard in Spanish", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("rustpost.admin.settings", JSON.stringify({ locale: "es" })));
  await page.goto(LINK);
  await expect(page.getByRole("heading", { name: "Paso 1 de 6: Base de datos" })).toBeVisible();
  await shot(page, "setup-es");
});

test("the wizard right to left", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("rustpost.admin.settings", JSON.stringify({ locale: "pseudo-x-rtl" })));
  await page.goto(LINK);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByLabel("PostgreSQL address")).toHaveAttribute("dir", "ltr");
  await shot(page, "setup-rtl");
});
