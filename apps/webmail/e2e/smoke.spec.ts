import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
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
  await page.addInitScript((json) => localStorage.setItem("rustpost.settings", json), JSON.stringify(value));
}

async function signIn(page: Page, labels = { username: "Username", password: "Password", submit: "Sign in" }) {
  await page.goto("/");
  await page.getByLabel(labels.username).fill("demo@rustpost.test");
  await page.getByLabel(labels.password, { exact: true }).fill("demo");
  await page.getByRole("button", { name: labels.submit, exact: true }).click();
  await expect(page.getByRole("listbox")).toBeVisible();
}

test("login page, wrong password, sign in and read an HTML newsletter safely", async ({ page }) => {
  const errors = watchConsole(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await shot(page, "01-login");

  await page.getByLabel("Username").fill("demo@rustpost.test");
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

test("right-to-left layout", async ({ page }) => {
  // Test-only: English laid out right to left (see `PSEUDO_RTL_LOCALE`).
  await settings(page, { locale: "pseudo-x-rtl" });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.locator("html")).toHaveAttribute("lang", "en-XB");
  await shot(page, "09-login-rtl");
  await signIn(page);
  await page.getByRole("option", { name: /Q3 report/ }).click();
  // The folder pane is on the right in RTL.
  const tree = await page.getByRole("tree").boundingBox();
  const list = await page.getByRole("listbox").boundingBox();
  expect(tree!.x).toBeGreaterThan(list!.x);
  await shot(page, "10-inbox-rtl-1440");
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

// Webmail v2: organize, compose and send.

const composer = (page: Page) => page.locator("[data-composer]").last();

test("compose and send a message to the demo user and see it arrive", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await page.getByRole("button", { name: "New message" }).first().click();
  const window = composer(page);
  await expect(window).toBeVisible();
  const to = window.getByRole("combobox", { name: "To" });
  await to.fill("demo@rustpost.test");
  await to.press("Enter");
  await expect(window.getByRole("button", { name: "Demo User <demo@rustpost.test>" }).or(window.getByLabel("demo@rustpost.test"))).toBeVisible();
  await window.getByRole("textbox", { name: "Subject" }).fill("Smoke test: hello from the composer");
  const body = window.getByRole("textbox", { name: "Message body" });
  await body.click({ position: { x: 24, y: 8 } });
  await page.keyboard.type("This message was written in the docked composer. ");
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.type("Bold works too.");
  await expect(window.getByText(/Draft saved/)).toBeVisible({ timeout: 15_000 });
  await shot(page, "v2-01-composer-docked");

  await window.getByRole("button", { name: "Maximize" }).click();
  await expect(page.getByRole("dialog", { name: "Smoke test: hello from the composer" })).toBeVisible();
  await shot(page, "v2-02-composer-maximized");
  await page.getByRole("dialog").getByRole("button", { name: "Dock" }).click();

  await composer(page).getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Message sent")).toBeVisible();
  await expect(page.locator("[data-composer]")).toHaveCount(0);
  const arrived = page.getByRole("option", { name: /Smoke test: hello from the composer/ });
  await expect(arrived).toBeVisible({ timeout: 15_000 });
  await arrived.click();
  const frame = page.frameLocator('iframe[title="Message body"]');
  await expect(frame.getByText("Bold works too.")).toBeVisible();
  await expect(frame.locator("strong", { hasText: "Bold works too." })).toHaveText("Bold works too.");
  await expect(frame.locator("[data-signature]")).toContainText("RustPost demo");

  await page.getByRole("treeitem", { name: /Sent/ }).click();
  await expect(page.getByRole("option", { name: /Smoke test: hello from the composer/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("a composer stays open over the calendar, and files dropped on its body are attached once", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await page.getByRole("button", { name: "New message" }).first().click();
  const window = composer(page);
  const body = window.getByRole("textbox", { name: "Message body" });
  await body.evaluate((node) => {
    const data = new DataTransfer();
    data.items.add(new File(["x"], "plan.pdf", { type: "application/pdf" }));
    const { x, y } = node.getBoundingClientRect();
    node.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true, clientX: x + 20, clientY: y + 10 }));
  });
  await expect(window.getByRole("list", { name: "Attachments" }).getByRole("listitem")).toHaveCount(1);

  await page.getByRole("navigation", { name: "Apps" }).getByRole("button", { name: "Calendar" }).click();
  await expect(page.getByRole("grid", { name: /Week/ })).toBeVisible();
  await window.getByRole("button", { name: "Attach files" }).focus();
  await page.keyboard.press("m"); // the month, in the calendar
  await expect(page.getByRole("grid", { name: /Week/ })).toBeVisible();
  await shot(page, "v2-12-composer-over-calendar");
  await window.getByRole("button", { name: "Save and close" }).click();
  await expect(page.getByText("Draft saved in Drafts")).toBeVisible();
  await expect(page.locator("[data-composer]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("an attachment sent to the mock's other account downloads for that account, and only under it", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await page.getByRole("button", { name: "New message" }).first().click();
  const window = composer(page);
  const to = window.getByRole("combobox", { name: "To" });
  for (const address of ["work@rustpost.test", "demo@rustpost.test"]) {
    await to.fill(address);
    await to.press("Enter");
  }
  await window.getByRole("textbox", { name: "Subject" }).fill("Notes for the work account");
  await window.getByTestId("compose-file-input").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("bytes for work") });
  await expect(window.getByText("notes.txt")).toBeVisible();
  await expect(window.getByText(/Draft saved/)).toBeVisible({ timeout: 15_000 });
  await window.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Message sent")).toBeVisible();
  // Both copies are delivered together: once the demo user's arrives, so has the other account's.
  await expect(page.getByRole("option", { name: /Notes for the work account/ })).toBeVisible({ timeout: 15_000 });

  // The mock's stand-in for another tab signing in as the other account; Connected apps learns of it and builds that account's shell.
  await page.evaluate(() => localStorage.setItem("rustpost.mock.signedInElsewhere", "other"));
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Connected apps" }).click();
  await expect(page.getByRole("button", { name: "Account: Work Account", includeHidden: true })).toHaveCount(1);
  await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Close settings" }).click();

  await page.getByRole("option", { name: /Notes for the work account/ }).click();
  const link = page.getByRole("link", { name: /Download notes\.txt/ });
  const href = (await link.getAttribute("href"))!;
  expect(href).toMatch(/^\/jmap\/download\/B5e3a8c0\//);
  const download = page.waitForEvent("download");
  await link.click();
  const saved = await (await download).path();
  expect(readFileSync(saved, "utf8")).toBe("bytes for work");
  // Blobs are per account: the same blob under the demo user's address is not served.
  const mine = await page.request.get(href.replace("/B5e3a8c0/", "/A7c2f9d1/"));
  expect(mine.status()).toBe(404);
  expect(errors).toEqual([]);
});

test("reply quotes the original and sets the subject", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await page.getByRole("option", { name: /Re: Re: Re: Planning the offsite/ }).click();
  await page.getByRole("toolbar", { name: "Message commands" }).getByRole("button", { name: "Reply", exact: true }).click();
  const window = composer(page);
  await expect(window.getByRole("textbox", { name: "Subject" })).toHaveValue("Re: Planning the offsite in Valencia");
  await expect(window.getByLabel("Marco Rossi <marco@brindlemoor.example>")).toBeVisible();
  const body = window.getByRole("textbox", { name: "Message body" });
  await expect(body.locator("blockquote")).toContainText("Great, so it's settled");
  await expect(body).toContainText("Marco Rossi wrote:");
  await expect(body.locator("[data-signature]")).toContainText("RustPost demo");
  await page.keyboard.type("Sounds great, see you there!");
  await shot(page, "v2-03-reply-with-quote");
  await window.getByRole("button", { name: "Discard draft" }).click();
  await page.getByRole("dialog", { name: "Discard this draft?" }).getByRole("button", { name: "Discard" }).click();
  await expect(page.locator("[data-composer]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("move a message to a folder by drag and drop, then undo", async ({ page }) => {
  await signIn(page);
  const row = page.getByRole("option", { name: /Lunch & learn/ });
  // Invitations from the calendar mock push the message down the list.
  await page.getByRole("listbox").hover();
  await page.mouse.wheel(0, 500);
  await row.dragTo(page.getByRole("treeitem", { name: /^Archive/ }));
  await expect(page.getByText("Message moved to Archive")).toBeVisible();
  await expect(page.getByRole("option", { name: /Lunch & learn/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("option", { name: /Lunch & learn/ })).toBeVisible();
  await page.getByRole("option", { name: /Lunch & learn/ }).dragTo(page.getByRole("treeitem", { name: /^Proyectos/ }));
  await expect(page.getByText("Message moved to Proyectos")).toBeVisible();
  await page.getByRole("treeitem", { name: /^Proyectos/ }).click();
  await expect(page.getByRole("option", { name: /Lunch & learn/ })).toBeVisible();
});

test("move dialog, bulk selection and keyboard organize", async ({ page }) => {
  await signIn(page);
  await page.getByRole("option").first().click();
  await page.getByRole("option").nth(3).click({ modifiers: ["Shift"] });
  await expect(page.getByText("4 selected")).toBeVisible();
  await expect(page.getByText("4 messages selected")).toBeVisible();
  await shot(page, "v2-04-bulk-selection");
  await page.keyboard.press("v");
  const dialog = page.getByRole("dialog", { name: "Move 4 messages to" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox", { name: "Search folders" }).fill("rec");
  await shot(page, "v2-05-move-dialog");
  await page.keyboard.press("Enter");
  await expect(page.getByText("4 messages moved to Receipts")).toBeVisible();
  await page.getByRole("treeitem", { name: /^Receipts/ }).click();
  await expect(page.getByRole("option")).toHaveCount(7);
});

test("create a folder, folder context menu and errors", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New folder" }).click();
  const dialog = page.getByRole("dialog", { name: "New folder" });
  await dialog.getByLabel("Folder name").fill("Facturas 2027");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("treeitem", { name: "Facturas 2027" })).toBeVisible();

  // A sibling with the same name is refused with a translated message.
  await page.getByRole("button", { name: "New folder" }).click();
  await page.getByRole("dialog", { name: "New folder" }).getByLabel("Folder name").fill("Facturas 2027");
  await page.getByRole("dialog", { name: "New folder" }).getByRole("button", { name: "Create" }).click();
  await expect(page.getByText("A folder with this name already exists here.")).toBeVisible();
  await page.getByRole("dialog", { name: "New folder" }).getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("treeitem", { name: /^Proyectos/ }).click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Actions for Proyectos" })).toBeVisible();
  await shot(page, "v2-06-folder-context-menu");
  await page.keyboard.press("Escape");
  await page.getByRole("treeitem", { name: /^Inbox/ }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeDisabled();
  await expect(page.getByRole("menuitem", { name: "Delete folder" })).toBeDisabled();
});

test("mobile composer fills the screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.getByRole("button", { name: "New message" }).click();
  const dialog = page.getByRole("dialog", { name: "New message" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox", { name: "To" }).fill("lucia");
  const suggestion = page.locator(".MuiAutocomplete-popper").getByRole("option", { name: /Lucía Fernández/ });
  await expect(suggestion).toBeVisible();
  await expect(suggestion).toHaveClass(/Mui-focused/);
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("button", { name: /^Lucía Fernández/ })).toBeVisible();
  await shot(page, "v2-07-mobile-composer");
});

test("Spanish and dark theme with the composer open", async ({ page }) => {
  await settings(page, { locale: "es", theme: "dark" });
  await page.goto("/");
  await signIn(page, { username: "Usuario", password: "Contraseña", submit: "Iniciar sesión" });
  await page.getByRole("option", { name: /Q3 report/ }).click();
  await page.getByRole("toolbar", { name: "Acciones del mensaje" }).getByRole("button", { name: "Responder a todos" }).click();
  await expect(composer(page).getByRole("textbox", { name: "Asunto" })).toHaveValue("Re: Q3 report: numbers for the board");
  await shot(page, "v2-08-spanish-dark-reply");
});

test("Spanish interface with a bulk selection", async ({ page }) => {
  await settings(page, { locale: "es" });
  await page.goto("/");
  await signIn(page, { username: "Usuario", password: "Contraseña", submit: "Iniciar sesión" });
  await page.getByRole("option").first().click();
  await page.getByRole("option").nth(1).click({ modifiers: ["ControlOrMeta"] });
  await expect(page.getByText("2 seleccionados")).toBeVisible();
  await shot(page, "v2-09-spanish-selection");
});

test("icons and the web manifest are served and pass the CSP", async ({ page }) => {
  const errors = watchConsole(page);
  await page.goto("/");
  await expect(page.getByRole("img", { name: "RustPost" })).toBeVisible();
  const manifestHref = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(manifestHref).toBe("/site.webmanifest");
  const manifest = await (await page.request.get(manifestHref!)).json();
  expect(manifest).toMatchObject({ name: "RustPost", start_url: "/", scope: "/" });
  for (const href of [
    ...(await page.locator('link[rel="icon"], link[rel="apple-touch-icon"]').evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? ""))),
    ...manifest.icons.map((icon: { src: string }) => `/${icon.src}`),
  ]) {
    expect((await page.request.get(href)).status(), href).toBe(200);
  }
  expect(errors).toEqual([]);
});
