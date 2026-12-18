import type { Email, EmailBodyPart } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { inlineParts } from "./body.ts";

const part = (partId: string, extra: Partial<EmailBodyPart> = {}): EmailBodyPart =>
  ({ partId, blobId: `B${partId}`, size: 2, name: null, type: "image/png", charset: null, disposition: "inline", cid: null, ...extra }) as EmailBodyPart;

describe("inlineParts", () => {
  it("lists once an image that is both an attachment and part of the HTML body (RFC 8621 4.1.4)", () => {
    const html = part("1", { type: "text/html" });
    const logo = { cid: "<logo@example.org>" };
    const email = {
      attachments: [part("2", logo)],
      htmlBody: [html, part("2", logo)],
      bodyValues: { "1": { value: '<img src="cid:logo@example.org">', isEncodingProblem: false, isTruncated: false } },
    } as unknown as Email;
    expect(inlineParts(email).map((found) => found.partId)).toEqual(["2"]);
  });
});
