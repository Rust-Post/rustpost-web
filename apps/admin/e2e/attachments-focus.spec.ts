import { expect, test, type Page } from "@playwright/test";

/**
 * The blocked-attachments card's focus keeper in a real browser (focusKeeper.ts, rules 1 and 4): what a
 * browser does with focus on a click, a tap or a swipe, and when the focused control is removed, is what
 * jsdom can only imitate.
 */

async function openCard(page: Page) {
  await page.addInitScript((json) => localStorage.setItem("rustpost.admin.settings", json), JSON.stringify({ locale: "en" }));
  await page.addInitScript(() => sessionStorage.setItem("rustpost.mock.admin.session", "admin@rustpost.test"));
  await page.goto("./domains/acme.example");
  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Blocked attachments", level: 2 }) });
  await expect(card.getByRole("button", { name: "Remove .vbs" })).toBeVisible();
  return card;
}

/** What has focus: "page" for <body>, else the control's accessible label or text. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body) return "page";
    return active.getAttribute("aria-label") ?? active.textContent ?? active.tagName;
  });

test("a click on blank page space leaves focus there when a read then removes the control it left (CodeRabbit 4985911401)", async ({ page }) => {
  const card = await openCard(page);
  // The next save gets a 500 without being stored; the read after it waits for `release`, then shows another
  // administrator's save without .vbs.
  await page.evaluate(() => {
    const original = globalThis.fetch;
    let saved = false;
    let release: (() => void) | null = null;
    (globalThis as unknown as { release: () => void }).release = () => release?.();
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith("/domains/acme.example/attachments")) return original(input, init);
      if (init?.method === "PUT") {
        saved = true;
        return new Response(JSON.stringify({ type: "about:blank", title: "Server error", status: 500, code: "server.error" }), {
          status: 500,
          headers: { "Content-Type": "application/problem+json" },
        });
      }
      if (!saved) return original(input, init);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      const answer = await original(input, init);
      const policy = (await answer.json()) as { extensions: string[]; revision: number; saveId: string | null };
      const theirs = { ...policy, extensions: policy.extensions.filter((extension) => extension !== "vbs"), revision: policy.revision + 1, saveId: "other-1" };
      return new Response(JSON.stringify(theirs), { status: 200, headers: { "Content-Type": "application/json" } });
    };
  });
  const archives = card.getByLabel("Block password-protected archives (ZIP, RAR, 7z)");
  await archives.click();
  await card.getByRole("button", { name: "Save blocked types" }).click();
  await expect(card.getByText("Checking what is saved…")).toBeVisible();
  // Undone: nothing unsaved, so the read will be followed.
  await archives.click();
  await card.getByRole("button", { name: "Remove .vbs" }).focus();
  expect(await focused(page)).toBe("Remove .vbs");
  // A click on page space that takes no focus: the page's heading.
  await page.getByRole("heading", { level: 1 }).click();
  expect(await focused(page)).toBe("page");
  await page.evaluate(() => (globalThis as unknown as { release: () => void }).release());
  await expect(card.getByRole("button", { name: "Remove .vbs" })).toHaveCount(0);
  await page.waitForTimeout(100);
  expect(await focused(page)).toBe("page");
});

test("a click on page space keeps focus there when a conflict opens, and the conflict is said (rule 5)", async ({ page }) => {
  const card = await openCard(page);
  // The next save gets a 409; the read after it waits for `release`, then shows another administrator's save.
  await page.evaluate(() => {
    const original = globalThis.fetch;
    let saved = false;
    let release: (() => void) | null = null;
    (globalThis as unknown as { release: () => void }).release = () => release?.();
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith("/domains/acme.example/attachments")) return original(input, init);
      if (init?.method === "PUT") {
        saved = true;
        return new Response(JSON.stringify({ type: "about:blank", title: "Changed", status: 409, code: "attachments.changed" }), {
          status: 409,
          headers: { "Content-Type": "application/problem+json" },
        });
      }
      if (!saved) return original(input, init);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      const answer = await original(input, init);
      const policy = (await answer.json()) as { enabled: boolean; revision: number; saveId: string | null };
      const theirs = { ...policy, enabled: false, revision: policy.revision + 1, saveId: "other-1" };
      return new Response(JSON.stringify(theirs), { status: 200, headers: { "Content-Type": "application/json" } });
    };
  });
  await card.getByLabel("Block password-protected archives (ZIP, RAR, 7z)").click();
  await card.getByRole("button", { name: "Save blocked types" }).click();
  await expect(card.getByText("Checking what is saved…")).toBeVisible();
  await page.getByRole("heading", { level: 1 }).click();
  expect(await focused(page)).toBe("page");
  await page.evaluate(() => (globalThis as unknown as { release: () => void }).release());
  await expect(card.getByText("Another administrator changed these settings", { exact: true })).toBeVisible();
  await page.waitForTimeout(100);
  expect(await focused(page)).toBe("page");
  await expect(card.getByRole("alert").filter({ hasText: "Not saved: another administrator changed these settings." })).toBeVisible();
});

test("Enter on a remove button moves focus to the next one (rule 1)", async ({ page }) => {
  const card = await openCard(page);
  await card.getByRole("button", { name: "Remove .lnk" }).focus();
  await page.keyboard.press("Enter");
  await expect(card.getByRole("button", { name: "Remove .lnk" })).toHaveCount(0);
  expect(await focused(page)).toBe("Remove .msi");
});

test.describe("with a touch screen", () => {
  test.use({ hasTouch: true });

  test("a swipe outside the card moves no focus, and a removal after it keeps focus in the card (rule 1)", async ({ page }) => {
    const card = await openCard(page);
    await card.getByRole("button", { name: "Remove .lnk" }).focus();
    // A press outside that ends in no click: a swipe on the page's heading, to scroll.
    const box = (await page.getByRole("heading", { level: 1 }).boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const at = (dy: number) => [{ x: box.x + 10, y: box.y + box.height / 2 + dy }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
    for (const dy of [-20, -40, -60, -80]) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(dy) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    expect(await focused(page)).toBe("Remove .lnk");
    await page.keyboard.press("Enter");
    await expect(card.getByRole("button", { name: "Remove .lnk" })).toHaveCount(0);
    expect(await focused(page)).toBe("Remove .msi");
  });
});
