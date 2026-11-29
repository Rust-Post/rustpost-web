import type { ContactCard, LetterIndexEntry } from "@rustpost/jmap-client";
import { describe, expect, it, vi } from "vitest";
import { jumpTargets, letterAt, letterForKey, pagesFor, startsLetter, targetAt } from "./jump.ts";
import { contactName, contactSecondary, initialsOf, preferredEmail, resolveNameOrder, resolveSort, splitName } from "./names.ts";
import { ATTEMPTS, MAX_PHOTO_BYTES, PhotoError, centredCrop, checkSource, clampCrop, preparePhoto, renderPhoto, type CanvasLike, type PhotoEnvironment } from "./photo.ts";

const card = (fields: Partial<ContactCard>): ContactCard => ({ id: "N1", uid: "urn:uuid:1", addressBookIds: { A1: true }, kind: "individual", ...fields });

describe("names and sort order per locale", () => {
  it("sorts by first name, except in family-first locales, unless the user chose", () => {
    expect(resolveSort("auto", "en")).toBe("given");
    expect(resolveSort("auto", "es")).toBe("given");
    expect(resolveSort("auto", "he")).toBe("given");
    for (const locale of ["hu", "ja-JP", "ko", "zh-Hant", "vi"]) expect(resolveSort("auto", locale)).toBe("surname");
    expect(resolveSort("given", "ja")).toBe("given");
    expect(resolveSort("surname", "en")).toBe("surname");
  });

  it("keeps a card's own display name unless the user picked an order", () => {
    const ana = card({ name: { components: [{ kind: "given", value: "Ana" }, { kind: "surname", value: "García" }], full: "Ana García López" } });
    expect(contactName(ana, resolveNameOrder("auto", "en"))).toBe("Ana García López");
    expect(contactName(ana, resolveNameOrder("auto", "ja"))).toBe("Ana García López");
    expect(contactName(ana, resolveNameOrder("surnameFirst", "en"))).toBe("García, Ana");
    expect(contactName(ana, resolveNameOrder("givenFirst", "hu"))).toBe("Ana García");
    expect(resolveNameOrder("auto", "hu")).toEqual({ order: "surnameFirst", explicit: false });
  });

  it("falls back to the parts, the organization, then the preferred address", () => {
    const order = resolveNameOrder("auto", "en");
    expect(contactName(card({ name: { components: [{ kind: "given", value: "Bo" }, { kind: "surname", value: "Lind" }] } }), order)).toBe("Bo Lind");
    expect(contactName(card({ organizations: { o1: { name: "3 Oaks Plumbing" } } }), order)).toBe("3 Oaks Plumbing");
    const emails = { e1: { address: "second@example.org" }, e2: { address: "first@example.org", pref: 1 } };
    expect(contactName(card({ emails }), order)).toBe("first@example.org");
    expect(preferredEmail(card({ emails }))).toBe("first@example.org");
    // An organization that is the name is not repeated as the secondary line.
    expect(contactSecondary(card({ name: { full: "3 Oaks Plumbing" }, organizations: { o1: { name: "3 Oaks Plumbing" } }, emails }))).toBe("first@example.org");
    expect(contactSecondary(card({ name: { full: "Bo Lind" }, organizations: { o1: { name: "Lind Design" } } }))).toBe("Lind Design");
  });

  it("splits a name at its last space and makes initials", () => {
    expect(splitName("Ana María  García")).toEqual({ given: "Ana María", surname: "García" });
    expect(splitName("Cher")).toEqual({ given: "Cher", surname: "" });
    expect(initialsOf("Ana María García")).toBe("AG");
    expect(initialsOf("ليلى حداد")).toBe("لح");
  });
});

const LETTERS: LetterIndexEntry[] = [
  { letter: "#", position: 0, count: 3 },
  { letter: "A", position: 3, count: 31 },
  { letter: "B", position: 34, count: 12 },
  { letter: "M", position: 46, count: 20 },
  { letter: "Ж", position: 66, count: 4 },
  { letter: "ل", position: 70, count: 2 },
];

describe("jump bar position math", () => {
  it("finds the letter of a position and the first card of each letter", () => {
    expect(letterAt(LETTERS, 0)?.letter).toBe("#");
    expect(letterAt(LETTERS, 33)?.letter).toBe("A");
    expect(letterAt(LETTERS, 34)?.letter).toBe("B");
    expect(letterAt(LETTERS, 71)?.letter).toBe("ل");
    expect(letterAt([], 5)).toBeNull();
    expect(startsLetter(LETTERS, 46)?.letter).toBe("M");
    expect(startsLetter(LETTERS, 47)).toBeNull();
  });

  it("asks for the pages a visible range needs, aligned to the page size", () => {
    expect(pagesFor(0, 20, 412)).toEqual([0]);
    expect(pagesFor(95, 130, 412)).toEqual([0, 100]);
    expect(pagesFor(390, 450, 412)).toEqual([300, 400]);
    expect(pagesFor(0, 10, 0)).toEqual([]);
  });

  it("gives every letter a button when there is room, else runs of letters", () => {
    expect(jumpTargets(LETTERS, 10).map((target) => target.label)).toEqual(["#", "A", "B", "M", "Ж", "ل"]);
    const grouped = jumpTargets(LETTERS, 3);
    expect(grouped.map((target) => [target.label, target.position, target.count])).toEqual([
      ["#–A", 0, 34],
      ["B–M", 34, 32],
      ["Ж–ل", 66, 6],
    ]);
    expect(targetAt(grouped, 50)?.label).toBe("B–M");
  });

  it("matches a typed letter accent- and case-insensitively, digits and symbols to #", () => {
    expect(letterForKey(LETTERS, "m")?.position).toBe(46);
    expect(letterForKey(LETTERS, "á")?.position).toBe(3);
    expect(letterForKey(LETTERS, "ж")?.position).toBe(66);
    expect(letterForKey(LETTERS, "3")?.position).toBe(0);
    expect(letterForKey(LETTERS, "z")).toBeNull();
    expect(letterForKey(LETTERS, "Enter")).toBeNull();
  });
});

/** A canvas stub that records draws and answers blobs of the sizes a table gives. */
function environment(sizes: (size: number, quality: number) => number, picture = { width: 1200, height: 800 }) {
  const draws: number[][] = [];
  const canvases: number[] = [];
  const env: PhotoEnvironment = {
    decode: vi.fn(async () => ({ ...picture, close: vi.fn() })),
    canvas: (width) => {
      canvases.push(width);
      const canvas: CanvasLike = {
        getContext: () => ({ drawImage: (_image, ...args: number[]) => void draws.push(args), fillRect: () => {}, fillStyle: "" }),
        toBlob: (callback, type, quality) => callback(new Blob([new Uint8Array(sizes(width, quality))], { type })),
      };
      return canvas;
    },
  };
  return { env, draws, canvases };
}

describe("photo resizing", () => {
  it("draws the centred square into 512 pixels and encodes JPEG at 0.85", async () => {
    const { env, draws, canvases } = environment(() => 90_000);
    const blob = await preparePhoto(new Blob(["x"], { type: "image/png" }), undefined, env);
    expect(blob.type).toBe("image/jpeg");
    expect(blob.size).toBe(90_000);
    expect(canvases).toEqual([512]);
    expect(draws[0]).toEqual([200, 0, 800, 800, 0, 0, 512, 512]);
  });

  it("retries at 0.7, then at 384 pixels, and gives up past that", async () => {
    const tried: string[] = [];
    const { env, canvases } = environment((size, quality) => {
      tried.push(`${size}@${quality}`);
      return size === 384 ? MAX_PHOTO_BYTES : MAX_PHOTO_BYTES + 1;
    });
    const blob = await renderPhoto({ width: 1000, height: 1000 }, { x: 0, y: 0, size: 1000 }, env);
    expect(blob.size).toBe(MAX_PHOTO_BYTES);
    expect(tried).toEqual(ATTEMPTS.map((attempt) => `${attempt.size}@${attempt.quality}`));
    expect(canvases).toEqual([512, 512, 384]);
    const failing = environment(() => MAX_PHOTO_BYTES + 1);
    await expect(renderPhoto({ width: 1000, height: 1000 }, { x: 0, y: 0, size: 1000 }, failing.env)).rejects.toMatchObject({ reason: "tooLarge" });
  });

  it("never scales a small picture up, and keeps crops inside the picture", async () => {
    const { env, canvases } = environment(() => 10_000, { width: 300, height: 200 });
    await preparePhoto(new Blob(["x"], { type: "image/jpeg" }), undefined, env);
    expect(canvases).toEqual([200]);
    expect(centredCrop({ width: 300, height: 200 })).toEqual({ x: 50, y: 0, size: 200 });
    expect(clampCrop({ x: 250, y: -10, size: 200 }, { width: 300, height: 200 })).toEqual({ x: 100, y: 0, size: 200 });
  });

  it("refuses anything that is not an image, and pictures over 20 MB", () => {
    expect(() => checkSource({ type: "application/pdf", size: 10 })).toThrow(PhotoError);
    expect(() => checkSource({ type: "image/jpeg", size: 21 * 1024 * 1024 })).toThrow(expect.objectContaining({ reason: "tooLarge" }));
    expect(() => checkSource({ type: "image/heic", size: 1000 })).not.toThrow();
  });
});
