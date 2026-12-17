import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * Many files in a composer that is short: the list of files must never be drawn
 * over the fields, the formatting toolbar or the body, and the title and Send
 * must stay in view. Measured in a real browser, where flexbox and grid decide.
 */

const composer = (page: Page) => page.locator("[data-composer]").last();

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("Username").fill("demo@rustpost.test");
  await page.getByLabel("Password", { exact: true }).fill("demo");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("listbox")).toBeVisible();
}

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  expect(found, String(locator)).not.toBeNull();
  return found!;
}

const cases = [
  { name: "docked, Cc and Bcc open, an error shown", width: 1366, height: 650, maximize: false, cc: true },
  { name: "maximized", width: 1280, height: 620, maximize: true, cc: false },
  { name: "full screen, a phone on its side", width: 740, height: 360, maximize: false, cc: false },
  { name: "full screen, a phone", width: 390, height: 844, maximize: false, cc: true },
];

for (const layout of cases) {
  test(`thirty files keep their place: ${layout.name}`, async ({ page }) => {
    await page.setViewportSize({ width: layout.width, height: layout.height });
    // The dev server keeps uploaded bytes for downloads in one store for every test, keyed by account and blob:
    // thirty uploads of the demo account would take blob ids other tests count on being absent. Nothing here downloads them.
    await page.route("**/__mock/blobs/**", (route) => route.fulfill({ status: 204 }));
    await signIn(page);
    await page.getByRole("button", { name: "New message" }).first().click();
    if (layout.maximize) await composer(page).getByRole("button", { name: "Maximize" }).click();
    const root = composer(page);
    if (layout.cc) {
      await root.getByRole("button", { name: "Cc", exact: true }).click();
      await root.getByRole("button", { name: "Bcc", exact: true }).click();
    }
    await root.getByTestId("compose-file-input").setInputFiles(
      Array.from({ length: 30 }, (_, index) => ({ name: `file-${index}.pdf`, mimeType: "application/pdf", buffer: Buffer.from("x") })),
    );
    const list = root.getByRole("list", { name: "Attachments" });
    await expect(list.getByRole("listitem")).toHaveCount(30);
    // Sending without a recipient puts an error over the footer too.
    await root.getByRole("button", { name: "Send", exact: true }).click();
    await expect(root.getByText("Add at least one recipient.")).toBeVisible();

    const frame = await box(root);
    const subject = await box(root.getByRole("textbox", { name: "Subject" }));
    const toolbar = await box(root.getByRole("toolbar", { name: "Formatting" }));
    const body = await box(root.getByRole("textbox", { name: "Message body" }));
    const files = await box(list);
    const send = await box(root.getByRole("button", { name: "Send", exact: true }));
    const viewport = { top: Math.max(0, frame.y), bottom: Math.min(layout.height, frame.y + frame.height) };

    // Nothing is drawn over anything: each one starts below the one before it ends.
    expect(toolbar.y).toBeGreaterThanOrEqual(subject.y + subject.height - 1);
    expect(files.y).toBeGreaterThanOrEqual(toolbar.y + toolbar.height - 1);
    expect(files.y).toBeGreaterThanOrEqual(body.y + Math.min(body.height, 20) - 1);
    // The list keeps at least one row, the body a line or two.
    expect(files.height).toBeGreaterThanOrEqual(48);
    expect(files.height).toBeLessThanOrEqual(130);
    // Send is in view, whole.
    expect(send.y).toBeGreaterThanOrEqual(viewport.top);
    expect(send.y + send.height).toBeLessThanOrEqual(viewport.bottom + 1);
    // So is the title row: the composer does not scroll it away.
    const title = await box(root.getByRole("button", { name: /Close|Discard/ }).first());
    expect(title.y).toBeGreaterThanOrEqual(viewport.top - 1);
  });
}
