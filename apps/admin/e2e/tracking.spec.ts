import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

const SCREENS = process.env.SCREENSHOT_DIR ?? path.join("test-results", "screens");
mkdirSync(SCREENS, { recursive: true });

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400); // let transitions settle
  await page.screenshot({ path: path.join(SCREENS, `${name}.png`) });
}

/** Fails the test on any console error, including CSP violations. */
function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

async function signIn(page: Page, username = "admin@rustpost.test", password = "admin") {
  await page.goto("./");
  await page.locator('input[autocomplete="username"]').fill(username);
  await page.locator('input[type="password"]').fill(password);
  await page.locator('button[type="submit"]').click();
  // The sign-in page has a main region too; wait until its form is gone.
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
}

/** How far the page scrolls sideways: 0 when everything fits. */
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("tracking: search, share the URL and read a timeline", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Tracking" }).click();
  const table = page.getByRole("table", { name: "Messages" });
  await expect(table.getByRole("link").first()).toBeVisible();
  await shot(page, "20-tracking");

  await page.getByRole("combobox", { name: "Outcome" }).click();
  await page.getByRole("option", { name: "Deferred" }).click();
  await page.getByLabel("Sender").fill("lucia");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/\/admin\/tracking\?sender=lucia&status=deferred$/);
  await expect(table.getByRole("link")).toHaveCount(1);

  await table.getByRole("link").click();
  const details = page.getByRole("dialog", { name: "Message details" });
  await expect(details.getByRole("list", { name: "What happened" })).toContainText("Submitted by lucia@example.org");
  await expect(details.getByRole("list", { name: "Recipients" }).getByRole("listitem")).toHaveCount(3);
  await expect(details).toContainText("Next attempt:");
  await expect(page).toHaveURL(/trace=[0-9a-f]{32}$/);
  await shot(page, "21-tracking-details");

  // The address alone brings the search and the open trace back.
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Message details" })).toContainText("Agenda for the partner meeting");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByLabel("Sender")).toHaveValue("lucia");
  expect(errors).toEqual([]);
});

test("tracking: the TLS policy of delivery attempts", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await page.goto("./tracking?q=Signed%20deed&range=24h");
  const table = page.getByRole("table", { name: "Messages" });
  await expect(table.getByRole("link")).toHaveCount(1);
  await table.getByRole("link").click();
  const timeline = page.getByRole("dialog", { name: "Message details" }).getByRole("list", { name: "What happened" });
  await expect(timeline).toContainText("TLS policy: DANE failed.");
  await expect(timeline).toContainText("Why DANE ruled the server out");
  await expect(timeline).toContainText("the certificate matches no TLSA record");
  await timeline.getByText("TLS policy: DANE failed.").last().scrollIntoViewIfNeeded();
  await shot(page, "21b-tracking-dane-fail");

  await page.keyboard.press("Escape");
  await page.goto("./tracking?recipient=partner.example&status=delivered&direction=outbound&range=30d");
  await table.getByRole("link").first().click();
  const dane = page.getByRole("dialog", { name: "Message details" }).getByText(/^TLS policy: DANE\. The recipient's domain publishes/);
  await dane.scrollIntoViewIfNeeded();
  await expect(dane).toBeVisible();
  await shot(page, "21c-tracking-dane");
  expect(errors).toEqual([]);
});

test("logs: follow, pause and the node's note", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Logs" }).click();
  const log = page.getByRole("log", { name: "Server log" });
  await expect(log.getByRole("listitem").first()).toBeVisible();
  await expect(page.getByText(/kept only|keeps only its newest 2,000 lines, in memory/)).toBeVisible();
  const before = await log.getByRole("listitem").count();
  await expect.poll(() => log.getByRole("listitem").count(), { timeout: 15_000 }).toBeGreaterThan(before);
  await shot(page, "22-logs");

  await page.getByRole("button", { name: "Pause" }).click();
  await page.waitForTimeout(500);
  const paused = await log.getByRole("listitem").count();
  await page.waitForTimeout(4000);
  expect(await log.getByRole("listitem").count()).toBe(paused);
  await page.getByRole("button", { name: "Resume" }).click();
  await expect.poll(() => log.getByRole("listitem").count(), { timeout: 15_000 }).toBeGreaterThan(paused);
  expect(errors).toEqual([]);
});

test("a domain admin has Tracking but no Logs", async ({ page }) => {
  await signIn(page, "lucia@example.org", "demo");
  const nav = page.getByRole("navigation", { name: "Admin sections" });
  await expect(nav.getByRole("link", { name: "Tracking" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Logs" })).toHaveCount(0);
  await page.goto("./logs");
  await expect(page.getByText("Only server administrators can see the server log")).toBeVisible();
});

test("phone width, right to left: tracking and logs fit without scrolling sideways", async ({ page }) => {
  const errors = watchConsole(page);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.addInitScript((json) => localStorage.setItem("rustpost.admin.settings", json), JSON.stringify({ locale: "pseudo-x-rtl" }));
  await signIn(page);
  await page.goto("./tracking?range=7d");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const first = page.getByRole("table").getByRole("link").first();
  await expect(first).toBeVisible();
  expect(await sideways(page)).toBe(0);
  await first.scrollIntoViewIfNeeded();
  await shot(page, "23-tracking-phone-rtl");

  await page.getByRole("table").getByRole("link").nth(4).click();
  const details = page.getByRole("dialog");
  await expect(details.getByRole("list").last()).toBeVisible();
  expect(await details.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  // Addresses, hosts and SMTP replies keep their left-to-right order.
  await expect(details.locator('[dir="ltr"]').first()).toBeVisible();
  await shot(page, "24-tracking-details-phone-rtl");
  await page.keyboard.press("Escape");

  await page.goto("./logs");
  const log = page.getByRole("log");
  await expect(log.getByRole("listitem").first()).toBeVisible();
  expect(await sideways(page)).toBe(0);
  expect(await log.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await log.scrollIntoViewIfNeeded();
  await shot(page, "25-logs-phone-rtl");
  expect(errors).toEqual([]);
});
