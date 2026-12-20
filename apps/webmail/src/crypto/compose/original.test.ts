import type { Email } from "@rustpost/jmap-client";
import { afterEach, describe, expect, it } from "vitest";
import { clearReadCache, storeRead } from "../reading/cache.ts";
import type { ReadReport } from "../reading/pipeline.ts";
import { protectedOriginal } from "./original.ts";

afterEach(() => clearReadCache());

const email = { id: "E1", security: "pgp-encrypted", keywords: {}, mailboxIds: {} } as unknown as Email;

describe("protected original", () => {
  it("carries decrypted inline images under new Content-IDs", () => {
    const image = { partId: "2", blobId: null, size: 3, name: "logo.png", type: "image/png", charset: null, disposition: "inline", cid: "<Logo\u0085X@Example>" };
    storeRead("E1", { encrypted: true, innerHeaders: [], email, parts: [{ part: image, data: new Uint8Array([1, 2, 3]) }] } as unknown as ReadReport);
    const { localParts } = protectedOriginal(email);
    const carried = localParts!.inline.get("logo\u0085x@example")!;
    expect(carried.cid).toMatch(/^[a-zA-Z0-9]+@rustpost$/);
    expect(localParts!.pending).toEqual([expect.objectContaining({ inline: true, cid: carried.cid, previewUrl: carried.url, name: "logo.png" })]);
  });

  it("says with which type the stored message held its parts, when it was encrypted (issue #43)", () => {
    expect(protectedOriginal({ ...email, security: "smime-encrypted" } as Email, true).heldEncrypted).toBeUndefined(); // not decrypted here
    storeRead("E1", { encrypted: true, innerHeaders: [], email, parts: [] } as unknown as ReadReport);
    expect(protectedOriginal({ ...email, security: "smime-encrypted" } as Email, true).heldEncrypted).toBe("smime");
    expect(protectedOriginal(email, true).heldEncrypted).toBe("openpgp");
    storeRead("E1", { encrypted: false, signature: { status: "valid" }, innerHeaders: [], email, parts: [] } as unknown as ReadReport);
    expect(protectedOriginal({ ...email, security: "pgp-signed" } as Email, true).heldEncrypted).toBeUndefined();
  });

  it("keeps a signed message that is opened as a draft signed, without a draft marker", () => {
    const signed = { ...email, security: "smime-signed" } as Email;
    expect(protectedOriginal(signed, true).protection).toEqual({ sign: true, cryptoType: "smime" });
    expect(protectedOriginal(signed).protection).toEqual({});
    storeRead("E1", { encrypted: true, signature: { status: "valid" }, innerHeaders: [], email, parts: [] } as unknown as ReadReport);
    expect(protectedOriginal(email, true).protection).toEqual({ encrypt: true, cryptoType: "openpgp", sign: true });
    expect(protectedOriginal(email).protection).toEqual({ encrypt: true, cryptoType: "openpgp" });
  });
});
