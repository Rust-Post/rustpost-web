import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

const SCREENS = process.env.SCREENSHOT_DIR ?? path.join("test-results", "screens");
mkdirSync(SCREENS, { recursive: true });

async function shot(page: Page, name: string, fullPage = false) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SCREENS, `${name}.png`), fullPage });
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

async function signIn(page: Page, labels = { username: "Username", password: "Password", submit: "Sign in" }) {
  await page.goto("./");
  await page.getByLabel(labels.username).fill("admin@rustpost.test");
  await page.getByLabel(labels.password, { exact: true }).fill("admin");
  await page.getByRole("button", { name: labels.submit, exact: true }).click();
}

test("directory section: hide a user and see the chip in the list", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await page.goto("./users");
  await expect(page.getByText("1–25 of 40")).toBeVisible();
  await page.getByRole("link", { name: "Ana Souza" }).click();

  const section = page.getByRole("region", { name: "Directory" });
  await expect(section).toBeVisible();
  await section.getByLabel("Job title").fill("Support lead");
  await section.getByLabel("Work phone").fill("+351 21 000 0000");
  await section.getByRole("switch", { name: "Show in the global address list" }).click();
  await section.scrollIntoViewIfNeeded();
  await shot(page, "admin-directory-section");
  await section.getByRole("button", { name: "Save directory details" }).click();
  await expect(page.getByText("Directory details saved.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Directory" }).getByRole("switch", { name: "Show in the global address list" })).not.toBeChecked();

  await page.getByRole("link", { name: "Users" }).first().click();
  const row = page.getByRole("row").filter({ hasText: "ana@example.org" });
  await expect(row.getByText("Hidden from directory").filter({ visible: true })).toBeVisible();
  await page.getByRole("combobox", { name: "Directory" }).click();
  await page.getByRole("option", { name: "Hidden from directory" }).click();
  await expect(page.getByText("1–4 of 4")).toBeVisible();
  await shot(page, "admin-users-hidden-chip");
  expect(errors).toEqual([]);
});

test("directory section in Arabic", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("rustpost.admin.settings", JSON.stringify({ locale: "ar" })));
  await signIn(page, { username: "اسم المستخدم", password: "كلمة المرور", submit: "تسجيل الدخول" });
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByRole("heading", { name: "نظرة عامة" })).toBeVisible();
  await page.goto("./users");
  await page.getByRole("link", { name: "Farah Haddad" }).click();
  const section = page.getByRole("region").filter({ has: page.getByRole("switch") }).first();
  await section.scrollIntoViewIfNeeded();
  await shot(page, "admin-directory-section-ar");
});
