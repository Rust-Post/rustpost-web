import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { checkAccessibility } from "./axe.ts";

const SCREENS = process.env.SCREENSHOT_DIR ?? path.join("test-results", "screens");
mkdirSync(SCREENS, { recursive: true });

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SCREENS, `rules-${name}.png`) });
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Blocked script execution in 'about:srcdoc'")) errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

const EN = { username: "Username", password: "Password", settings: "Settings", rules: "Rules", outOfOffice: "Out of office", more: "More rule options", asScript: "Edit as script" };
const AR = { username: "اسم المستخدم", password: "كلمة المرور", settings: "الإعدادات", rules: "القواعد", outOfOffice: "خارج المكتب", more: "خيارات أخرى للقواعد", asScript: "التحرير كنص برمجي" };

async function start(page: Page, settings: Record<string, unknown> = {}, labels = EN) {
  await page.addInitScript((json) => localStorage.setItem("rustpost.settings", json), JSON.stringify(settings));
  await page.goto("/");
  await page.getByLabel(labels.username).fill("demo@rustpost.test");
  await page.getByLabel(labels.password, { exact: true }).fill("demo");
  await page.getByLabel(labels.password, { exact: true }).press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
}

/** Presses Enter on an element, as a keyboard user does after tabbing to it. */
async function activate(page: Page, locator: ReturnType<Page["getByRole"]>) {
  await locator.focus();
  await page.keyboard.press("Enter");
}

async function openSettingsPage(page: Page, labels: typeof EN, name: string) {
  const sheet = page.getByRole("dialog", { name: labels.settings });
  if (!(await sheet.isVisible())) await activate(page, page.getByRole("button", { name: labels.settings, exact: true }).first());
  await activate(page, sheet.getByRole("button", { name, exact: true }));
  return sheet;
}

test("daily use by keyboard: create a rule, reorder it, run it, turn on out of office", async ({ page }) => {
  const errors = watchConsole(page);
  await start(page);
  const sheet = await openSettingsPage(page, EN, "Rules");
  const list = sheet.getByRole("list", { name: "Rules" });
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await shot(page, "list");
  await checkAccessibility(page, "the Rules page");

  // New rule: From contains billing@, move to Receipts, mark as read.
  await activate(page, sheet.getByRole("button", { name: "New rule" }));
  const editor = page.getByRole("dialog", { name: "New rule" });
  await expect(editor).toBeVisible();
  await editor.getByRole("textbox", { name: "Value" }).focus();
  await page.keyboard.type("billing@");
  await activate(page, editor.getByRole("button", { name: "Choose a folder…" }));
  const picker = page.getByRole("dialog", { name: "Choose a folder" });
  await page.keyboard.type("Receipts");
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await expect(editor.getByRole("button", { name: "Receipts" })).toBeVisible();
  await activate(page, editor.getByRole("button", { name: "Add action" }));
  await expect(editor.getByRole("combobox", { name: "Action" }).nth(1)).toHaveText("Mark as read");
  await shot(page, "editor");
  await checkAccessibility(page, "the rule editor");
  await page.keyboard.press("Control+Enter");
  await expect(editor).toBeHidden();
  const created = list.getByRole("listitem", { name: /^From billing@: From contains .billing@. · Move to .Receipts., Mark as read, on, position 4 of 4$/ });
  await expect(created).toBeVisible();

  // Reorder: Alt+Arrow up twice, announced.
  await created.focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(list.getByRole("listitem", { name: /position 3 of 4$/ }).filter({ hasText: "From billing@" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "From billing@ moved to position 3 of 4" })).toHaveCount(1);
  await page.keyboard.press("Alt+ArrowUp");
  await expect(list.getByRole("listitem", { name: /^From billing@.*position 2 of 4$/ })).toBeFocused();

  // Space turns it off and on again.
  await page.keyboard.press(" ");
  await expect(list.getByRole("listitem", { name: /^From billing@.*, off, position 2 of 4$/ })).toBeVisible();
  await page.keyboard.press(" ");
  await expect(list.getByRole("listitem", { name: /^From billing@.*, on, position 2 of 4$/ })).toBeVisible();

  // Run it on the Inbox from its menu (Shift+F10).
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Run on a folder…" }).press("Enter");
  const run = page.getByRole("dialog", { name: "Run “From billing@” on a folder" });
  await expect(run.getByText("Messages that match: Move to ⁨Receipts⁩, Mark as read.")).toBeVisible();
  await checkAccessibility(page, "the run dialog");
  await activate(page, run.getByRole("button", { name: "Run", exact: true }));
  await expect(run.getByText(/checked, \d+ matched/)).toBeVisible();
  await shot(page, "run-progress");
  await page.keyboard.press("Escape");
  await expect(page.getByText(/^Rule “From billing@” finished: \d+ messages$/)).toBeVisible({ timeout: 15_000 });

  // Out of office.
  await openSettingsPage(page, EN, "Out of office");
  const enable = sheet.getByRole("switch", { name: "Send automatic replies" });
  await enable.focus();
  await page.keyboard.press(" ");
  await sheet.getByRole("textbox", { name: "Subject" }).focus();
  await page.keyboard.type("Away this week");
  await sheet.getByRole("textbox", { name: "Message" }).focus();
  await page.keyboard.type("I am at the offsite and will answer next Monday.");
  await shot(page, "out-of-office");
  await checkAccessibility(page, "the out-of-office page");
  await activate(page, sheet.getByRole("button", { name: "Save" }));
  await expect(page.getByText("Automatic replies saved and turned on")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  const bar = page.getByRole("region", { name: "Automatic replies" });
  await expect(bar.getByText("Automatic replies are on")).toBeVisible();
  await shot(page, "mail-bar");
  await activate(page, bar.getByRole("button", { name: "Turn off" }));
  await expect(bar).toBeHidden();
  expect(errors).toEqual([]);
});

test("raw editor with diagnostics, and the scripts dialog", async ({ page }) => {
  const errors = watchConsole(page);
  await start(page);
  const sheet = await openSettingsPage(page, EN, "Rules");
  await activate(page, sheet.getByRole("button", { name: "More rule options" }));
  await page.getByRole("menuitem", { name: "Edit as script" }).press("Enter");
  const editor = sheet.getByRole("textbox", { name: /^Script/ });
  await expect(editor).toHaveValue(/rustpost-rules v1/);
  await editor.focus();
  await editor.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(element.value.length, element.value.length));
  await page.keyboard.type("\nfilein \"Receipts\";\n");
  await activate(page, sheet.getByRole("button", { name: "Check" }));
  const problem = sheet.getByRole("button", { name: /Unknown command “filein”/ });
  await expect(problem).toBeVisible();
  await shot(page, "raw-editor");
  await checkAccessibility(page, "the script editor");
  await activate(page, problem);
  await expect(editor).toBeFocused();
  // Escape leaves the field without closing the settings.
  await page.keyboard.press("Escape");
  await expect(sheet.getByRole("button", { name: "Check" })).toBeFocused();

  await activate(page, sheet.getByRole("button", { name: "More rule options" }));
  await page.getByRole("menuitem", { name: "Scripts" }).press("Enter");
  const scripts = page.getByRole("dialog", { name: "Scripts" });
  await expect(scripts.getByRole("radio", { name: "Make rustpost-rules active" })).toBeChecked();
  await shot(page, "scripts");
  await checkAccessibility(page, "the scripts dialog");
  expect(errors).toEqual([]);
});

test("create a rule from a message", async ({ page }) => {
  await start(page);
  await page.getByRole("option", { name: /Issue 612/ }).click();
  await page.getByRole("button", { name: "Create rule…" }).click();
  const dialog = page.getByRole("dialog", { name: "Create rule" });
  await expect(dialog.getByRole("checkbox", { name: "Mailing list weekly.rustweekly.example" })).toBeChecked();
  await shot(page, "create-from-message");
  await checkAccessibility(page, "the create-rule dialog");
  await dialog.getByRole("button", { name: "More options" }).click();
  await expect(page.getByRole("dialog", { name: "New rule" }).getByRole("textbox", { name: "Value" })).toHaveValue("weekly.rustweekly.example");
});

test("Arabic is right to left", async ({ page }) => {
  const errors = watchConsole(page);
  await start(page, { locale: "ar" }, AR);
  const sheet = await openSettingsPage(page, AR, AR.rules);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const list = sheet.getByRole("list", { name: AR.rules });
  await expect(list.getByRole("listitem")).toHaveCount(3);
  // The navigation sits at the inline start: on the right.
  const nav = (await sheet.getByRole("navigation").boundingBox())!;
  const page0 = (await list.boundingBox())!;
  expect(nav.x).toBeGreaterThan(page0.x);
  await shot(page, "list-arabic");
  await checkAccessibility(page, "the Rules page in Arabic");
  await list.getByRole("listitem").first().focus();
  await page.keyboard.press("Enter");
  const editor = page.getByRole("dialog").last();
  await expect(editor.getByRole("textbox").first()).toHaveValue("Newsletters");
  await shot(page, "editor-arabic");
  await checkAccessibility(page, "the rule editor in Arabic");
  await page.keyboard.press("Escape");
  await activate(page, sheet.getByRole("button", { name: AR.more }));
  await page.getByRole("menuitem", { name: AR.asScript }).press("Enter");
  const raw = sheet.locator("textarea");
  await expect(raw).toHaveValue(/rustpost-rules v1/);
  await expect(raw).toHaveAttribute("dir", "ltr");
  await shot(page, "raw-editor-arabic");
  await openSettingsPage(page, AR, AR.outOfOffice);
  await expect(sheet.getByRole("switch")).toBeVisible();
  await shot(page, "out-of-office-arabic");
  await checkAccessibility(page, "the out-of-office page in Arabic");
  expect(errors).toEqual([]);
});

test("the pseudo-locale shows every new text through the catalog", async ({ page }) => {
  const errors = watchConsole(page);
  await page.addInitScript(() => localStorage.setItem("rustpost.settings", JSON.stringify({ locale: "pseudo" })));
  await page.goto("/");
  await page.locator("input").first().fill("demo@rustpost.test");
  await page.locator("input[type=password]").fill("demo");
  await page.locator("input[type=password]").press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.locator("header button").filter({ has: page.locator("[data-testid=SettingsOutlinedIcon]") }).click();
  const sheet = page.getByRole("dialog");
  await sheet.locator("nav [role=button]", { has: page.locator("[data-testid=RuleOutlinedIcon]") }).click();
  await expect(sheet.locator("ul[role=list] > li")).toHaveCount(3);
  // No plain English sentence of the page is left untranslated.
  for (const english of ["Rules run on the server when mail arrives, also when the webmail is closed.", "New rule", "Stops"]) {
    await expect(sheet.getByText(english, { exact: true })).toHaveCount(0);
  }
  await shot(page, "list-pseudo");
  expect(errors).toEqual([]);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("drill-in settings, the rule list, editor, script editor and out of office", async ({ page }) => {
    const errors = watchConsole(page);
    await start(page);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Settings" });
    await expect(sheet.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
    await shot(page, "phone-settings");
    await sheet.getByRole("button", { name: "Rules" }).click();
    await expect(sheet.getByRole("button", { name: "All settings" })).toBeVisible();
    const list = sheet.getByRole("list", { name: "Rules" });
    await expect(list.getByRole("listitem")).toHaveCount(3);
    // No drag on phones: Move up and down are in the menu.
    await expect(list.getByRole("img", { name: /^Reorder rule/ })).toHaveCount(0);
    await shot(page, "phone-list");
    await list.getByRole("button", { name: "Options for rule Forge notifications" }).click();
    await page.getByRole("menuitem", { name: "Move up" }).click();
    await expect(list.getByRole("listitem").first()).toHaveAccessibleName(/^Forge notifications/);
    await list.getByRole("listitem").first().dblclick();
    const editor = page.getByRole("dialog", { name: "Edit rule" });
    await expect(editor).toBeVisible();
    const box = (await editor.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(389);
    await shot(page, "phone-editor");
    await editor.getByRole("button", { name: "Cancel" }).click();
    await sheet.getByRole("button", { name: "More rule options" }).click();
    await page.getByRole("menuitem", { name: "Edit as script" }).click();
    await expect(sheet.locator("textarea")).toHaveValue(/rustpost-rules v1/);
    await shot(page, "phone-raw-editor");
    await sheet.getByRole("button", { name: "All settings" }).click();
    await sheet.getByRole("button", { name: "Out of office" }).click();
    await expect(sheet.getByRole("switch", { name: "Send automatic replies" })).toBeVisible();
    await shot(page, "phone-out-of-office");
    expect(errors).toEqual([]);
  });

  test("Create rule… is in the reading pane's More menu", async ({ page }) => {
    await start(page);
    await page.getByRole("option", { name: /Issue 612/ }).click();
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Create rule…" }).click();
    await expect(page.getByRole("dialog", { name: "Create rule" })).toBeVisible();
    await shot(page, "phone-create-from-message");
  });
});
