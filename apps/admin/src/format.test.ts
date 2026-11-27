import { describe, expect, it } from "vitest";
import { bytesToQuota, formatBytes, formatDuration } from "./format.ts";
import { parseQuota } from "./users/fields.tsx";
import { generatePassword, passwordStrength } from "./users/password.ts";

describe("format", () => {
  it("formats bytes with Intl units in binary steps", () => {
    expect(formatBytes(0, "en")).toBe("0 bytes");
    expect(formatBytes(1536, "en")).toBe("1.5 kB");
    expect(formatBytes(5 * 1024 ** 3, "en")).toBe("5 GB");
    expect(formatBytes(151.4 * 1024 **3, "en")).toBe("151 GB");
    expect(formatBytes(1536, "es")).toBe("1,5 kB");
  });

  it("formats uptime as the two largest units", () => {
    expect(formatDuration(3 * 86_400 + 7 * 3600 + 42 * 60, "en")).toBe("3 days, 7 hours");
    expect(formatDuration(90, "en")).toBe("1 minute");
    expect(formatDuration(5, "en")).toBe("0 minutes");
    expect(formatDuration(3600, "es")).toBe("1 hora");
  });

  it("converts quotas both ways", () => {
    expect(parseQuota("", "GB")).toBeNull();
    expect(parseQuota("2,5", "GB")).toBe(2.5 * 1024 ** 3);
    expect(parseQuota("500", "MB")).toBe(500 * 1024 ** 2);
    expect(parseQuota("abc", "GB")).toBeNaN();
    expect(bytesToQuota(10 * 1024 ** 3)).toEqual({ amount: "10", unit: "GB" });
    expect(bytesToQuota(300 * 1024 ** 2)).toEqual({ amount: "300", unit: "MB" });
  });
});

describe("passwords", () => {
  it("rates strength, with the server's minimum as the first step", () => {
    expect(passwordStrength("")).toBe(0);
    expect(passwordStrength("abc123")).toBe(1);
    expect(passwordStrength("abcdefghij")).toBe(2);
    expect(passwordStrength("Abcdefgh1234")).toBe(3);
    expect(passwordStrength("correct horse battery staple")).toBe(4);
    expect(passwordStrength("aaaaaaaaaaaaaaaa")).toBe(2);
  });

  it("generates passwords from the CSPRNG without look-alike characters", () => {
    const password = generatePassword(32);
    expect(password).toHaveLength(32);
    expect(password).not.toMatch(/[0O1lI]/);
    expect(generatePassword()).not.toBe(generatePassword());
  });
});
