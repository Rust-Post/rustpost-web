import { i18n } from "@lingui/core";
import { afterEach, describe, expect, it } from "vitest";
import { activateLocale } from "../i18n/i18n.tsx";
import { attachmentRefusal, refusalMessage, sendErrorMessage, type AttachmentRefusal } from "./errors.ts";

const refused = (description: string) => attachmentRefusal({ type: "forbiddenToSend", description });

afterEach(async () => {
  await activateLocale("en");
});

describe("attachmentRefusal", () => {
  it("reads the three texts of docs/attachments.md section 3, with or without the SMTP code", () => {
    expect(refused("attachment type not allowed: factura.pdf.exe")).toEqual({ reason: "type", attachment: "factura.pdf.exe", entry: null, message: false });
    expect(refused("5.7.1 password-protected archive not allowed: payslip.7z")).toEqual({
      reason: "encrypted",
      attachment: "payslip.7z",
      entry: null,
      message: false,
    });
    expect(refused("attachment could not be checked: broken.zip")).toEqual({ reason: "unchecked", attachment: "broken.zip", entry: null, message: false });
  });

  it("reads the chain of archives down to the entry", () => {
    expect(refused("attachment type not allowed: photos.zip (contains run.js)")).toMatchObject({ attachment: "photos.zip", entry: "run.js" });
    expect(refused("attachment type not allowed: a.zip (contains b.zip (contains run.js))")).toMatchObject({ attachment: "a.zip", entry: "run.js" });
    // A name with parentheses of its own is still one name.
    expect(refused("attachment type not allowed: setup (1).exe")).toMatchObject({ attachment: "setup (1).exe", entry: null });
  });

  it("knows the names the server uses for an attachment without a name and for the message", () => {
    expect(refused("attachment could not be checked: unnamed attachment")).toEqual({ reason: "unchecked", attachment: null, entry: null, message: false });
    expect(refused("attachment type not allowed: unnamed attachment (contains run.js)")).toEqual({ reason: "type", attachment: null, entry: "run.js", message: false });
    expect(refused("attachment could not be checked: the message")).toEqual({ reason: "unchecked", attachment: null, entry: null, message: true });
  });

  it("leaves other refusals alone", () => {
    expect(refused("This account may not send")).toBeNull();
    expect(refused("attachment type not allowed: ")).toBeNull();
    expect(attachmentRefusal({ type: "forbiddenToSend" })).toBeNull();
    expect(attachmentRefusal({ type: "forbiddenFrom", description: "attachment type not allowed: a.exe" })).toBeNull();
  });
});

describe("refusalMessage", () => {
  const text = (refusal: AttachmentRefusal | null) => i18n._(refusalMessage(refusal!));

  it("names the entry and the archive it is in, and never says the account may not send", () => {
    expect(text(refused("attachment type not allowed: photos.zip (contains run.js)"))).toBe(
      'The message was not sent: "run.js", inside "photos.zip", is a type of file that isn\'t allowed, such as a program or a script. Remove "photos.zip" and send again.',
    );
    const unchecked = i18n._(sendErrorMessage({ type: "forbiddenToSend", description: "attachment could not be checked: broken.zip" }));
    expect(unchecked).toContain('"broken.zip" couldn\'t be checked for dangerous files');
    expect(unchecked).not.toContain("not allowed to send");
    expect(text(refused("attachment could not be checked: the message"))).toContain("it couldn't be checked for dangerous files");
    expect(text(refused("password-protected archive not allowed: unnamed attachment"))).toContain("an attachment without a name is a password-protected archive");
  });

  it("is all Spanish in Spanish, without the server's English words", async () => {
    await activateLocale("es");
    const texts = [
      "attachment type not allowed: photos.zip (contains run.js)",
      "attachment type not allowed: unnamed attachment (contains run.js)",
      "password-protected archive not allowed: a.zip (contains b.zip (contains secret.7z))",
      "attachment could not be checked: broken.zip",
      "attachment could not be checked: the message",
      "attachment could not be checked: unnamed attachment",
    ].map((description) => text(refused(description)));
    expect(texts[0]).toBe(
      "El mensaje no se envió: «run.js», dentro de «photos.zip», es un tipo de archivo que no está permitido, como un programa o un script. Quita «photos.zip» y vuelve a enviarlo.",
    );
    for (const spanish of texts) {
      expect(spanish).toMatch(/^El mensaje no se envió/);
      expect(spanish).not.toMatch(/contains|unnamed attachment|the message|not allowed/);
    }
  });
});
