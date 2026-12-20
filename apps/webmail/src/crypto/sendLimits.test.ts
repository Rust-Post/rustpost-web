import * as openpgp from "openpgp/lightweight";
import { describe, expect, it } from "vitest";
import { buildPayload, buildPgpEncrypted, buildPgpSigned, buildSmimeEnveloped, buildSmimeSigned, type MessageFields } from "./mime/build.ts";
import { encrypt, signDetached } from "./openpgp/index.ts";
import { encodedPart, protectedSize, type Protection } from "./sendLimits.ts";
import { encryptEnveloped, signDetached as smimeSign } from "./smime/cms.ts";
import { createTestCa } from "./testing/ca.ts";

const fields: MessageFields = {
  from: { name: "Ana", email: "ana@example.org" },
  to: [{ name: "Bo", email: "bo@example.org" }],
  cc: [],
  bcc: [],
  replyTo: [],
  subject: "Plans",
  date: new Date("2026-12-17T10:00:00Z"),
  messageId: "<m1@example.org>",
  inReplyTo: null,
  references: null,
};

/** Bytes that do not compress, as files usually are. */
function noise(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  for (let at = 0; at < n; at += 65_536) crypto.getRandomValues(bytes.subarray(at, Math.min(n, at + 65_536)));
  return bytes;
}

/** Builds for real the message that sendProtected would upload, with attachments of these sizes. */
/** `words` is the body's text, which goes out in text and in HTML. */
type Builder = (sizes: number[], words?: string, names?: (index: number) => string) => Promise<number>;

async function builders(): Promise<Record<string, { protection: Protection; build: Builder }>> {
  const { privateKey } = await openpgp.generateKey({ type: "ecc", curve: "curve25519Legacy", userIDs: [{ email: "ana@example.org" }], format: "object", config: { v6Keys: false } });
  const { publicKey: bo } = await openpgp.generateKey({ type: "ecc", curve: "curve25519Legacy", userIDs: [{ email: "bo@example.org" }], format: "object", config: { v6Keys: false } });
  const ca = await createTestCa();
  const ana = await ca.user("ana@example.org", { kind: "rsa" });
  const boCert = await ca.user("bo@example.org", { kind: "rsa" });
  const identity = { certificate: ana.der, chain: [ca.intermediate.der], privateKey: ana.privateKey };
  const payload = (sizes: number[], words = "Hello", names = (index: number) => `f${index}.bin`) =>
    buildPayload(fields, { text: words, html: `<p>${words}</p>`, attachments: sizes.map((size, index) => ({ name: names(index), type: "application/octet-stream", data: noise(size) })) }, { hp: "cipher", outerSubject: "[...]" });
  return {
    "OpenPGP, signed": {
      protection: { type: "openpgp", encrypt: false },
      build: async (sizes, words, names) => {
        const data = payload(sizes, words, names);
        return buildPgpSigned(fields, data, await signDetached(data, privateKey)).length;
      },
    },
    "OpenPGP, signed and encrypted": {
      protection: { type: "openpgp", encrypt: true },
      build: async (sizes, words, names) => buildPgpEncrypted(fields, await encrypt(payload(sizes, words, names), [bo, privateKey.toPublic()], privateKey)).length,
    },
    "S/MIME, signed": {
      protection: { type: "smime", encrypt: false },
      build: async (sizes, words, names) => {
        const data = payload(sizes, words, names);
        return buildSmimeSigned(fields, data, await smimeSign(data, identity)).length;
      },
    },
    "S/MIME, signed and encrypted": {
      protection: { type: "smime", encrypt: true },
      build: async (sizes, words, names) => {
        const data = payload(sizes, words, names);
        const signed = buildSmimeSigned(null, data, await smimeSign(data, identity));
        return buildSmimeEnveloped(fields, await encryptEnveloped(signed, [boCert.der, ana.der])).length;
      },
    },
  };
}

describe("the size of a signed or encrypted message (sendLimits)", () => {
  it("is never underestimated, and is close to the message built for real", async () => {
    const all = await builders();
    const small = [1_000_000, 300_000];
    const large = [3_000_000, 300_000, 1];
    const estimateNamed = (sizes: number[], names: (index: number) => string, protection: Protection) =>
      protectedSize(sizes.reduce((sum, size, index) => sum + encodedPart(size, names(index)), 0), protection);
    const estimate = (sizes: number[], protection: Protection) => protectedSize(sizes.reduce((sum, size) => sum + encodedPart(size), 0), protection);
    for (const [name, { protection, build }] of Object.entries(all)) {
      const [real, realLarge] = [await build(small), await build(large)];
      const [guess, guessLarge] = [estimate(small, protection), estimate(large, protection)];
      // Above it, by no more than the fixed allowances (the body, the headers, the signature and the keys).
      expect(guess, name).toBeGreaterThanOrEqual(real);
      expect(guessLarge, name).toBeGreaterThanOrEqual(realLarge);
      expect(guessLarge - realLarge, name).toBeLessThan(2_000_000);
      // Each attachment byte is counted as the message really grows with it: within 0.5 %.
      const grows = realLarge - real;
      expect(Math.abs(guessLarge - guess - grows) / grows, name).toBeLessThan(0.005);
      // Many small files with long names in another script: the headers of each part weigh more than its bytes.
      const many = Array.from({ length: 300 }, () => 10);
      const names = (index: number) => `${"ファイル名".repeat(20)}-${index}.bin`;
      const named = await build(many, undefined, names);
      expect(estimateNamed(many, names, protection), `${name}, many named files`).toBeGreaterThanOrEqual(named);
      // Each of them on its own, beyond what the allowance around them hides: what one part adds is never underestimated.
      const one = (await build([10, 10], undefined, names)) - (await build([10], undefined, names));
      expect(estimateNamed([10, 10], names, protection) - estimateNamed([10], names, protection), `${name}, one named part`).toBeGreaterThanOrEqual(one);
      // A long body, in text and in HTML, still fits what the estimate leaves around the attachments.
      expect(estimate(small, protection), `${name}, long body`).toBeGreaterThanOrEqual(await build(small, "word ".repeat(50_000)));
    }
  }, 120_000);

  it("takes close to twice the attachments when encrypted, and a third more when only signed", () => {
    const encoded = encodedPart(10_000_000);
    expect(protectedSize(encoded, { type: "openpgp", encrypt: true }) / 10_000_000).toBeCloseTo(1.98, 1);
    expect(protectedSize(encoded, { type: "smime", encrypt: true }) / 10_000_000).toBeCloseTo(1.97, 1);
    expect(protectedSize(encoded, { type: "openpgp", encrypt: false }) / 10_000_000).toBeCloseTo(1.42, 1);
  });
});
