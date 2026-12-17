import { describe, expect, it } from "vitest";
import { fileSize, initials, listDate } from "./format.ts";
import { folderTree, sortMailboxes, subtreeIds, visibleFolders } from "./folders.tsx";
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
    expect(fileSize(48_213, "en")).toBe("48 kB");
    expect(fileSize(1_284_330, "es")).toBe("1,3 MB");
    expect(fileSize(50_000_000, "en")).toBe("50 MB");
    expect(initials({ name: "Lucía Fernández", email: "x" })).toBe("LF");
    expect(initials({ name: null, email: "ops@rustpost.test" })).toBe("O");
  });

  it("puts special folders first in a fixed order, then the rest by name", () => {
    const sorted = sortMailboxes([...mailboxes()].reverse(), "en").map((mailbox) => mailbox.role ?? mailbox.name);
    // The notes folder ("IA") comes after the special folders, before the user's.
    expect(sorted).toEqual(["inbox", "drafts", "sent", "archive", "junk", "trash", "IA", "Clientes", "Proyectos", "Receipts"]);
  });

  it("builds the folder tree with subfolders under their parent and hides collapsed ones", () => {
    const tree = folderTree(mailboxes(), "en");
    const names = (collapsed: string[]) => visibleFolders(tree, new Set(collapsed)).map((node) => `${node.depth}:${node.mailbox.role ?? node.mailbox.name}`);
    expect(names([])).toEqual(["0:inbox", "0:drafts", "0:sent", "0:archive", "0:junk", "0:trash", "0:IA", "0:Proyectos", "1:Clientes", "0:Receipts"]);
    expect(names(["Mp0r7y"])).not.toContain("1:Clientes");
    expect([...subtreeIds(mailboxes(), "Mp0r7y")].sort()).toEqual(["Mc1l3n", "Mp0r7y"]);
  });
});
