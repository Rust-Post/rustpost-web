import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { checkAccessibility } from "./axe.ts";

const SCREENS = process.env.SCREENSHOT_DIR ?? path.join("test-results", "screens");
mkdirSync(SCREENS, { recursive: true });

async function open(page: Page, locale: string) {
  await page.addInitScript((json) => localStorage.setItem("rustpost.admin.settings", json), JSON.stringify({ locale }));
  await page.addInitScript(() => sessionStorage.setItem("rustpost.mock.admin.session", "admin@rustpost.test"));
  await page.goto("./settings");
}

test("settings: change a limit, trust a network and save", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await open(page, "en");
  await page.getByLabel("Per user").fill("12");
  await page.getByRole("button", { name: "Add a network" }).click();
  await page.getByRole("textbox", { name: "Network 1" }).fill("192.0.2.0/24");
  await page.getByRole("textbox", { name: "Note 1" }).fill("Office");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/^Saved\./)).toBeVisible();
  await expect(page.getByText("mail.rustpost.test")).toBeVisible();
  await checkAccessibility(page, "the settings");
  await page.screenshot({ path: path.join(SCREENS, "settings-en.png"), fullPage: true });
  expect(errors).toEqual([]);
});

test("settings: fit a phone, in Spanish", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await open(page, "es");
  await page.getByRole("button", { name: "Añadir una red" }).click();
  await page.getByLabel("Por usuario").fill("1");
  const overflow = await page.locator("main").evaluate((main) => main.scrollWidth - main.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: path.join(SCREENS, "settings-es-phone.png"), fullPage: true });
});

test("settings: the keyboard keeps its place", async ({ page }) => {
  test.slow(); // two hundred rows
  await open(page, "en");
  const focused = () => page.evaluate(() => document.activeElement !== document.body);
  await page.getByLabel("Per user").fill("12");
  await page.getByRole("button", { name: "Save" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText(/^Saved\./)).toBeVisible();
  await expect.poll(focused).toBe(true);
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByLabel("Recipients per hour and user")).toBeFocused();
  // A full list keeps "Add a network" disabled until a row goes.
  const add = page.getByRole("button", { name: "Add a network" });
  await add.evaluate(async (button: HTMLButtonElement) => {
    for (let i = 0; i < 200; i += 1) {
      button.click();
      await new Promise((rendered) => setTimeout(rendered));
    }
  });
  await expect(add).toBeDisabled();
  await page.getByRole("button", { name: "Remove network 200" }).focus();
  await page.keyboard.press("Enter");
  await expect(add).toBeFocused();
});
