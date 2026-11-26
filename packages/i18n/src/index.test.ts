import assert from "node:assert/strict";
import { test } from "node:test";
import { direction, resolveLocale } from "./index.ts";

test("user preference beats organization and browser", () => {
  const locale = resolveLocale({ user: "es", organization: "en", browser: ["ar"] });
  assert.equal(locale, "es");
});

test("regional tags fall back to their language", () => {
  assert.equal(resolveLocale({ user: "es-MX" }), "es");
  assert.equal(resolveLocale({ user: "ES-mx" }), "es");
});

test("an exact regional catalog wins over its language", () => {
  assert.equal(resolveLocale({ user: "es-MX" }, ["en", "es", "es-MX"]), "es-MX");
});

test("unsupported preferences move on to the next source", () => {
  const locale = resolveLocale({ user: "xx", organization: null, browser: ["de", "es-AR"] });
  assert.equal(locale, "es");
});

test("falls back to English", () => {
  assert.equal(resolveLocale({}), "en");
  assert.equal(resolveLocale({ browser: ["de"] }), "en");
});

test("direction follows the language", () => {
  assert.equal(direction("ar"), "rtl");
  assert.equal(direction("he-IL"), "rtl");
  assert.equal(direction("es"), "ltr");
});
