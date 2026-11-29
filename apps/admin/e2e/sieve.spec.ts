import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { buildUsers } from "../src/mock/data.ts";
import { axeUnavailable, checkAccessibility } from "./axe.ts";

const SCREENS = process.env.SCREENSHOT_DIR ?? path.join("test-results", "screens");
mkdirSync(SCREENS, { recursive: true });

async function shot(page: Page, name: string, fullPage = true) {
  await page.waitForTimeout(400); // let transitions settle
  await page.screenshot({ path: path.join(SCREENS, `${name}.png`), fullPage });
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

async function signIn(page: Page, locale = "en", as = "admin@rustpost.test") {
  await page.addInitScript((json) => localStorage.setItem("rustpost.admin.settings", json), JSON.stringify({ locale }));
  // The mock keeps the session in sessionStorage.
  await page.addInitScript((address) => sessionStorage.setItem("rustpost.mock.admin.session", address), as);
}

/** How far the page scrolls sideways: 0 when everything fits. */
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Opens a sample user's page (the mock's ids are fixed). */
async function openUser(page: Page, address: string) {
  const id = buildUsers(Date.now()).find((user) => user.address === address)!.id;
  await page.goto(`./users/${id}`);
  await expect(page.locator("section", { hasText: address === "bruno@example.org" ? "roundcube" : "rustpost-rules" })).toBeVisible();
}

/** The "Mail filters" card, found by its content so that it works in every language. */
const card = (page: Page) => page.locator("section").filter({ has: page.locator('[dir="ltr"]', { hasText: /^(roundcube|rustpost-rules)$/ }) }).last();

test("mail filters: change the server settings by keyboard only", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await page.goto("./mail-filters");
  await expect(page.getByRole("heading", { name: "Mail filters", level: 1 })).toBeVisible();
  await expect(page.getByText("0.0.0.0:4190")).toBeVisible();
  await shot(page, "sieve-01-settings");

  // Tab to the first switch, turn automatic replies off with Space.
  const replies = page.getByRole("switch", { name: "Allow automatic replies (out of office)" });
  await replies.focus();
  await page.keyboard.press("Space");
  await expect(replies).not.toBeChecked();

  // The forwarding policy: open with the keyboard and pick with the arrows.
  const policy = page.getByRole("combobox", { name: "Filters may forward to" });
  await policy.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("option", { name: "Any address" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(policy).toHaveText("Only addresses on this server");

  // A number out of range is caught, and focus goes to it.
  const daily = page.getByLabel("Copies per user per day");
  await daily.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("99999");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Enter a whole number from 0 to 10000.")).toBeVisible();
  await expect(daily).toBeFocused();
  await shot(page, "sieve-02-settings-error");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("200");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Mail filter settings saved. Every server uses them within a minute.")).toBeVisible();
  await expect(replies).not.toBeChecked();
  await expect(daily).toHaveValue("200");
  await checkAccessibility(page, "the Mail filters page");
  expect(errors).toEqual([]);
});

test("mail filters: domain overrides, view a script, pause and resume", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await page.goto("./domains/example.org");
  const domain = page.getByRole("region", { name: "Mail filters" });
  await expect(domain.getByRole("combobox", { name: "Filters may forward to" })).toHaveText("Only addresses on this server");
  await domain.scrollIntoViewIfNeeded();
  await shot(page, "sieve-03-domain", false);
  await domain.getByRole("checkbox", { name: /^Use server default/ }).press("Space");
  await domain.getByLabel("Copies per user per day").fill("25");
  await domain.getByRole("button", { name: "Save mail filter settings" }).press("Enter");
  await expect(page.getByText("Mail filter settings of example.org saved.")).toBeVisible();

  await openUser(page, "bruno@example.org");
  const filters = card(page);
  await expect(filters.getByText("Written by hand")).toBeVisible();
  await expect(filters.getByText(/^The script failed on 3 messages/)).toBeVisible();
  await filters.scrollIntoViewIfNeeded();
  await shot(page, "sieve-04-user-hand-written", false);

  await filters.getByRole("button", { name: "View script" }).press("Enter");
  const script = page.getByRole("dialog", { name: "Script roundcube" });
  await expect(script.getByLabel("Content of roundcube")).toHaveAttribute("dir", "ltr");
  await expect(script.getByLabel("Content of roundcube")).toContainText('fileinto "Lists/${list}";');
  await shot(page, "sieve-05-view-script", false);
  await checkAccessibility(page, "the script dialog");
  await page.keyboard.press("Escape");
  await expect(script).toBeHidden();

  await filters.getByRole("button", { name: "Pause filters" }).press("Enter");
  const pause = page.getByRole("dialog", { name: "Pause the filters of bruno@example.org?" });
  await expect(pause.getByLabel("Reason, shown to the user")).toBeFocused();
  await page.keyboard.type("A forwarding loop with an outside address");
  await shot(page, "sieve-06-pause", false);
  await page.keyboard.press("Enter");
  await expect(page.getByText("Filters of bruno@example.org paused. Mail goes to the inbox until you resume them.")).toBeVisible();
  await expect(filters.getByText("A forwarding loop with an outside address")).toBeVisible();
  await shot(page, "sieve-07-paused", false);
  await filters.getByRole("button", { name: "Resume filters" }).press("Enter");
  await expect(page.getByText("Filters of bruno@example.org run again.")).toBeVisible();
  await expect(filters.getByRole("button", { name: "Pause filters" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("mail filters: a trace with filter events", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await page.goto("./tracking?q=Invoice%202026-1204");
  const table = page.getByRole("table", { name: "Messages" });
  await expect(table.getByRole("link")).toHaveCount(1);
  await table.getByRole("link").press("Enter");
  const steps = page.getByRole("dialog", { name: "Message details" }).getByRole("list", { name: "What happened" });
  await expect(steps).toContainText("forwarded a copy to accounting@acme.example");
  await expect(steps).toContainText("Sent the out-of-office reply of kenji@acme.example");
  await steps.locator('[data-kind="autoreply"]').scrollIntoViewIfNeeded();
  await shot(page, "sieve-08-trace-forward", false);
  await page.keyboard.press("Escape");

  await page.goto("./tracking?status=discarded");
  await expect(table.getByRole("link")).toHaveCount(1);
  await table.getByRole("link").click();
  await expect(page.getByRole("dialog", { name: "Message details" })).toContainText("discarded the message");
  await steps.locator('[data-kind="autoreply"]').scrollIntoViewIfNeeded();
  await shot(page, "sieve-09-trace-discarded", false);
  expect(errors).toEqual([]);
});

test("mail filters: right to left", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page, "pseudo-x-rtl");
  await page.goto("./mail-filters");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  // The listener stays left to right inside the right-to-left text.
  await expect(page.getByText("0.0.0.0:4190")).toHaveAttribute("dir", "ltr");
  const navBox = (await page.getByRole("navigation").first().boundingBox())!;
  const mainBox = (await page.locator("main").boundingBox())!;
  expect(navBox.x).toBeGreaterThan(mainBox.x);
  await shot(page, "sieve-10-settings-rtl");
  await openUser(page, "bruno@example.org");
  await card(page).scrollIntoViewIfNeeded();
  await shot(page, "sieve-11-user-rtl", false);
  await card(page).getByRole("button").first().click();
  await expect(page.getByRole("dialog").locator("pre")).toHaveAttribute("dir", "ltr");
  await shot(page, "sieve-12-view-script-rtl", false);
  await checkAccessibility(page, "the script dialog right to left");
  expect(errors).toEqual([]);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("mail filters fit a phone without sideways scrolling", async ({ page }) => {
    const errors = watchConsole(page);
    await signIn(page);
    await page.goto("./mail-filters");
    await expect(page.getByRole("heading", { name: "Mail filters", level: 1 })).toBeVisible();
    expect(await sideways(page)).toBeLessThanOrEqual(1);
    await shot(page, "sieve-13-settings-phone");
    await page.goto("./domains/example.org");
    await expect(page.getByRole("region", { name: "Mail filters" }).getByRole("combobox", { name: "Filters may forward to" })).toBeVisible();
    expect(await sideways(page)).toBeLessThanOrEqual(1);
    await openUser(page, "kenji@acme.example");
    await expect(card(page).getByText("Created with the webmail rules")).toBeVisible();
    expect(await sideways(page)).toBeLessThanOrEqual(1);
    await card(page).scrollIntoViewIfNeeded();
    await shot(page, "sieve-14-user-phone", false);
    await card(page).getByRole("button", { name: "View script" }).click();
    await expect(page.getByRole("dialog", { name: "Script rustpost-rules" })).toBeVisible();
    await shot(page, "sieve-15-view-script-phone", false);
    expect(errors).toEqual([]);
  });
});

test("axe on the mail filter pages", async ({ page }) => {
  const reason = await axeUnavailable();
  test.skip(reason !== null, reason ?? "");
  await signIn(page);
  for (const [where, ready] of [
    ["./mail-filters", "Allow automatic replies (out of office)"],
    ["./domains/example.org", "Save mail filter settings"],
  ] as const) {
    await page.goto(where);
    await expect(page.getByText(ready).first()).toBeVisible();
    await checkAccessibility(page, where);
  }
});
