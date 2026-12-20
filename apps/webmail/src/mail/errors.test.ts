import { i18n } from "@lingui/core";
import type { SetError } from "@rustpost/jmap-client";
import { afterEach, describe, expect, it } from "vitest";
import { activateLocale } from "../i18n/i18n.tsx";
import { attachmentRefusal, sendErrorText, type RefusalReason } from "./errors.ts";

/** A `forbiddenToSend` with the refusal's data (docs/attachments.md section 3); the description is only for people. */
const refused = (reason: RefusalReason, path: string[], description = "attachment type not allowed: misleading.txt"): SetError =>
  ({ type: "forbiddenToSend", description, attachmentRefusal: { reason, path } }) as SetError;
const text = (error: SetError) => sendErrorText(error, i18n);
/** A name as the text quotes it: isolated in its own direction (U+2068 … U+2069). */
const q = (name: string) => `"\u2068${name}\u2069"`;

afterEach(async () => {
  await activateLocale("en");
});

describe("attachmentRefusal", () => {
  it("reads the data, never the description", () => {
    expect(attachmentRefusal(refused("unchecked", ["broken.zip"]))).toEqual({ reason: "unchecked", path: ["broken.zip"] });
    expect(attachmentRefusal(refused("encrypted", []))).toEqual({ reason: "encrypted", path: [] });
  });

  it("ignores data in another shape, and other errors", () => {
    const odd = (data: unknown) => attachmentRefusal({ type: "forbiddenToSend", attachmentRefusal: data } as SetError);
    expect(odd({ reason: "virus", path: ["a"] })).toBeNull();
    expect(odd({ reason: "type", path: "a.exe" })).toBeNull();
    expect(odd({ reason: "type", path: [1] })).toBeNull();
    expect(odd(null)).toBeNull();
    expect(attachmentRefusal({ type: "forbiddenFrom", attachmentRefusal: { reason: "type", path: ["a.exe"] } } as SetError)).toBeNull();
  });
});

describe("sendErrorText", () => {
  it("names the file for each reason", () => {
    expect(text(refused("type", ["factura.pdf.exe"]))).toBe(
      `The message was not sent: ${q("factura.pdf.exe")} is a type of file that isn't allowed, such as a program or a script. Remove it and send again.`,
    );
    expect(text(refused("encrypted", ["payslip.7z"]))).toContain(`${q("payslip.7z")} is a password-protected archive`);
    const unchecked = text(refused("unchecked", ["broken.zip"]));
    expect(unchecked).toContain(`${q("broken.zip")} couldn't be checked for dangerous files, for example because it is a damaged or unusual archive`);
    expect(unchecked).not.toContain("not allowed to send");
  });

  it("names the innermost entry and the attachment to remove, whatever the names hold", () => {
    expect(text(refused("type", ["photos.zip", "run.js"]))).toBe(
      `The message was not sent: ${q("run.js")}, inside ${q("photos.zip")}, is a type of file that isn't allowed, such as a program or a script. Remove ${q("photos.zip")} and send again.`,
    );
    // Names with " (contains " and parentheses of their own are taken as they are.
    // Every archive of the chain is named, innermost first (review C); the outermost is the one to remove.
    expect(text(refused("type", ["a (contains b).zip", "inner.zip", "setup (1).exe"]))).toBe(
      `The message was not sent: ${q("setup (1).exe")}, inside ${q("inner.zip")}, inside ${q("a (contains b).zip")}, is a type of file that isn't allowed, such as a program or a script. Remove ${q("a (contains b).zip")} and send again.`,
    );
  });

  it("keeps a right-to-left override inside its name, so it can't reorder the sentence (review 4)", () => {
    // Direction controls inside a name are dropped; the name is shown in its own isolate.
    for (const [sly, shown] of [
      ["invoice\u202Etxt.exe", "invoicetxt.exe"],
      // A stray isolate end and an override (review D2): the name can't leave its isolate.
      ["a\u2069\u202Eexe.txt", "aexe.txt"],
      // A stray isolate start, and marks.
      ["b\u2068c\u200F\u200E\u061C.exe", "bc.exe"],
    ]) {
      const said = text(refused("type", [sly!]));
      expect(said).toContain(q(shown!));
      // Outside the isolates, nothing about direction; inside, nothing but the name.
      expect(said.replace(/\u2068[^\u2068\u2069]*\u2069/g, "")).not.toMatch(/[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/);
      expect(said.match(/\u2068/g)).toHaveLength(said.match(/\u2069/g)!.length);
    }
  });

  it("says a name left empty or blank by its direction controls has no name (review C)", () => {
    expect(text(refused("encrypted", ["photos.zip", "\u2066\u202E"]))).toContain(`a file without a name, inside ${q("photos.zip")}`);
    expect(text(refused("type", [" \u200F "]))).toContain("an attachment without a name is a type of file");
    expect(text(refused("type", ["a.zip", "", "run.js"]))).toContain(`${q("run.js")}, inside an archive without a name, inside ${q("a.zip")}`);
    for (const said of [text(refused("type", ["\u202E"])), text(refused("type", ["a.zip", "  "]))]) expect(said).not.toContain('"\u2068\u2069"');
  });

  it("says a name made only of invisible format characters or white space has no name (review D2)", () => {
    for (const invisible of ["\u200B", "\uFEFF", "\u200C\u200D", "\u2060", " \u200B\t", "\u202E\u200B"]) {
      expect(text(refused("type", [invisible]))).toContain("an attachment without a name is a type of file");
      expect(text(refused("type", ["a.zip", invisible]))).toContain(`a file without a name, inside ${q("a.zip")}`);
    }
    // A joiner inside a real name is kept: only names with nothing visible are unnamed.
    expect(text(refused("type", ["a\u200Db.exe"]))).toContain(q("a\u200Db.exe"));
  });

  it("says a name with nothing visible has no name, whatever is invisible in it (review D5)", () => {
    for (const blank of ["\u0001", "\u3164", "\u115F", "\u1160", "\uFFA0", "\u2800", "\u034F", "\u20DD", "\u3000", "\u2028"]) {
      expect(text(refused("type", [blank]))).toContain("an attachment without a name is a type of file");
    }
    // A real name with joiners and combining marks stays as it is.
    expect(text(refused("type", ["\u0915\u094D\u200D\u0937.exe"]))).toContain(q("\u0915\u094D\u200D\u0937.exe"));
  });

  it("says a name made only of default-ignorable code points has no name, unassigned ones included (review 10)", () => {
    for (const blank of ["\u2065", "\uFFF0", "\u{E0080}", "\u{E01F0}", "\u2065\u{E0080}\uFFF0"]) {
      expect(text(refused("type", [blank]))).toContain("an attachment without a name is a type of file");
    }
  });

  it("names the outermost attachment without a name with its article, three levels down (review guard)", () => {
    const said = text(refused("type", ["", "b.zip", "run.js"]));
    expect(said).toContain(`${q("run.js")}, inside ${q("b.zip")}, inside an attachment without a name`);
    expect(said).toContain("Remove the attachment without a name and send again.");
  });

  it("names the attachment to remove with the article it needs when it has no name", () => {
    expect(text(refused("type", ["", "run.js"]))).toContain("Remove the attachment without a name and send again.");
  });

  it("says when a file or an attachment has no name", () => {
    expect(text(refused("unchecked", [""]))).toContain("an attachment without a name couldn't be checked");
    expect(text(refused("type", ["", "run.js"]))).toContain(`${q("run.js")}, inside an attachment without a name, is a type of file`);
    expect(text(refused("encrypted", ["photos.zip", ""]))).toContain(`a file without a name, inside ${q("photos.zip")}, is a password-protected archive`);
  });

  it("speaks of the message itself for an empty path", () => {
    expect(text(refused("unchecked", []))).toBe(
      "The message was not sent: it couldn't be checked for dangerous files, for example because it has too many parts. Remove some attachments and send again.",
    );
    expect(text(refused("type", []))).toMatch(/^The message was not sent because of one of its attachments/);
  });

  it("shows a long name whole: the data is not cut, unlike the description", () => {
    const long = `${"quarterly-report-".repeat(14)}final.exe`;
    expect(long.length).toBeGreaterThan(64);
    expect(text(refused("type", [long], `attachment type not allowed: ${long.slice(0, 61)}...`))).toContain(q(long));
  });

  it("without the data, says an attachment was refused when the description is the server's, and otherwise what it said before", () => {
    const plain = (description?: string) => text({ type: "forbiddenToSend", ...(description === undefined ? {} : { description }) });
    for (const description of ["attachment type not allowed: run.exe", "5.7.1 password-protected archive not allowed: a.zip", "attachment could not be checked: a.zip"]) {
      expect(plain(description)).toMatch(/^The message was not sent because of one of its attachments/);
    }
    // The message itself could not be checked: not told to remove an attachment (review suspicion).
    for (const description of ["attachment could not be checked: the message", "5.7.1 attachment could not be checked: the message"]) {
      expect(plain(description)).toBe(
        "The message was not sent: it couldn't be checked for dangerous files, for example because it has too many parts. Remove some attachments and send again.",
      );
    }
    expect(plain("This account may not send")).toBe("Your account is not allowed to send mail. Contact your administrator.");
    // Data with a reason this client doesn't know (review 7): still about an attachment.
    const later = { type: "forbiddenToSend", description: "something new", attachmentRefusal: { reason: "virus", path: ["a.doc"] } } as SetError;
    expect(text(later)).toMatch(/^The message was not sent because of one of its attachments/);
    expect(plain()).toBe("Your account is not allowed to send mail. Contact your administrator.");
  });

  it("is all Spanish in Spanish, without the server's English words", async () => {
    await activateLocale("es");
    const texts = [
      refused("type", ["photos.zip", "run.js"]),
      refused("type", ["", "run.js"]),
      refused("encrypted", ["a.zip", "b.zip", ""]),
      refused("type", ["a.zip", "", "run.js"]),
      refused("unchecked", ["broken.zip"]),
      refused("unchecked", []),
      refused("unchecked", [""]),
      { type: "forbiddenToSend", description: "attachment type not allowed: run.exe" } as SetError,
    ].map(text);
    expect(texts[0]).toBe(
      "El mensaje no se envió: «\u2068run.js\u2069», dentro de «\u2068photos.zip\u2069», es un tipo de archivo que no está permitido, como un programa o un script. Quita «\u2068photos.zip\u2069» y vuelve a enviarlo.",
    );
    expect(texts[1]).toContain("Quita el adjunto sin nombre y vuelve a enviarlo.");
    // The whole chain, in Spanish too.
    expect(texts[2]).toContain("un archivo sin nombre, dentro de «\u2068b.zip\u2069», dentro de «\u2068a.zip\u2069»");
    for (const spanish of texts) {
      expect(spanish).toMatch(/^El mensaje no se envió/);
      expect(spanish).not.toMatch(/contains|unnamed attachment|the message|not allowed|without a name/);
      // One verb for checking, as everywhere in the webmail.
      expect(spanish).not.toMatch(/revis/);
    }
    // The generic text asks to remove the attachment, not "that" one (none was named).
    expect(texts[7]).toContain("Quita el adjunto y vuelve a enviarlo.");
  });

  it("keeps quotation marks in a name from closing the quote around it (review 9)", async () => {
    // A name can hold double quotation marks of any style: each becomes the single mark of its style.
    expect(text(refused("type", ['say "hi".exe']))).toContain(q("say 'hi'.exe"));
    expect(text(refused("type", ["\u201Cx\u201D \u201Ey\u201F.exe"]))).toContain(q("\u2018x\u2019 \u201Ay\u201B.exe"));
    expect(text(refused("type", ["\uFF02z\uFF02.exe"]))).toContain(q("\uFF07z\uFF07.exe"));
    // Spanish quotes names with « »: one in a name can't end the quote either.
    await activateLocale("es");
    expect(text(refused("type", ["a.zip", "\u00ABb\u00BB.js"]))).toContain("«\u2068\u2039b\u203A.js\u2069», dentro de «\u2068a.zip\u2069»");
    // Single marks are no quote of the sentence: they stay.
    expect(text(refused("type", ["it's.exe"]))).toContain("«\u2068it's.exe\u2069»");
  });
});
