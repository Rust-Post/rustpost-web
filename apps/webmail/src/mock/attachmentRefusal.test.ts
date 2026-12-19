import { describe, expect, it } from "vitest";
import { attachmentRefusalOf } from "./server.ts";

/** The mock's refusal of a file by its name (docs/attachments.md section 3, as the mock simulates it). */
describe("mock server: attachment refusals", () => {
  const data = (name: string) => (attachmentRefusalOf(name) as { attachmentRefusal?: unknown } | null)?.attachmentRefusal ?? null;

  it("refuses a locked or damaged archive for itself, before what it would hold (CodeRabbit 4985911417)", () => {
    expect(data("locked-with-run.js.zip")).toEqual({ reason: "encrypted", path: ["locked-with-run.js.zip"] });
    expect(data("damaged-with-run.js.zip")).toEqual({ reason: "unchecked", path: ["damaged-with-run.js.zip"] });
  });

  it("names the entry of a readable archive, and the file itself otherwise", () => {
    expect(data("photos-with-run.js.zip")).toEqual({ reason: "type", path: ["photos-with-run.js.zip", "run.js"] });
    expect(data("factura.pdf.exe")).toEqual({ reason: "type", path: ["factura.pdf.exe"] });
    expect(data("photos.zip")).toBeNull();
  });
});
