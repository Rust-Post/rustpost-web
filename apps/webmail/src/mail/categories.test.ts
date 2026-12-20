import { describe, expect, it } from "vitest";
import { CATEGORIES, categoriesOf, categoryOfKeyword } from "./categories.ts";

describe("mail categories", () => {
  it("knows the nine keywords of the classifier, each once", () => {
    expect(CATEGORIES.map((category) => category.keyword).sort()).toEqual(
      ["RP-ActionRequired", "RP-Development", "RP-Finance", "RP-Invoices", "RP-Personal", "RP-Promotions", "RP-Shopping", "RP-Travel", "RP-Work"],
    );
    expect(new Set(CATEGORIES.map((category) => category.id)).size).toBe(CATEGORIES.length);
    expect(new Set(CATEGORIES.map((category) => JSON.stringify(category.tone))).size).toBe(CATEGORIES.length);
  });

  it("matches a keyword whatever its case, and nothing else", () => {
    expect(categoryOfKeyword("rp-finance")?.id).toBe("finance");
    expect(categoryOfKeyword("RP-FINANCE")?.id).toBe("finance");
    expect(categoryOfKeyword("Rp-ActionRequired")?.id).toBe("actionrequired");
    for (const other of ["$seen", "finance", "rp-finances", "rp-", "x-rp-finance", ""]) expect(categoryOfKeyword(other)).toBeUndefined();
  });

  it("lists an email's categories once each, in table order, with the exact keywords it has", () => {
    const found = categoriesOf({ $seen: true, "rp-travel": true, "RP-Work": true, "rp-work": true, $flagged: true, "rp-actionrequired": true });
    expect(found.map((entry) => entry.category.id)).toEqual(["actionrequired", "work", "travel"]);
    expect(found.find((entry) => entry.category.id === "work")?.keywords.sort()).toEqual(["RP-Work", "rp-work"]);
    expect(found.find((entry) => entry.category.id === "travel")?.keywords).toEqual(["rp-travel"]);
  });

  it("ignores keywords set to false, and emails without keywords", () => {
    expect(categoriesOf({ "rp-finance": false })).toEqual([]);
    expect(categoriesOf({})).toEqual([]);
    expect(categoriesOf(null)).toEqual([]);
  });
});
