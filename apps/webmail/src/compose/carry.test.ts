import { describe, expect, it } from "vitest";
import { downloadTimeLimit, inMessageOrder } from "./carry.ts";

describe("inMessageOrder", () => {
  const file = (name: string) => `file:${name}`;

  it("keeps a file before an image that comes after it in the message", () => {
    // [file6, image6] with room for one: the file was first, so it must stay first.
    expect(inMessageOrder(["report.pdf", "chart.png"], ["chart.png"], ["image:chart.png"], file)).toEqual(["file:report.pdf", "image:chart.png"]);
  });

  it("puts each image in its place among the files, and the ones only in the body after them", () => {
    const attachments = ["a.png", "b.pdf", "c.png", "d.pdf"];
    const referenced = ["a.png", "c.png", "body.png"];
    const images = ["image:a", "image:c", "image:body"];
    expect(inMessageOrder(attachments, referenced, images, file)).toEqual(["image:a", "file:b.pdf", "image:c", "file:d.pdf", "image:body"]);
  });

  it("leaves out the files that are not carried, and keeps the images", () => {
    expect(inMessageOrder(["a.pdf", "b.png"], ["b.png"], ["image:b"], () => null)).toEqual(["image:b"]);
  });

  it("carries once an inline image listed both as an attachment and in the body, as two objects (review D2)", () => {
    const asAttachment = { partId: "3", name: "logo.png" };
    const inBody = { partId: "3", name: "logo.png" };
    const report = { partId: "2", name: "report.pdf" };
    const ordered = inMessageOrder([report, asAttachment], [asAttachment, inBody], ["image:first", "image:second"], (part) => `file:${part.name}`, (part) => part.partId);
    expect(ordered).toEqual(["file:report.pdf", "image:first"]);
  });
});

describe("downloadTimeLimit", () => {
  it("gives a carried part a minute, and a second more for each 100 kB", () => {
    expect(downloadTimeLimit(0)).toBe(60_000);
    expect(downloadTimeLimit(100_001)).toBe(62_000);
    expect(downloadTimeLimit(45_000_000)).toBe(510_000);
  });
});
