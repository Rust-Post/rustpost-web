import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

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

async function signIn(page: Page, locale: string) {
  await page.addInitScript((json) => localStorage.setItem("rustpost.admin.settings", json), JSON.stringify({ locale }));
  // The mock keeps the session in sessionStorage, so sign in once.
  await page.addInitScript(() => sessionStorage.setItem("rustpost.mock.admin.session", "admin@rustpost.test"));
  await page.goto("./antispam");
}

/** The page's main area must not need sideways scrolling. */
async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.locator("main").evaluate((main) => main.scrollWidth - main.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  const body = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(body).toBeLessThanOrEqual(1);
}

test("antispam: test a blocklist and look an address up", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page, "en");
  await expect(page.getByRole("heading", { name: "Antispam", level: 1 })).toBeVisible();
  await expect(page.getByLabel("Deliver to Junk at a score of")).toHaveValue("5");
  await shot(page, "antispam-01-general");

  await page.getByRole("tab", { name: "Blocklists (RBL)" }).click();
  const zen = page.getByRole("list", { name: "Blocklists" }).getByRole("listitem").filter({ hasText: "Spamhaus ZEN" }).first();
  await expect(zen.getByText("Refuses this server")).toBeVisible();
  await zen.getByRole("button", { name: "Test Spamhaus ZEN" }).click();
  await expect(zen.getByRole("status")).toContainText("it came through a public DNS resolver");
  await page.getByLabel("IP address, domain or e-mail address").fill("198.51.100.66");
  await page.getByLabel("IP address, domain or e-mail address").press("Enter");
  await expect(page.getByRole("list", { name: "Lookup results" })).toContainText("Query refused");
  await shot(page, "antispam-02-blocklists");

  await page.getByRole("tab", { name: "Allowed and blocked senders" }).click();
  await expect(page.getByRole("table", { name: "Allowed senders" })).toContainText("partner.example");
  await shot(page, "antispam-03-senders");
  expect(errors).toEqual([]);
});

// English, and the test-only right-to-left pseudo-locale.
for (const locale of ["en", "pseudo-x-rtl"]) {
  test(`antispam fits a phone, ${locale}`, async ({ page }) => {
    const errors = watchConsole(page);
    await page.setViewportSize({ width: 360, height: 740 });
    await signIn(page, locale);
    await expect(page.locator("html")).toHaveAttribute("dir", locale === "en" ? "ltr" : "rtl");
    await expect(page.getByRole("table")).toBeVisible();
    await expectNoSidewaysScroll(page);
    await shot(page, `antispam-phone-${locale}-general`);

    await page.getByRole("tab").nth(1).click();
    await expect(page.getByRole("list").first()).toBeVisible();
    await page.getByRole("list").first().getByRole("listitem").first().getByRole("button").first().click();
    await expect(page.getByRole("status").first()).toBeVisible();
    await expectNoSidewaysScroll(page);
    await shot(page, `antispam-phone-${locale}-blocklists`);

    await page.getByRole("tab").nth(2).click();
    await expect(page.getByRole("table").first()).toBeVisible();
    await expectNoSidewaysScroll(page);
    await shot(page, `antispam-phone-${locale}-senders`);
    // The "add" dialog also has to fit.
    await page.getByRole("main").getByRole("button").first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await shot(page, `antispam-phone-${locale}-dialog`);
    expect(errors).toEqual([]);
  });
}
