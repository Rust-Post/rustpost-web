import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

const SCREENS = process.env.SCREENSHOT_DIR ?? path.join("test-results", "screens");
mkdirSync(SCREENS, { recursive: true });

// Wednesday 2 December 2026, 12:00 in Madrid; the sample week is 30 Nov – 6 Dec.
const NOW = new Date("2026-12-02T11:00:00Z");

test.use({ timezoneId: "Europe/Madrid", locale: "en-GB" });

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SCREENS, `calendar-${name}.png`) });
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Blocked script execution in 'about:srcdoc'")) errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

async function start(page: Page, settings: Record<string, unknown> = {}, labels = { username: "Username", password: "Password", submit: "Sign in", calendar: "Calendar" }) {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript((json) => localStorage.setItem("rustpost.settings", json), JSON.stringify({ calendarView: "week", ...settings }));
  await page.goto("/");
  await page.getByLabel(labels.username).fill("demo@rustpost.test");
  await page.getByLabel(labels.password, { exact: true }).fill("demo");
  await page.getByLabel(labels.password, { exact: true }).press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
}

async function openCalendar(page: Page, name = "Calendar") {
  await page.getByRole("button", { name, exact: true }).click();
  await expect(page.getByRole("button", { name: /^Daily standup/ }).first()).toBeVisible();
}

test("daily use by keyboard: create, move, resize, delete and switch views", async ({ page }) => {
  const errors = watchConsole(page);
  await start(page);
  await openCalendar(page);
  await expect(page.getByRole("heading", { name: /30 Nov\s–\s6 Dec 2026/ })).toBeVisible();
  await shot(page, "week-light");

  // Create: a slot, Enter, a title, Enter.
  await page.getByRole("gridcell", { name: "Wednesday 2 December, 14:00" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("gridcell", { name: "Wednesday 2 December, 14:30" })).toBeFocused();
  await page.keyboard.press("Enter");
  const quick = page.getByRole("dialog", { name: "New event" });
  await expect(quick).toBeVisible();
  await shot(page, "quick-create");
  await page.keyboard.type("Pairing session");
  await page.keyboard.press("Enter");
  const created = page.getByRole("button", { name: /^Pairing session, Wednesday 2 December, 14:30 to 15:00/ });
  await expect(created).toBeVisible();

  // Move by 15 minutes, then make it end later; the request goes after the undo window.
  await created.focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(page.getByRole("button", { name: /^Pairing session, Wednesday 2 December, 14:45 to 15:15/ })).toBeVisible();
  await expect(page.getByText("Pairing session moved", { exact: true })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Pairing session moved to Wednesday 2 December, 14:45" })).toHaveCount(1);
  await page.getByRole("button", { name: /^Pairing session/ }).focus();
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expect(page.getByRole("button", { name: /^Pairing session, Wednesday 2 December, 14:45 to 15:30/ })).toBeVisible();
  await page.waitForTimeout(5600);

  // Open, close, then delete with the Delete key.
  await page.getByRole("button", { name: /^Pairing session/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Pairing session" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^Pairing session/ })).toBeFocused();
  await page.keyboard.press("Delete");
  await expect(page.getByRole("dialog", { name: "Delete “Pairing session”?" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /^Pairing session/ })).toHaveCount(0);

  // Views.
  await page.keyboard.press("m");
  await expect(page.getByRole("grid", { name: "Month: December 2026" })).toBeVisible();
  await shot(page, "month-light");
  await page.keyboard.press("d");
  await expect(page.getByRole("grid", { name: /^Day: Wednesday,? 2 December 2026$/ })).toBeVisible();
  await shot(page, "day-light");
  await page.keyboard.press("x");
  await expect(page.getByRole("grid", { name: /^Work week/ })).toBeVisible();
  await page.keyboard.press("w");
  await expect(page.getByRole("grid", { name: /^Week/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("drag to create, move and resize in the week grid", async ({ page }) => {
  await start(page);
  await openCalendar(page);
  const cell = page.getByRole("gridcell", { name: "Thursday 3 December, 16:00" });
  const box = (await cell.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 3, { steps: 6 });
  await page.mouse.up();
  const quick = page.getByRole("dialog", { name: "New event" });
  await expect(quick.getByText("Thursday 3 December, 16:00 – 17:30")).toBeVisible();
  await page.keyboard.type("Planning poker");
  await page.keyboard.press("Enter");
  const block = page.getByRole("button", { name: /^Planning poker, Thursday 3 December, 16:00 to 17:30/ });
  await expect(block).toBeVisible();

  // Move one day later and 30 minutes earlier.
  const from = (await block.boundingBox())!;
  const next = (await page.getByRole("gridcell", { name: "Friday 4 December, 15:30" }).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(next.x + next.width / 2, next.y + 10, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByRole("button", { name: /^Planning poker, Friday 4 December, 15:30 to 17:00/ })).toBeVisible();
  await shot(page, "after-drag");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: /^Planning poker, Thursday 3 December, 16:00 to 17:30/ })).toBeVisible();
});

test("popover, editor with free/busy, recurrence choice and sharing", async ({ page }) => {
  const errors = watchConsole(page);
  await start(page);
  await openCalendar(page);
  await page.getByRole("button", { name: /^Design review: calendar sharing/ }).click();
  await expect(page.getByRole("dialog", { name: "Design review: calendar sharing" })).toBeVisible();
  await shot(page, "popover");
  await page.getByRole("dialog").getByRole("button", { name: "Edit" }).click();
  const editor = page.getByRole("dialog", { name: "Edit event" });
  await expect(editor.getByText("2 of 3 attendees are busy at this time; 1 has no information")).toBeVisible();
  await shot(page, "editor-free-busy");
  await editor.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: /^Daily standup, Friday 4 December/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("dialog", { name: "Delete a recurring event" })).toBeVisible();
  await shot(page, "recurrence-choice");
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "Options for Personal" }).click();
  await page.getByRole("menuitem", { name: "Share…" }).click();
  const share = page.getByRole("dialog", { name: "Share “Personal”" });
  await expect(share.getByText("Irene Vidal")).toBeVisible();
  await share.getByRole("combobox", { name: "Add people" }).fill("ana");
  await page.getByRole("option", { name: /Ana García/ }).click();
  await expect(share.getByText("Ana García")).toBeVisible();
  await shot(page, "share-dialog");
  await share.getByRole("button", { name: "Done" }).click();
  expect(errors).toEqual([]);
});

test("invitation banner: respond by keyboard and view in calendar", async ({ page }) => {
  await start(page);
  await page.getByRole("option", { name: /Invitation: Quarterly planning/ }).click();
  const banner = page.getByRole("region", { name: /^Invitation: Quarterly planning/ });
  await expect(banner.getByText("You have something else then: Design review: calendar sharing.")).toBeVisible();
  await shot(page, "banner-new");
  await banner.getByRole("button", { name: "Accept" }).focus();
  await page.keyboard.press("Enter");
  await expect(banner.getByText("Accepted", { exact: true })).toBeVisible();
  await banner.getByRole("button", { name: "View in calendar" }).press("Enter");
  await expect(page.getByRole("dialog", { name: "Quarterly planning with Acme Iberia" })).toBeVisible();
  await shot(page, "view-in-calendar");
});

test("dark theme", async ({ page }) => {
  await start(page, { theme: "dark" });
  await openCalendar(page);
  await shot(page, "week-dark");
  await page.keyboard.press("m");
  await expect(page.getByRole("grid", { name: "Month: December 2026" })).toBeVisible();
  await shot(page, "month-dark");
  await page.getByRole("button", { name: /^Design review: calendar sharing/ }).click();
  await shot(page, "popover-dark");
});

test("Arabic is right to left", async ({ page }) => {
  await start(page, { locale: "ar" }, { username: "اسم المستخدم", password: "كلمة المرور", submit: "تسجيل الدخول", calendar: "التقويم" });
  await openCalendar(page, "التقويم");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const headers = page.getByRole("grid", { name: /أسبوع/ }).getByRole("columnheader");
  // Columns run right to left: the first day is at the right.
  const first = (await headers.nth(1).boundingBox())!;
  const last = (await headers.nth(7).boundingBox())!;
  expect(first.x).toBeGreaterThan(last.x);
  await shot(page, "week-arabic");
  await page.keyboard.press("m");
  await shot(page, "month-arabic");
  await page.keyboard.press("w");
  await page.getByRole("button", { name: /^Design review: calendar sharing/ }).click();
  await page.getByRole("dialog").getByRole("button").first().click();
  await expect(page.getByRole("dialog").getByRole("table")).toBeVisible();
  await shot(page, "editor-arabic");
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("agenda, drawer, month, day and the editor sheet", async ({ page }) => {
    const errors = watchConsole(page);
    await start(page);
    await page.getByRole("button", { name: "Apps" }).click();
    await page.getByRole("menuitem", { name: "Calendar" }).click();
    await expect(page.getByRole("feed")).toBeVisible();
    await shot(page, "phone-agenda");
    await page.getByRole("button", { name: "Calendars and views" }).click();
    await expect(page.getByRole("navigation", { name: "Calendars" })).toBeVisible();
    await shot(page, "phone-drawer");
    await page.getByRole("button", { name: "Month", exact: true }).click();
    await expect(page.getByRole("grid", { name: "Month: December 2026" })).toBeVisible();
    await shot(page, "phone-month");
    await page.getByRole("gridcell", { name: /^Thursday 3 December/ }).click();
    await expect(page.getByRole("feed")).toBeVisible();
    await page.getByRole("button", { name: "New event" }).click();
    await expect(page.getByRole("dialog", { name: "New event" })).toBeVisible();
    await shot(page, "phone-editor");
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Apps" }).click();
    await page.getByRole("menuitem", { name: "Mail" }).click();
    await page.getByRole("option", { name: /Invitation: Team offsite planning/ }).click();
    await expect(page.getByRole("region", { name: /^Invitation: Team offsite planning/ })).toBeVisible();
    await shot(page, "phone-banner");
    expect(errors).toEqual([]);
  });
});
