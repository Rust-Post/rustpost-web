import { describe, expect, it } from "vitest";
import { chooseAlerts } from "./newMailAlerts.ts";

const BOOLS = [false, true];

describe("chooseAlerts", () => {
  it("chimes and shows a notice when the user looks at the page, never a desktop notification then (rule 1)", () => {
    for (const sound of BOOLS) for (const desktop of BOOLS) {
      expect(chooseAlerts(true, { sound, desktop })).toEqual({ chime: sound, notice: true, desktop: false });
    }
  });

  it("chimes and shows a desktop notification otherwise (rule 2)", () => {
    for (const sound of BOOLS) for (const desktop of BOOLS) {
      expect(chooseAlerts(false, { sound, desktop })).toEqual({ chime: sound, notice: false, desktop });
    }
  });
});
