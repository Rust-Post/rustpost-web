import { describe, expect, it } from "vitest";
import { chooseAlerts, type AlertPlace } from "./newMailAlerts.ts";

const BOOLS = [false, true];

describe("chooseAlerts", () => {
  it("chimes and shows a notice on the page looked at, never a desktop notification then (rule 1)", () => {
    for (const elsewhere of BOOLS) for (const finder of BOOLS) for (const sound of BOOLS) for (const desktop of BOOLS) {
      expect(chooseAlerts({ here: true, elsewhere, finder }, { sound, desktop })).toEqual({ chime: sound, notice: true, desktop: false });
    }
  });

  it("chimes and shows a desktop notification from the finder when no page is looked at (rule 2)", () => {
    for (const sound of BOOLS) for (const desktop of BOOLS) {
      expect(chooseAlerts({ here: false, elsewhere: false, finder: true }, { sound, desktop })).toEqual({ chime: sound, notice: false, desktop });
    }
  });

  it("does nothing on any other page (rule 3)", () => {
    const places: AlertPlace[] = [
      { here: false, elsewhere: true, finder: true },
      { here: false, elsewhere: true, finder: false },
      { here: false, elsewhere: false, finder: false },
    ];
    for (const place of places) expect(chooseAlerts(place, { sound: true, desktop: true })).toEqual({ chime: false, notice: false, desktop: false });
  });

  it("chimes once in the browser, whichever page is looked at and whichever found the mail", () => {
    for (let pages = 1; pages <= 4; pages++) {
      for (let finder = 0; finder < pages; finder++) {
        // -1: the user looks at no page.
        for (let looked = -1; looked < pages; looked++) {
          const choices = Array.from({ length: pages }, (_, page) =>
            chooseAlerts({ here: page === looked, elsewhere: looked !== -1 && page !== looked, finder: page === finder }, { sound: true, desktop: true }),
          );
          expect(choices.filter((choice) => choice.chime)).toHaveLength(1);
          expect(choices.filter((choice) => choice.desktop)).toHaveLength(looked === -1 ? 1 : 0);
          expect(choices.filter((choice) => choice.notice)).toHaveLength(looked === -1 ? 0 : 1);
        }
      }
    }
  });
});
