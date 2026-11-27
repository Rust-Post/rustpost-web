import { describe, expect, it } from "vitest";
import { fileSize, initials, listDate } from "./format.ts";
import { sortMailboxes } from "./folders.tsx";
import { mailboxes } from "../mock/data.ts";

describe("listDate", () => {
  const now = new Date(2026, 10, 25, 15, 0);
  it("shows the time today, a relative word yesterday, the weekday this week", () => {
    expect(listDate(new Date(2026, 10, 25, 9, 5).toISOString(), "en", now)).toBe("9:05 AM");
    expect(listDate(new Date(2026, 10, 24, 9, 5).toISOString(), "en", now)).toBe("Yesterday");
    expect(listDate(new Date(2026, 10, 24, 9, 5).toISOString(), "es", now)).toBe("Ayer");
    expect(listDate(new Date(2026, 10, 21, 9, 5).toISOString(), "en", now)).toBe("Sat");
  });
  it("shows day and month this year and a short date before", () => {
    expect(listDate(new Date(2026, 1, 3).toISOString(), "en", now)).toBe("Feb 3");
    expect(listDate(new Date(2025, 1, 3).toISOString(), "en", now)).toBe("2/3/25");
  });
});

describe("helpers", () => {
  it("formats sizes and initials", () => {
    expect(fileSize(48_213, "en")).toBe("47 kB");
    expect(fileSize(1_284_330, "es")).toBe("1,2 MB");
    expect(initials({ name: "Lucía Fernández", email: "x" })).toBe("LF");
    expect(initials({ name: null, email: "ops@rustmail.test" })).toBe("O");
  });

  it("puts special folders first in a fixed order, then the rest by name", () => {
    const sorted = sortMailboxes([...mailboxes()].reverse(), "en").map((mailbox) => mailbox.role ?? mailbox.name);
    expect(sorted).toEqual(["inbox", "drafts", "sent", "archive", "junk", "trash", "Proyectos", "Receipts"]);
  });
});
