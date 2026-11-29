import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

const SCREENS = process.env.SCREENSHOT_DIR ?? path.join("test-results", "screens");
mkdirSync(SCREENS, { recursive: true });

async function shot(page: Page, name: string, fullPage = false) {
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

async function settings(page: Page, value: Record<string, unknown>) {
  await page.addInitScript((json) => localStorage.setItem("rustpost.admin.settings", json), JSON.stringify(value));
}

const EN = { username: "Username", password: "Password", submit: "Sign in" };

async function signIn(page: Page, username = "admin@rustpost.test", password = "admin", labels = EN) {
  await page.goto("./");
  await page.getByLabel(labels.username).fill(username);
  await page.getByLabel(labels.password, { exact: true }).fill(password);
  await page.getByRole("button", { name: labels.submit, exact: true }).click();
}

const nav = (page: Page) => page.getByRole("navigation", { name: "Admin sections" });

test("login, overview, domains and DNS records", async ({ page }) => {
  const errors = watchConsole(page);
  await page.goto("./");
  await expect(page.getByRole("heading", { name: "Sign in to the admin console" })).toBeVisible();
  // The served page carries a per-response nonce, applied to Emotion's styles.
  const nonce = await page.locator('meta[property="csp-nonce"]').evaluate((meta: HTMLMetaElement) => meta.nonce);
  expect(nonce).toMatch(/^[A-Za-z0-9+/=]{16,}$/);
  await shot(page, "01-login");

  await signIn(page);
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page.getByText("192,707")).toBeVisible();
  await expect(page.getByText("3 days, 7 hours")).toBeVisible();
  expect(await page.locator("style[data-emotion]").first().getAttribute("nonce")).not.toBeNull();
  await shot(page, "02-overview");

  await nav(page).getByRole("link", { name: "Domains" }).click();
  await expect(page.getByRole("table", { name: "Domains" }).getByRole("link", { name: "example.org", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/domains$/);
  await shot(page, "03-domains");

  await page.getByRole("button", { name: "Delete example.org" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete domain" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("It still has 20 users and 4 aliases.");
  await shot(page, "04-domain-not-empty");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("table", { name: "Domains" }).getByRole("link", { name: "example.org", exact: true }).click();
  await expect(page.getByRole("list", { name: "Required for mail" })).toBeVisible();
  await expect(page.getByText("_dmarc.example.org.")).toBeVisible();
  await expect(page.getByText("1 of 4 required records are correct")).toBeVisible();
  await expect(page.getByRole("list", { name: "DKIM keys" }).getByText("rsa-20260901", { exact: true })).toBeVisible();
  await shot(page, "05-dns-records");
  await shot(page, "05b-dns-records-full", true);

  // Deep links work on reload: the dev server serves index.html under /admin/.
  await page.reload();
  await expect(page.getByRole("list", { name: "Required for mail" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("DNSSEC and DANE in the DNS check", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await page.goto("./domains/example.org");
  const signed = page.getByRole("list", { name: "Optional: signed DNS (DNSSEC)" });
  await expect(signed).toContainText("Sign the zone with DNSSEC and publish its DS record at your registrar.");
  await expect(signed).toContainText("Signed, and the signatures are valid (secure)");
  const server = page.getByRole("list", { name: "Server checks" });
  await expect(server.getByText("Encryption policy (DANE)")).toHaveCount(2);
  await expect(server).toContainText("they describe a different key from the certificate this server uses");
  await expect(server).toContainText("Publish this record next to the current one");
  await page.getByRole("region", { name: "The mail server itself" }).scrollIntoViewIfNeeded();
  await shot(page, "05c-dns-dane-rollover");
  await signed.scrollIntoViewIfNeeded();
  await shot(page, "05d-dns-dnssec");

  // Unsigned: DNSSEC needs attention, and the TLSA record is ignored.
  await page.goto("./domains/acme.example");
  await expect(page.getByRole("list", { name: "Optional: signed DNS (DNSSEC)" })).toContainText("Not signed (insecure)");
  await expect(page.getByRole("list", { name: "Server checks" })).toContainText("so other servers ignore it");
  expect(errors).toEqual([]);
});

test("users: list, search, detail and create with errors", async ({ page }) => {
  const errors = watchConsole(page);
  await signIn(page);
  await nav(page).getByRole("link", { name: "Users" }).click();
  await expect(page.getByText("1–25 of 40")).toBeVisible();
  await shot(page, "06-users-list");

  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByText("26–40 of 40")).toBeVisible();
  await page.getByRole("button", { name: "Previous page" }).click();

  await page.getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a user" });
  await dialog.getByLabel("Address").fill("ana");
  await dialog.getByRole("combobox", { name: "Domain" }).click();
  await page.getByRole("option", { name: "example.org" }).click();
  await dialog.getByRole("button", { name: "Add user" }).click();
  await expect(dialog.getByText("Enter a display name.")).toBeVisible();
  await dialog.getByLabel("Display name").fill("Ana Two");
  await dialog.getByLabel("Password", { exact: true }).fill("correct horse battery");
  await dialog.getByRole("button", { name: "Add user" }).click();
  await expect(dialog.getByText("Already used by a user or an alias.")).toBeVisible();
  await shot(page, "07-create-user-errors");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("searchbox", { name: "Search by name or address" }).fill("tomás");
  await expect(page.getByRole("link", { name: "Tomás Weber" })).toBeVisible();
  await page.getByRole("link", { name: "Tomás Weber" }).click();
  await expect(page.getByText("This account is disabled")).toBeVisible();
  await page.getByRole("button", { name: "Enable account" }).click();
  await expect(page.getByText("This account is active")).toBeVisible();

  await page.goBack();
  await page.getByRole("searchbox", { name: "Search by name or address" }).fill("lucia");
  await page.getByRole("link", { name: "Lucía Fernández" }).click();
  await expect(page.getByRole("list", { name: "Addresses" })).toContainText("sales@example.org");
  await page.setViewportSize({ width: 1440, height: 1300 });
  await shot(page, "08-user-detail");
  expect(errors).toEqual([]);
});

test("a user without an admin role sees the no-access page", async ({ page }) => {
  await signIn(page, "ana@example.org", "demo");
  await expect(page.getByRole("heading", { name: "You don't have access to the admin console" })).toBeVisible();
  await shot(page, "09-not-authorized");
});

test("domain admin sees only their domain", async ({ page }) => {
  await signIn(page, "lucia@example.org", "demo");
  await nav(page).getByRole("link", { name: "Domains" }).click();
  await expect(page.getByRole("table", { name: "Domains" }).getByRole("row")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Add domain" })).toHaveCount(0);
  await shot(page, "10-domain-admin-domains");
});

test("aliases", async ({ page }) => {
  await signIn(page);
  await nav(page).getByRole("link", { name: "Aliases" }).click();
  await expect(page.getByText("1–11 of 11")).toBeVisible();
  await shot(page, "11-aliases");
});

test("dark theme", async ({ page }) => {
  await settings(page, { theme: "dark" });
  await signIn(page);
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page.getByText("192,707")).toBeVisible();
  await shot(page, "12-dark-overview");
  await page.goto("./domains/example.org");
  await expect(page.getByRole("list", { name: "Required for mail" })).toBeVisible();
  await shot(page, "13-dark-dns");
});

test("Spanish interface", async ({ page }) => {
  await settings(page, { locale: "es" });
  await page.goto("./");
  await expect(page.getByRole("heading", { name: "Inicia sesión en la consola de administración" })).toBeVisible();
  await shot(page, "14-login-es");
  await signIn(page, "admin@rustpost.test", "admin", { username: "Usuario", password: "Contraseña", submit: "Iniciar sesión" });
  await expect(page.getByRole("heading", { name: "Resumen" })).toBeVisible();
  await expect(page.getByText("192.707")).toBeVisible();
  await page.goto("./users");
  await expect(page.getByText("1–25 de 40")).toBeVisible();
  await shot(page, "15-users-es");
});

/** Test-only: English laid out right to left (see `PSEUDO_RTL_LOCALE`). */
const RTL = "pseudo-x-rtl";

test("right-to-left layout", async ({ page }) => {
  await settings(page, { locale: RTL });
  await signIn(page);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  // The navigation is on the right in RTL.
  const navBox = await page.getByRole("navigation").boundingBox();
  const mainBox = await page.getByRole("main").boundingBox();
  expect(navBox!.x).toBeGreaterThan(mainBox!.x);
  // The language menu doesn't offer the test-only locale.
  await page.getByRole("button", { name: /Language/ }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["English", "Español", "Pseudo-locale (testing)"]);
  await page.keyboard.press("Escape");
  await shot(page, "16-overview-rtl");

  // DNSSEC and DANE, mirrored; records stay left to right.
  await page.goto("./domains/example.org");
  const server = page.getByRole("region", { name: "The mail server itself" });
  await expect(server.getByText("Encryption policy (DANE)")).toHaveCount(2);
  await expect(server.getByText("_25._tcp.mail.rustpost.test.").first()).toHaveAttribute("dir", "ltr");
  await server.getByText("DNSSEC for the server's name").scrollIntoViewIfNeeded();
  await shot(page, "16b-dns-dane-rtl");
});

test("mobile: navigation drawer, users and DNS records", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./");
  await shot(page, "17-mobile-login");
  await signIn(page);
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await shot(page, "18-mobile-overview");
  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(nav(page)).toBeVisible();
  await shot(page, "19-mobile-nav");
  await nav(page).getByRole("link", { name: "Users" }).click();
  await expect(page.getByText("1–25 of 40")).toBeVisible();
  await shot(page, "20-mobile-users");
  await page.goto("./domains/example.org");
  await expect(page.getByRole("list", { name: "Required for mail" })).toBeVisible();
  await shot(page, "21-mobile-dns");
  await page.goto("./users");
  await page.getByRole("button", { name: "Add user" }).click();
  await expect(page.getByRole("dialog", { name: "Add a user" })).toBeVisible();
  await shot(page, "22-mobile-create-user");
});

test("icons and the web manifest are served under /admin/ and pass the CSP", async ({ page }) => {
  const errors = watchConsole(page);
  await page.goto("./");
  await expect(page.getByRole("img", { name: "RustPost" })).toBeVisible();
  const manifestHref = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(manifestHref).toBe("/admin/site.webmanifest");
  const manifest = await (await page.request.get(manifestHref!)).json();
  expect(manifest).toMatchObject({ name: "RustPost Admin", start_url: "/admin/", scope: "/admin/" });
  for (const href of [
    ...(await page.locator('link[rel="icon"], link[rel="apple-touch-icon"]').evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? ""))),
    ...manifest.icons.map((icon: { src: string }) => `/admin/${icon.src}`),
  ]) {
    expect((await page.request.get(href)).status(), href).toBe(200);
  }
  expect(errors).toEqual([]);
});
