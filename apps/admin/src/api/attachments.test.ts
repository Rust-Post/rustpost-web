import { describe, expect, it } from "vitest";
import { cleanExtension, parseExtensions } from "./attachments.ts";

describe("extensions as the form reads them", () => {
  it("checks ASCII before lower-casing, as the server does: the Kelvin sign is not k", () => {
    expect(cleanExtension("K")).toBeNull();
    expect(cleanExtension(" .EXE ")).toBe("exe");
    expect(parseExtensions(".EXE, Km js")).toEqual({ extensions: ["exe", "js"], invalid: "Km" });
  });

  it("parses a long paste in linear time (CodeRabbit 4985911374)", () => {
    const tokens = Array.from({ length: 100_000 }, (_, index) => `t${index.toString(36)}`);
    const started = performance.now();
    const { extensions, invalid } = parseExtensions(`${tokens.join(", ")}, ${tokens[0]}`);
    // Quadratic, this takes seconds; linear, a few tens of milliseconds even on a slow runner.
    expect(performance.now() - started).toBeLessThan(1500);
    expect(extensions).toHaveLength(100_000);
    expect(extensions[0]).toBe(tokens[0]);
    expect(invalid).toBeNull();
  });
});
