import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { checkAccessibility } from "./axe.ts";

const SCREENS = process.env.SCREENSHOT_DIR ?? path.join("test-results", "screens");
mkdirSync(SCREENS, { recursive: true });

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400); // let transitions and fonts settle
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

async function settings(page: Page, value: Record<string, unknown>) {
  await page.addInitScript((json) => localStorage.setItem("rustpost.settings", json), JSON.stringify(value));
}

const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

function authorizeUrl(overrides: Record<string, string> = {}): string {
  const params = new URLSearchParams({
    client_id: "https://claude.ai/oauth/client.json",
    redirect_uri: "https://claude.ai/callback",
    response_type: "code",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    state: "x",
    scope: "mail:read mail:write mail:send",
    ...overrides,
  });
  return `/oauth/authorize?${params}`;
}

/** Stands in for the app the browser returns to, so the test never leaves the machine. */
async function stubCallback(page: Page, pattern: string) {
  await page.route(pattern, (route) => route.fulfill({ contentType: "text/html", body: "<title>callback</title><h1>Back in the app</h1>" }));
}

async function signIn(page: Page, labels = { username: "Username", password: "Password", submit: "Sign in" }) {
  await page.getByLabel(labels.username).fill("demo@rustpost.test");
  await page.getByLabel(labels.password, { exact: true }).fill("demo");
  await page.getByRole("button", { name: labels.submit, exact: true }).click();
}

test("an assistant connects: sign in, review, allow, back to the app with a code", async ({ page }) => {
  const errors = watchConsole(page);
  await settings(page, { theme: "light" });
  await stubCallback(page, "https://claude.ai/callback**");
  const url = authorizeUrl();
  await page.goto(url);

  // The normal login page, on the authorization URL; consent has no password field of its own.
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await signIn(page);
  const heading = page.getByRole("heading", { level: 1, name: "Let Claude use your mail?" });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(url);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await expect(page.getByRole("link", { name: "https://claude.ai" })).toBeVisible();
  await expect(page.getByText("Published by")).toBeVisible();
  await expect(page.getByText("claude.ai", { exact: true })).toHaveCount(2); // who publishes it, and where it returns
  await expect(page.getByText("demo@rustpost.test")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);

  await expect(page.getByRole("checkbox", { name: /^Read your mail/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /^Organize your mail/ })).toBeChecked();
  const send = page.getByRole("checkbox", { name: /^Send mail as you/ });
  await expect(send).not.toBeChecked();
  await shot(page, "consent-01-en");
  await checkAccessibility(page, "the consent page");

  // By keyboard: untick organizing, leave sending off, allow.
  await page.getByRole("checkbox", { name: /^Organize your mail/ }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("checkbox", { name: /^Organize your mail/ })).not.toBeChecked();
  await page.getByRole("button", { name: "Allow" }).focus();
  await page.keyboard.press("Enter");

  await expect(page.getByRole("heading", { name: "Back in the app" })).toBeVisible();
  const back = new URL(page.url());
  expect(back.origin + back.pathname).toBe("https://claude.ai/callback");
  expect(back.searchParams.get("code")).toMatch(/^mock-code-/);
  expect(back.searchParams.get("state")).toBe("x");
  expect(back.searchParams.get("iss")).toBeTruthy();
  expect(errors).toEqual([]);
});

test("on a small screen the whole consent card can be scrolled to", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 560 });
  await settings(page, { theme: "light" });
  await stubCallback(page, "https://claude.ai/callback**");
  await page.goto(authorizeUrl());
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "Let Claude use your mail?" })).toBeVisible();
  // The body does not scroll; the page's own box must.
  const allow = page.getByRole("button", { name: "Allow" });
  await expect(allow).not.toBeInViewport();
  await page.mouse.move(195, 280);
  await page.mouse.wheel(0, 5000);
  await expect(allow).toBeInViewport();
  const arrived = page.waitForURL("https://claude.ai/callback**");
  await allow.click();
  await arrived;
});

test("deny returns to the app with access_denied", async ({ page }) => {
  await stubCallback(page, "https://claude.ai/callback**");
  await page.goto(authorizeUrl());
  await signIn(page);
  await page.getByRole("button", { name: "Deny" }).click();
  await expect(page.getByRole("heading", { name: "Back in the app" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("error")).toBe("access_denied");
  expect(new URL(page.url()).searchParams.get("code")).toBeNull();
});

test("an app on this computer with a self-declared name gets both warnings, in Spanish too", async ({ page }) => {
  await settings(page, { theme: "light", locale: "es" });
  await page.goto(authorizeUrl({ client_id: "mock-registered-client", redirect_uri: "http://127.0.0.1:53211/callback" }));
  await signIn(page, { username: "Usuario", password: "Contraseña", submit: "Iniciar sesión" });
  await expect(page.getByRole("heading", { level: 1, name: "¿Permitir que Inbox Helper use tu correo?" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(2);
  await expect(page.getByRole("alert").first()).toContainText("Esta solicitud viene de un programa de este equipo");
  await expect(page.getByRole("alert").nth(1)).toContainText("El nombre de esta aplicación no está verificado");
  await expect(page.getByText("127.0.0.1:53211", { exact: true })).toBeVisible();
  await shot(page, "consent-02-es-loopback");
});

test("an invalid request does not bounce the user to the app: it waits for a click", async ({ page }) => {
  let arrived = 0;
  await page.route("https://claude.ai/callback**", (route) => {
    arrived++;
    return route.fulfill({ contentType: "text/html", body: "<title>callback</title><h1>Back in the app</h1>" });
  });
  await page.goto(authorizeUrl({ scope: "mail:everything" }));
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "This app's request is not valid" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Allow" })).toHaveCount(0);
  await shot(page, "consent-05-invalid-request");
  await page.waitForTimeout(1500);
  expect(new URL(page.url()).pathname).toBe("/oauth/authorize");
  expect(arrived).toBe(0);
  await page.getByRole("button", { name: "Return to claude.ai" }).click();
  await expect(page.getByRole("heading", { name: "Back in the app" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("error")).toBe("invalid_scope");
});

test("a request with a redirect that is not the app's shows an error and goes nowhere", async ({ page }) => {
  let left = false;
  await page.route("https://evil.example/**", (route) => {
    left = true;
    return route.abort();
  });
  const url = authorizeUrl({ redirect_uri: "https://evil.example/callback" });
  await page.goto(url);
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "This app can't be connected" })).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("an address that is not one of its own");
  await expect(page.getByRole("button", { name: "Allow" })).toHaveCount(0);
  await shot(page, "consent-03-error");
  expect(new URL(page.url()).pathname).toBe("/oauth/authorize");
  expect(left).toBe(false);
});

test("connected apps in settings: the address, the list, remove access", async ({ page }) => {
  await settings(page, { theme: "light" });
  await page.goto("/");
  await signIn(page);
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Connected apps" }).click();
  await expect(dialog.getByRole("textbox", { name: "Address for AI assistants" })).toHaveValue(/\/mcp$/);
  const list = dialog.getByRole("list", { name: "Apps with access to your mail" });
  await expect(list.locator("> li")).toHaveCount(2);
  await expect(list.getByText("from claude.ai")).toBeVisible();
  await shot(page, "consent-04-connected-apps");
  await list.getByRole("button", { name: "Remove access for Inbox Helper" }).click();
  await page.getByRole("dialog", { name: "Remove access for Inbox Helper?" }).getByRole("button", { name: "Remove access" }).click();
  await expect(list.locator("> li")).toHaveCount(1);
  await expect(dialog.getByText("Access removed for Inbox Helper.")).toBeVisible();
});

test("when another tab signs in as someone else, removing access removes nothing and shows that account's list", async ({ page }) => {
  const errors = watchConsole(page);
  await settings(page, { theme: "light" });
  await page.goto("/");
  await signIn(page);
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Connected apps" }).click();
  const list = dialog.getByRole("list", { name: "Apps with access to your mail" });
  await expect(list.locator("> li")).toHaveCount(2);
  await list.getByRole("button", { name: "Remove access for Claude" }).click();
  const confirm = page.getByRole("dialog", { name: "Remove access for Claude?" });
  await expect(confirm).toBeVisible();

  // The mock's stand-in for another tab replacing the shared session cookie.
  await page.evaluate(() => localStorage.setItem("rustpost.mock.signedInElsewhere", "other"));
  await confirm.getByRole("button", { name: "Remove access" }).click();
  await expect(confirm).toHaveCount(0);
  const warning = dialog.getByRole("alert");
  await expect(warning).toContainText("The signed-in account changed");
  await expect(warning).toContainText("No access was removed. You are now signed in as work@rustpost.test, and the list below is only for work@rustpost.test.");
  await expect(dialog.getByText("No app has access to your mail.")).toBeVisible();
  await expect(dialog.getByText(/Access removed/)).toHaveCount(0);
  await expect(warning).toBeFocused();
  await checkAccessibility(page, "connected apps after the account changed during a removal");
  await shot(page, "consent-05-connected-apps-account-changed");

  // The mailbox behind Settings was built anew for the account now signed in: none of the first account's is left under its name.
  await dialog.getByRole("button", { name: "Close settings" }).click();
  await expect(page.getByRole("button", { name: "Account: Work Account" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Account: Demo User" })).toHaveCount(0);
  await expect(page.getByRole("listbox", { name: /Messages in Inbox/ })).toBeVisible();

  // The first account still has both apps: nothing was removed with the other account's session.
  await page.evaluate(() => localStorage.removeItem("rustpost.mock.signedInElsewhere"));
  await page.getByRole("button", { name: "Settings" }).click();
  // The page learns from the list that the first account is back, and the shell is built for it again.
  await expect(list.locator("> li")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Account: Demo User", includeHidden: true })).toHaveCount(1);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("when another tab signs in as someone else, consent is asked again for that account", async ({ page }) => {
  const errors = watchConsole(page);
  await settings(page, { theme: "light" });
  await stubCallback(page, "https://claude.ai/callback**");
  await page.goto(authorizeUrl());
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "Let Claude use your mail?" })).toBeVisible();
  await expect(page.getByText("demo@rustpost.test")).toBeVisible();

  // The mock's stand-in for another tab replacing the shared session cookie.
  await page.evaluate(() => localStorage.setItem("rustpost.mock.signedInElsewhere", "other"));
  await page.getByRole("button", { name: "Allow" }).click();
  await expect(page.getByRole("alert")).toContainText("The signed-in account changed in another tab");
  await expect(page.getByText("work@rustpost.test")).toBeVisible();
  await expect(page.getByText("demo@rustpost.test")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: "Let Claude use your mail?" })).toBeFocused();
  expect(new URL(page.url()).pathname).toBe("/oauth/authorize");
  await checkAccessibility(page, "consent after the account changed");

  await page.getByRole("button", { name: "Allow" }).click();
  await expect(page.getByRole("heading", { name: "Back in the app" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("code")).toMatch(/^mock-code-/);
  expect(errors).toEqual([]);
});

test("an approval whose answer is lost offers no second approval and leads to Connected apps", async ({ page }) => {
  await settings(page, { theme: "light" });
  let arrived = 0;
  await page.route("https://claude.ai/callback**", (route) => {
    arrived++;
    return route.abort();
  });
  await page.goto(authorizeUrl());
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "Let Claude use your mail?" })).toBeVisible();
  // Sending too, so that this approval's grant differs from the seeded one for Claude.
  await page.getByRole("checkbox", { name: /^Send mail as you/ }).check();
  await page.evaluate(() => localStorage.setItem("rustpost.mock.decisionAnswer", "lost"));
  await page.getByRole("button", { name: "Allow" }).click();

  const heading = page.getByRole("heading", { level: 1, name: "The app may have access to your mail" });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();
  await expect(page.getByText(/Nothing was shared/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Allow" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await checkAccessibility(page, "an approval with an unknown outcome");
  expect(arrived).toBe(0);

  await expect(page.getByText(/the mail of Demo User \(demo@rustpost\.test\)/)).toBeVisible();

  // Another tab signs in as someone else before the link is followed.
  await page.evaluate(() => {
    localStorage.removeItem("rustpost.mock.decisionAnswer");
    localStorage.setItem("rustpost.mock.signedInElsewhere", "other");
  });
  await page.getByRole("link", { name: "Open Connected apps" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog.getByRole("heading", { name: "Connected apps" })).toBeVisible();
  const warning = dialog.getByRole("alert");
  await expect(warning).toContainText("This is not the account that approved the app");
  await expect(warning).toContainText("The approval was for demo@rustpost.test, but you are signed in as work@rustpost.test.");
  await expect(dialog.getByText("No app has access to your mail.")).toBeVisible();
  await checkAccessibility(page, "connected apps for another account than the approving one");
  await warning.getByRole("button", { name: "Switch account" }).click();

  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.evaluate(() => localStorage.removeItem("rustpost.mock.signedInElsewhere"));
  await signIn(page);
  // The link loaded a new document: the grant this approval recorded must still be there, newest first.
  const list = dialog.getByRole("list", { name: "Apps with access to your mail" });
  await expect(list.locator("> li")).toHaveCount(3);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  const fresh = list.locator("> li").first();
  await expect(fresh.getByRole("list", { name: "What Claude may do" })).toContainText("Send mail as you");
  await expect(fresh).toContainText("Never used");
  expect(new URL(page.url()).pathname + new URL(page.url()).hash).toBe("/");
});

test("when the return to the app goes nowhere after an approval, the page leads to Connected apps", async ({ page }) => {
  await settings(page, { theme: "light" });
  // A 204 leaves the browser on this page, as when no app takes the redirect.
  await page.route("https://claude.ai/callback**", (route) => route.fulfill({ status: 204 }));
  await page.goto(authorizeUrl());
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "Let Claude use your mail?" })).toBeVisible();
  await page.getByRole("button", { name: "Allow" }).click();
  await expect(page.getByRole("status")).toContainText("Returning to the app…");
  await expect(page.getByRole("status")).toContainText("If the app did not open, it may not have received your answer", { timeout: 10_000 });
  await expect(page.getByRole("link", { name: "Open Connected apps" })).toHaveAttribute("href", /^\/#settings\/connected-apps\?account=[^&]+&address=demo%40rustpost\.test$/);
  await checkAccessibility(page, "the page still open after an approval");
});
