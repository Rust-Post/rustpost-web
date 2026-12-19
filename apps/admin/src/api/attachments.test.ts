import { describe, expect, it } from "vitest";
import { cleanExtension, parseExtensions } from "./attachments.ts";

describe("extensions as the form reads them", () => {
  it("checks ASCII before lower-casing, as the server does: the Kelvin sign is not k", () => {
    expect(cleanExtension("K")).toBeNull();
    expect(cleanExtension(" .EXE ")).toBe("exe");
    expect(parseExtensions(".EXE, Km js")).toEqual({ extensions: ["exe", "js"], invalid: "Km" });
  });
});
