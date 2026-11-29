import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

const SCREENS = process.env.SCREENSHOT_DIR ?? path.join("test-results", "screens");
mkdirSync(SCREENS, { recursive: true });

test.use({ timezoneId: "Europe/Madrid", locale: "en-GB" });

const AR = { username: "اسم المستخدم", password: "كلمة المرور", people: "الأشخاص", mail: "البريد", newContact: "جهة اتصال جديدة", to: "إلى" };

async function shot(page: Page, name: string) {
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SCREENS, `people-${name}.png`) });
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Blocked script execution in 'about:srcdoc'")) errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

async function start(page: Page, settings: Record<string, unknown> = {}, labels = { username: "Username", password: "Password" }) {
  await page.addInitScript((json) => localStorage.setItem("rustpost.settings", json), JSON.stringify(settings));
  await page.goto("/");
  await page.getByLabel(labels.username).fill("demo@rustpost.test");
  await page.getByLabel(labels.password, { exact: true }).fill("demo");
  await page.getByLabel(labels.password, { exact: true }).press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
}

/** Opens People from the rail by keyboard. */
async function openPeople(page: Page, name = "People") {
  await page.getByRole("button", { name, exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tree")).toBeVisible();
  await expect(page.getByRole("listbox").getByRole("option").first()).toBeVisible();
}

test("daily use by keyboard: find, edit, group, email the group, add a sender", async ({ page }) => {
  const errors = watchConsole(page);
  await start(page);
  await openPeople(page);
  await expect(page.getByRole("navigation", { name: "Jump to letter" })).toBeVisible();
  await shot(page, "list-ltr");

  // Find: "/" goes to the search box; Enter goes to the first result.
  await page.keyboard.press("/");
  await page.keyboard.type("bo lind");
  await page.keyboard.press("Enter");
  const list = page.getByRole("listbox", { name: "Contacts in All contacts" });
  await expect(list).toBeFocused();
  const detail = page.getByRole("article", { name: "Bo Lind" });
  await expect(detail).toBeVisible();
  await shot(page, "detail-ltr");

  // Edit: e, a field, Enter saves.
  await page.keyboard.press("e");
  const editor = page.getByRole("dialog", { name: "Edit contact" });
  await expect(editor.getByLabel("First name")).toBeFocused();
  await shot(page, "editor-ltr");
  await editor.getByLabel("Job title").fill("Creative director");
  await editor.getByLabel("Job title").press("Enter");
  await expect(editor).toHaveCount(0);
  await expect(detail.getByText("Creative director")).toBeVisible();

  // Group: x selects, g makes a group of the selection.
  await list.focus();
  await page.keyboard.press("x");
  await expect(page.getByRole("status").filter({ hasText: "1 selected" })).toBeVisible();
  await page.keyboard.press("g");
  const named = page.getByRole("dialog", { name: "New group" });
  await expect(named).toBeVisible();
  await page.keyboard.type("Design friends");
  await page.keyboard.press("Enter");
  await expect(named).toHaveCount(0);
  const group = page.getByRole("article", { name: "Design friends" });
  await expect(group.getByRole("heading", { name: "1 member" })).toBeVisible();
  await shot(page, "group-ltr");

  // Email the group: a composer in Mail with its members.
  await group.getByRole("button", { name: "Email group" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Bo Lind <bo.lind@example.net>")).toBeVisible();
  await expect(page.getByRole("button", { name: "Mail", exact: true })).toHaveAttribute("aria-current", "page");

  // Add a sender to contacts from the reading pane.
  await page.getByRole("option", { name: /Q3 report: numbers for the board/ }).click();
  const chip = page.getByRole("button", { name: "Priya Natarajan <priya.n@quillfern-labs.example>" });
  await chip.focus();
  await page.keyboard.press("Enter");
  const popover = page.getByRole("dialog", { name: "Priya Natarajan" });
  await popover.getByRole("menuitem", { name: "Add to contacts" }).press("Enter");
  await expect(popover.getByLabel("First name")).toHaveValue("Priya");
  await shot(page, "add-to-contacts-ltr");
  await popover.getByLabel("First name").press("Enter");
  await expect(popover).toHaveCount(0);
  await expect(chip).toBeFocused();
  // Now a contact: the popover offers to open it.
  await page.keyboard.press("Enter");
  await expect(popover.getByRole("menuitem", { name: "Open contact" })).toBeVisible();
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});

test("compose suggestions show their source and expand groups", async ({ page }) => {
  const errors = watchConsole(page);
  await start(page);
  await page.keyboard.press("n");
  const to = page.getByRole("combobox", { name: "To" });
  await to.fill("ana");
  await expect(page.getByRole("option", { name: /anabel@else\.net/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /Analytics team/ })).toBeVisible();
  await shot(page, "compose-suggestions-ltr");
  await page.getByRole("option", { name: /Analytics team/ }).click();
  await expect(page.getByLabel("Bo Lind <bo.lind@example.net>")).toBeVisible();
  expect(errors).toEqual([]);
});

test("the jump bar scrolls the directory to a letter and focuses its first entry", async ({ page }) => {
  await start(page);
  await openPeople(page);
  await page.getByRole("treeitem", { name: /^Directory/ }).click();
  const list = page.getByRole("listbox", { name: "Contacts in Directory" });
  await expect(list.getByRole("option").first()).toBeVisible();
  const jump = page.getByRole("navigation", { name: "Jump to letter" });
  await jump.getByRole("button").nth(8).click();
  await expect(list).toBeFocused();
  const active = await list.getAttribute("aria-activedescendant");
  expect(active).toBeTruthy();
  await expect(page.locator(`[id="${active}"]`)).toBeVisible();
  await shot(page, "directory-jump-ltr");
});

test("dark theme", async ({ page }) => {
  await start(page, { theme: "dark" });
  await openPeople(page);
  await shot(page, "list-dark");
});

test("Arabic is right to left, with the jump bar at the inline end", async ({ page }) => {
  const errors = watchConsole(page);
  await start(page, { locale: "ar" }, AR);
  await openPeople(page, AR.people);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const listBox = (await page.getByRole("listbox").last().boundingBox())!;
  const jumpBox = (await page.getByRole("navigation").last().boundingBox())!;
  // The bar sits at the inline end: left of the list in RTL.
  expect(jumpBox.x).toBeLessThan(listBox.x);
  await shot(page, "list-arabic");
  await page.getByRole("button", { name: AR.newContact }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await shot(page, "editor-arabic");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: AR.mail, exact: true }).click();
  await page.keyboard.press("n");
  await page.getByRole("combobox", { name: AR.to }).fill("ana");
  await expect(page.getByRole("option", { name: /Analytics team/ })).toBeVisible();
  await shot(page, "compose-suggestions-arabic");
  expect(errors).toEqual([]);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("list, book drawer, detail page and the editor sheet", async ({ page }) => {
    const errors = watchConsole(page);
    await start(page);
    await page.getByRole("button", { name: "Apps" }).click();
    await page.getByRole("menuitem", { name: "People" }).click();
    await expect(page.getByRole("listbox", { name: "Contacts in All contacts" })).toBeVisible();
    // Touch targets of the jump bar are 44 px.
    const letter = (await page.getByRole("navigation", { name: "Jump to letter" }).getByRole("button").first().boundingBox())!;
    expect(letter.height).toBeGreaterThanOrEqual(44);
    await shot(page, "phone-list");
    await page.getByRole("button", { name: "Address books" }).click();
    await expect(page.getByRole("tree", { name: "Address books" })).toBeVisible();
    await shot(page, "phone-drawer");
    await page.getByRole("treeitem", { name: /^Suppliers/ }).click();
    await expect(page.getByRole("heading", { name: "Suppliers" })).toBeVisible();
    await page.getByRole("listbox").getByRole("option").first().click();
    await expect(page.getByRole("article")).toBeVisible();
    await expect(page.getByRole("button", { name: "Back to the list" })).toBeVisible();
    await shot(page, "phone-detail");
    await page.getByRole("button", { name: "Back to the list" }).click();
    await page.getByRole("button", { name: "New contact" }).click();
    const editor = page.getByRole("dialog", { name: "New contact" });
    await expect(editor.getByRole("button", { name: "Save" })).toBeVisible();
    await shot(page, "phone-editor");
    await editor.getByRole("button", { name: "Close" }).click();
    expect(errors).toEqual([]);
  });
});

// Section 9.3 asks for axe on every view and dialog. The checker
// (`@axe-core/playwright`) is not a dependency of this repository, and this
// design adds no npm packages (section 2.1). Until it is added, the views
// are covered by the role- and name-based assertions above.
test.skip("axe on every People view and dialog, LTR and RTL", () => {});
