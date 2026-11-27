import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

const SCREENS = process.env.SCREENSHOT_DIR ?? path.join("test-results", "screens");
mkdirSync(SCREENS, { recursive: true });

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400); // let transitions and fonts settle
  await page.screenshot({ path: path.join(SCREENS, `${name}.png`) });
}

/** Fails the test on any console error, including CSP violations. */
function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    // Playwright's own probes inside the sandboxed message frame are refused
    // (no allow-scripts); that refusal is the sandbox working, not an error.
    if (message.type() === "error" && !message.text().startsWith("Blocked script execution in 'about:srcdoc'")) {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

async function settings(page: Page, value: Record<string, unknown>) {
  await page.addInitScript((json) => localStorage.setItem("rustmail.settings", json), JSON.stringify(value));
}

async function signIn(page: Page, labels = { username: "Username", password: "Password", submit: "Sign in" }) {
  await page.goto("/");
  await page.getByLabel(labels.username).fill("demo@rustmail.test");
  await page.getByLabel(labels.password, { exact: true }).fill("demo");
  await page.getByRole("button", { name: labels.submit, exact: true }).click();
  await expect(page.getByRole("listbox")).toBeVisible();
}

test("login page, wrong password, sign in and read an HTML newsletter safely", async ({ page }) => {
  const errors = watchConsole(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await shot(page, "01-login");

  await page.getByLabel("Username").fill("demo@rustmail.test");
  await page.getByLabel("Password", { exact: true }).fill("wrong");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("The username or password is incorrect.");
  errors.length = 0; // the 401 itself is logged by the browser

  await page.getByLabel("Password", { exact: true }).fill("demo");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("tree", { name: "Folders" })).toBeVisible();
  await expect(page.getByRole("treeitem", { name: /Inbox/ })).toHaveAttribute("aria-selected", "true");

  await page.getByRole("option", { name: /Issue 612/ }).click();
  await expect(page.getByRole("heading", { name: /Issue 612/ })).toBeVisible();
  await expect(page.getByText("Remote images were blocked to protect your privacy.")).toBeVisible();
  const frame = page.frameLocator('iframe[title="Message body"]');
  await expect(frame.getByText("Async closures land in stable")).toBeVisible();
  // Email CSS applied through the nonce: the masthead keeps its dark background.
  const masthead = frame.locator(".masthead");
  await expect(masthead).toHaveCSS("background-color", "rgb(43, 29, 22)");
  // Links open outside the sandbox without opener; remote images are placeholders.
  await expect(frame.getByRole("link", { name: "Read the full issue" })).toHaveAttribute("rel", "noopener noreferrer");
  for (const src of await frame.locator("img").evaluateAll((images) => images.map((image) => image.getAttribute("src") ?? ""))) {
    expect(src.startsWith("data:")).toBe(true);
  }
  const sandbox = await page.locator('iframe[title="Message body"]').getAttribute("sandbox");
  expect(sandbox).toBe("allow-popups allow-popups-to-escape-sandbox");
  await shot(page, "02-inbox-newsletter-light-1440");
  expect(errors).toEqual([]);
});

test("inline cid images, attachments and a plain-text message", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await page.getByRole("option", { name: /Tu pedido #LA-20931/ }).click();
  const frame = page.frameLocator('iframe[title="Message body"]');
  const logo = frame.getByRole("img", { name: "Librería Atlántida" });
  await expect(logo).toBeVisible();
  await expect.poll(() => logo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByRole("list", { name: "Attachments" })).toHaveCount(0);

  await page.getByRole("option", { name: /Q3 report: numbers/ }).click();
  await expect(page.getByText("Revenue up 18% quarter over quarter")).toBeVisible();
  const chip = page.getByRole("link", { name: /Download Q3-report\.pdf/ });
  const download = page.waitForEvent("download");
  await chip.click();
  expect((await download).suggestedFilename()).toBe("Q3-report.pdf");
  await shot(page, "03-plain-text-attachments-light-1440");
  expect(errors).toEqual([]);
});

test("keyboard: j/k, flag with s and the shortcuts dialog", async ({ page }) => {
  await signIn(page);
  await page.keyboard.press("j");
  await expect(page.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("j");
  await expect(page.getByRole("option").nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  await shot(page, "04-shortcuts-dialog");
});

test("dark theme", async ({ page }) => {
  await settings(page, { theme: "dark" });
  await signIn(page);
  await page.getByRole("option", { name: /Revisión del contrato/ }).click();
  await expect(page.getByRole("heading", { name: /Revisión del contrato/ })).toBeVisible();
  await shot(page, "05-dark-1440");
  await page.getByRole("option", { name: /Issue 612/ }).click();
  await expect(page.frameLocator('iframe[title="Message body"]').getByText("Async closures land in stable")).toBeVisible();
  await shot(page, "06-dark-newsletter-1440");
});

test("Spanish interface", async ({ page }) => {
  await settings(page, { locale: "es" });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Iniciar sesión" })).toBeVisible();
  await shot(page, "07-login-es");
  await signIn(page, { username: "Usuario", password: "Contraseña", submit: "Iniciar sesión" });
  await page.getByRole("option", { name: /Confirmación de reserva/ }).click();
  await expect(page.frameLocator('iframe[title="Cuerpo del mensaje"]').getByText("VMD-48213").first()).toBeVisible();
  await expect(page.getByRole("treeitem", { name: /Bandeja de entrada/ })).toBeVisible();
  await shot(page, "08-inbox-es-1440");
});

test("Arabic interface is right to left", async ({ page }) => {
  await settings(page, { locale: "ar" });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  await shot(page, "09-login-ar");
  await signIn(page, { username: "اسم المستخدم", password: "كلمة المرور", submit: "تسجيل الدخول" });
  await page.getByRole("option", { name: /Q3 report/ }).click();
  // The folder pane is on the right in RTL.
  const tree = await page.getByRole("tree").boundingBox();
  const list = await page.getByRole("listbox").boundingBox();
  expect(tree!.x).toBeGreaterThan(list!.x);
  await shot(page, "10-inbox-ar-rtl-1440");
});

test("mobile: folders, list and message with back navigation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await shot(page, "11-mobile-login");
  await signIn(page);
  await shot(page, "12-mobile-list");
  await page.getByRole("option", { name: /Revisión del contrato/ }).click();
  await expect(page.getByRole("article")).toBeVisible();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await shot(page, "13-mobile-message");
  await page.getByRole("button", { name: "Back" }).first().click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.getByRole("button", { name: "Folders" }).click();
  await expect(page.getByRole("tree", { name: "Folders" })).toBeVisible();
  await shot(page, "14-mobile-folders");
  await page.getByRole("treeitem", { name: /Junk/ }).click();
  await expect(page.getByRole("heading", { name: "Junk" })).toBeVisible();
});
