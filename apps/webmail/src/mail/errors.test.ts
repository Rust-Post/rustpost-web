import { describe, expect, it } from "vitest";
import { blockedAttachment } from "./errors.ts";

describe("blockedAttachment", () => {
  it("reads the file of the server's refusal (docs/attachments.md section 3)", () => {
    expect(blockedAttachment({ type: "forbiddenToSend", description: "attachment type not allowed: factura.pdf.exe" })).toEqual({
      reason: "type",
      name: "factura.pdf.exe",
    });
    expect(blockedAttachment({ type: "forbiddenToSend", description: "5.7.1 attachment type not allowed: photos.zip (contains run.js)" })).toEqual({
      reason: "type",
      name: "photos.zip (contains run.js)",
    });
    expect(blockedAttachment({ type: "forbiddenToSend", description: "password-protected archive not allowed: payslip.7z" })).toEqual({
      reason: "encrypted",
      name: "payslip.7z",
    });
  });

  it("leaves other refusals alone", () => {
    expect(blockedAttachment({ type: "forbiddenToSend", description: "This account may not send" })).toBeNull();
    expect(blockedAttachment({ type: "forbiddenToSend" })).toBeNull();
    expect(blockedAttachment({ type: "forbiddenFrom", description: "attachment type not allowed: a.exe" })).toBeNull();
  });
});
