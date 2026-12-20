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

async function signIn(page: Page, where: string, locale = "en", account = "admin@rustpost.test") {
  await page.addInitScript((json) => localStorage.setItem("rustpost.admin.settings", json), JSON.stringify({ locale }));
  // The mock keeps the session in sessionStorage, so sign in once.
  await page.addInitScript((user) => sessionStorage.setItem("rustpost.mock.admin.session", user), account);
  await page.goto(where);
}

/** The page's main area must not need sideways scrolling. */
async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.locator("main").evaluate((main) => main.scrollWidth - main.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

const saveBar = (page: Page) => page.getByRole("region", { name: "Unsaved content filter settings" });

test("content filter: change settings in two sections and save them together", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page, "./antispam/content");
  await expect(page.getByRole("heading", { name: "Antispam", level: 1 })).toBeVisible();
  await page.getByRole("switch", { name: "Observe only" }).check();
  await page.getByLabel("Hold in quarantine at a score of").fill("9");
  await shot(page, "content-filter-01-general");

  await page.getByRole("tab", { name: "Rules" }).click();
  const rules = page.getByRole("table", { name: "Rules" });
  await page.getByLabel("Search rules").fill("password");
  const weight = rules.getByRole("textbox", { name: "Weight of HTML_PASSWORD_FIELD" });
  await weight.fill("4");
  await expect(rules.getByText("Customized")).toBeVisible();
  await shot(page, "content-filter-02-rules");
  await expect(saveBar(page)).toContainText("3 unsaved changes");
  await saveBar(page).getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/Content filter settings saved/)).toBeVisible();
  await expect(saveBar(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("content filter: test a message and read the breakdown", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page, "./antispam/test");
  await expect(page.getByText(/nothing is delivered, nothing is learned/)).toBeVisible();
  await page
    .getByLabel("Raw message")
    .fill('From: "PayPal" <billing@paypa1-secure.example>\nSubject: Your account is limited\nContent-Type: text/html\n\n<a href="https://paypa1-secure.example/login">https://www.paypal.com/</a> Confirm your password urgently.');
  await page.getByLabel("Recipients on this server").fill("lucia@example.org");
  await page.getByRole("switch", { name: "Compare with Rspamd" }).check();
  await page.getByRole("button", { name: "Analyze" }).click();
  const analysis = page.getByRole("region", { name: "Analysis" });
  await expect(analysis.getByRole("table", { name: "Signals", exact: true })).toContainText("URL_LOOKALIKE");
  await expect(analysis.getByRole("region", { name: "Decision for lucia@example.org" })).toContainText("Rspamd, for comparison only");
  await shot(page, "content-filter-03-test");
  expect(errors).toEqual([]);
});

test("content filter: learn from a file and follow the job", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page, "./antispam/training");
  const jobs = page.getByRole("list", { name: "Training jobs" });
  await expect(jobs.getByRole("listitem")).toHaveCount(1);
  await page.locator('input[type="file"]').setInputFiles({ name: "junk.mbox", mimeType: "application/mbox", buffer: Buffer.from("From a@b\nSubject: winner\n\nwinner\n") });
  await page.getByRole("button", { name: "Learn from the file" }).click();
  await expect(jobs.getByRole("listitem")).toHaveCount(2);
  await expect(jobs.getByRole("listitem").first()).toContainText("Done", { timeout: 30_000 });
  await shot(page, "content-filter-04-training");
  expect(errors).toEqual([]);
});

test("local models: see their state and classify a message", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page, "./antispam/classify");
  await expect(page.getByRole("table", { name: "Models on this server" })).toContainText("Phishing and scam detector");
  await page.getByLabel("Message to classify").fill("Subject: Your flight booking\n\nInvoice attached");
  await page.getByRole("button", { name: "Classify" }).click();
  await expect(page.getByRole("region", { name: "Classification" })).toContainText("rp-travel");
  await shot(page, "content-filter-06-local-models");
  expect(errors).toEqual([]);
});

test("quarantine: a domain admin releases a held message", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page, "./quarantine", "en", "lucia@example.org");
  const table = page.getByRole("table", { name: "Held messages" });
  await expect(table.getByRole("row")).toHaveCount(2);
  await shot(page, "content-filter-05-quarantine");
  await table.getByRole("button", { name: /^Release/ }).click();
  const dialog = page.getByRole("dialog", { name: "Release this message?" });
  await dialog.getByRole("button", { name: "Release" }).click();
  await expect(page.getByText(/Released to the inbox of/)).toBeVisible();
  await expect(page.getByText("Nothing is held")).toBeVisible();
  expect(errors).toEqual([]);
});

// English, and the test-only right-to-left pseudo-locale.
for (const locale of ["en", "pseudo-x-rtl"]) {
  test(`content filter fits a phone, ${locale}`, async ({ page }) => {
    const errors = watchConsole(page);
    await page.setViewportSize({ width: 360, height: 740 });
    for (const section of ["content", "rules", "rspamd", "classify", "test"]) {
      await signIn(page, `./antispam/${section}`, locale);
      await expect(page.locator("html")).toHaveAttribute("dir", locale === "en" ? "ltr" : "rtl");
      await expect(page.getByRole("tabpanel").or(page.locator("main section").first())).toBeVisible();
      await expectNoSidewaysScroll(page);
      await shot(page, `content-filter-phone-${locale}-${section}`);
    }
    expect(errors).toEqual([]);
  });
}
