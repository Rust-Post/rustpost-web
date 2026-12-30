import { describe, expect, it } from "vitest";
import { ImageError, dataUrlBytes, fit, prepareImage, sizeSvg } from "./image.ts";

const BOX = { width: 900, height: 288 };
const svg = (attributes: string) => `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}><path d="M0 0h1"/></svg>`;
const attributes = (text: string) => {
  const root = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
  return ["width", "height", "viewBox"].map((name) => root.getAttribute(name));
};

describe("preparing an image", () => {
  it("fits pictures without enlarging or distorting them", () => {
    expect(fit({ width: 1800, height: 288 }, BOX, false)).toEqual({ width: 900, height: 144 });
    expect(fit({ width: 90, height: 28 }, BOX, false)).toEqual({ width: 90, height: 28 });
    expect(fit({ width: 90, height: 28 }, BOX, true)).toEqual({ width: 900, height: 280 });
    expect(fit({ width: 5000, height: 1 }, BOX, false)).toEqual({ width: 900, height: 1 });
  });

  it("sizes an SVG from its viewBox or its own size", () => {
    expect(attributes(sizeSvg(svg('viewBox="0 0 100 20"'), BOX))).toEqual(["900", "180", "0 0 100 20"]);
    expect(attributes(sizeSvg(svg('width="50px" height="50"'), BOX))).toEqual(["288", "288", "0 0 50 50"]);
    expect(attributes(sizeSvg(svg('width="100%" height="100%" viewBox="0,0,10,10"'), BOX))).toEqual(["288", "288", "0,0,10,10"]);
  });

  it("understands absolute units", () => {
    for (const length of ["1in", "2.54cm", "25.4mm", "101.6Q", "72pt", "6pc", " 96PX ", "+96", "9.6e1"]) {
      const [width, height, viewBox] = attributes(sizeSvg(svg(`width="${length}" height="${length}"`), BOX));
      expect([width, height], length).toEqual(["288", "288"]);
      for (const side of viewBox!.split(" ").slice(2)) expect(Number(side), length).toBeCloseTo(96, 6);
    }
    expect(attributes(sizeSvg(svg('width="1in" height="0.5in"'), BOX))).toEqual(["576", "288", "0 0 96 48"]);
  });

  it("refuses an SVG without a size, and what is no SVG", () => {
    for (const text of [svg(""), svg('width="100%" height="100%"'), svg('width="2em" height="2em"'), svg('width="1.2.3" height="1"'), svg('width="0in" height="1in"'), "<html/>", "not xml", "<svg"]) expect(() => sizeSvg(text, BOX)).toThrow(ImageError);
  });

  it("refuses other types and huge files before reading them", async () => {
    await expect(prepareImage(new Blob(["x"], { type: "application/pdf" }), "logo")).rejects.toMatchObject({ reason: "type" });
    const huge = { type: "image/png", size: 11 * 1024 * 1024 } as Blob;
    await expect(prepareImage(huge, "logo")).rejects.toMatchObject({ reason: "size" });
  });

  it("counts the bytes of a data URL", () => {
    for (const text of ["", "a", "ab", "abc", "abcd"]) expect(dataUrlBytes(`data:image/png;base64,${btoa(text)}`)).toBe(text.length);
  });
});
