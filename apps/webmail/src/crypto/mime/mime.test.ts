// @vitest-environment node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ascii, fromUtf8, latin1, utf8 } from "./bytes.ts";
import {
  buildPayload,
  buildPgpEncrypted,
  buildPgpSigned,
  buildSmimeEnveloped,
  buildSmimeSigned,
  isSevenBitCrlf,
  quotedPrintable,
  type MessageFields,
} from "./build.ts";
import { encodeWords, foldBase64Header, formatDate, newMessageId, type RandomSource } from "./headers.ts";
import { bodyText, decodeBody, decodeQuotedPrintable, headerValue, headerValues, parseEntity, parseParameterized } from "./split.ts";

const fixtureUrl = (name: string) => new URL(`../fixtures/${name}`, import.meta.url);
const fixture = (name: string) => new Uint8Array(readFileSync(fixtureUrl(name)));

/** Compares with a committed fixture; `UPDATE_FIXTURES=1` rewrites it. */
function matchesFixture(bytes: Uint8Array, name: string) {
  if (process.env.UPDATE_FIXTURES === "1" || !existsSync(fixtureUrl(name))) writeFileSync(fixtureUrl(name), bytes);
  expect(latin1(bytes)).toBe(latin1(fixture(name)));
}

/** Deterministic "random" bytes so the builder output is fixed. */
function counter(seed = 1): RandomSource {
  let next = seed;
  return {
    bytes: (length) => {
      const out = new Uint8Array(length);
      for (let i = 0; i < length; i++) out[i] = (next = (next * 73 + 41) % 251);
      return out;
    },
  };
}

const FIELDS: MessageFields = {
  from: { name: "Ana García", email: "ana@example.org" },
  to: [{ name: "Bo Ek", email: "bo@remote.test" }],
  cc: [],
  bcc: [{ name: null, email: "cy@remote.test" }],
  replyTo: [],
  subject: "Contract draft",
  date: new Date("2026-11-28T10:00:00Z"),
  messageId: "<0193c1f0a1b27c3d9e8f@example.org>",
  inReplyTo: null,
  references: null,
};

const BODY = {
  text: "Hola Bo, aquí va el borrador.",
  html: "<!DOCTYPE html><html><body><p>Hola Bo, aquí va el borrador.</p></body></html>",
  attachments: [{ name: "contract.pdf", type: "application/pdf", data: ascii("%PDF-1.7\n%\xe2\xe3\xcf\xd3\nfake pdf for the fixture\n") }],
};

const SIGNATURE = "-----BEGIN PGP SIGNATURE-----\n\nwnUEARYKAB0WIQ==\n=abcd\n-----END PGP SIGNATURE-----\n";
const MESSAGE = "-----BEGIN PGP MESSAGE-----\n\nwV4D\n-----END PGP MESSAGE-----\n";

describe("the builder (docs/crypto.md 4.4)", () => {
  it("(a) PGP/MIME signed, byte for byte", () => {
    const payload = buildPayload(FIELDS, BODY, { hp: "clear", random: counter(1) });
    const message = buildPgpSigned(FIELDS, payload, { armored: SIGNATURE, micalg: "pgp-sha512" }, { random: counter(2), autocrypt: foldBase64Header("Autocrypt", "addr=ana@example.org; keydata=", new Uint8Array(120).fill(7)) });
    expect(isSevenBitCrlf(message)).toBe(true);
    matchesFixture(message, "build/a-pgp-signed.eml");
    // The signed part is exactly the payload.
    const parsed = parseEntity(message);
    expect(parsed.parts[0]!.raw).toEqual(payload);
    expect(parsed.params).toMatchObject({ micalg: "pgp-sha512", protocol: "application/pgp-signature" });
    expect(headerValue(parsed.headers, "bcc")).toBeUndefined();
  });

  it("(b) PGP/MIME encrypted with the encrypted payload carrying HP-Outer, byte for byte", () => {
    const payload = buildPayload(FIELDS, BODY, { hp: "cipher", outerSubject: "[...]", random: counter(3) });
    matchesFixture(payload, "build/b-pgp-payload.eml");
    const inner = parseEntity(payload);
    expect(inner.params).toMatchObject({ hp: "cipher", "protected-headers": "v1" });
    expect(headerValues(inner.headers, "HP-Outer")).toContain("Subject: [...]");
    const message = buildPgpEncrypted(FIELDS, MESSAGE, { subject: "[...]", bcc: true, random: counter(4) });
    expect(isSevenBitCrlf(message)).toBe(true);
    matchesFixture(message, "build/b-pgp-encrypted.eml");
    const parsed = parseEntity(message);
    expect(parsed.type).toBe("multipart/encrypted");
    expect(parsed.parts.map((part) => part.type)).toEqual(["application/pgp-encrypted", "application/octet-stream"]);
    expect(headerValue(parsed.headers, "subject")).toBe("[...]");
    expect(headerValue(parsed.headers, "bcc")).toBe("cy@remote.test");
  });

  it("(c) S/MIME signed, byte for byte", () => {
    const payload = buildPayload(FIELDS, BODY, { hp: "clear", random: counter(5) });
    const message = buildSmimeSigned(FIELDS, payload, new Uint8Array(200).map((_, i) => i), { random: counter(6) });
    expect(isSevenBitCrlf(message)).toBe(true);
    matchesFixture(message, "build/c-smime-signed.eml");
    const parsed = parseEntity(message);
    expect(parsed.params.micalg).toBe("sha-256");
    expect(decodeBody(parsed.parts[1]!)).toHaveLength(200);
  });

  it("(d) S/MIME enveloped around a bare multipart/signed, byte for byte", () => {
    const payload = buildPayload(FIELDS, BODY, { hp: "cipher", outerSubject: FIELDS.subject, random: counter(7) });
    const signed = buildSmimeSigned(null, payload, new Uint8Array(64).fill(1), { random: counter(8) });
    expect(latin1(signed).startsWith("Content-Type: multipart/signed;")).toBe(true);
    const message = buildSmimeEnveloped(FIELDS, new Uint8Array(100).fill(9));
    expect(isSevenBitCrlf(message)).toBe(true);
    matchesFixture(signed, "build/d-smime-inner.eml");
    matchesFixture(message, "build/d-smime-enveloped.eml");
    expect(parseEntity(message).params).toMatchObject({ "smime-type": "enveloped-data", name: "smime.p7m" });
  });

  it("builds related for inline images and keeps every line short and 7-bit", () => {
    const long = "x".repeat(300) + " ¿ñ? ";
    const payload = buildPayload(
      { ...FIELDS, subject: "Ünïcödé subject that is long enough to need folding into several encoded words, really" },
      { text: `${long}\nFrom here\n.\nend `, html: "<p><img src=\"cid:img1@rustpost\"></p>", attachments: [{ name: "pic.png", type: "image/png", data: new Uint8Array(3000), inline: true, cid: "img1@rustpost" }, { name: "Informe año.pdf", type: "application/pdf", data: new Uint8Array(10) }] },
      { hp: "clear", random: counter(9) },
    );
    expect(isSevenBitCrlf(payload)).toBe(true);
    for (const line of latin1(payload).split("\r\n")) expect(line.length).toBeLessThanOrEqual(78);
    const parsed = parseEntity(payload);
    expect(parsed.type).toBe("multipart/mixed");
    expect(parsed.parts[0]!.type).toBe("multipart/related");
    expect(parsed.parts[0]!.parts[1]!.headers.some((header) => header.value === "<img1@rustpost>")).toBe(true);
    expect(parsed.parts[1]!.params.name).toBe("Informe año.pdf");
    const text = bodyText(parsed.parts[0]!.parts[0]!.parts[0]!);
    expect(text).toBe(`${long}\r\nFrom here\r\n.\r\nend `);
  });
});

describe("header helpers", () => {
  it("encodes words and dates", () => {
    expect(encodeWords("Ana García")).toBe("=?utf-8?Q?Ana_Garc=C3=ADa?=");
    expect(formatDate(new Date("2026-11-28T10:00:00Z"))).toBe("Sat, 28 Nov 2026 10:00:00 +0000");
    const id = newMessageId("ana@example.org", Date.UTC(2026, 10, 28), counter());
    expect(id).toMatch(/^<[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}@example\.org>$/);
  });

  it("quoted-printable encodes trailing space and From lines", () => {
    expect(quotedPrintable("a \nFrom x\n.")).toBe("a=20\r\n=46rom x\r\n=2E");
    expect(fromUtf8(decodeQuotedPrintable(ascii("caf=C3=A9 =\r\nend")))).toBe("café end");
  });

  it("parses RFC 2231 parameters and comments", () => {
    const parsed = parseParameterized(`attachment; filename*0*=utf-8''Informe%20a; filename*1*=%C3%B1o.pdf; size=3 (comment)`);
    expect(parsed).toEqual({ value: "attachment", params: { filename: "Informe año.pdf", size: "3" } });
    expect(parseParameterized('multipart/signed; boundary="a;b"; MICALG=pgp-sha256').params).toEqual({ boundary: "a;b", micalg: "pgp-sha256" });
  });
});

describe("the splitter on other clients' messages", () => {
  const cases: [string, string, string[]][] = [
    ["openpgp/gnupg-signed.eml", "multipart/signed", ["text/plain", "application/pgp-signature"]],
    ["openpgp/gnupg-encrypted.eml", "multipart/encrypted", ["application/pgp-encrypted", "application/octet-stream"]],
    ["rfc9788/smime-multipart-signed-hp.eml", "multipart/signed", ["text/plain", "application/pkcs7-signature"]],
    ["openssl/openssl-signed.eml", "multipart/signed", ["text/plain", "application/pkcs7-signature"]],
    ["openssl/openssl-env.eml", "application/pkcs7-mime", []],
  ];
  it.each(cases)("%s", (name, type, parts) => {
    const entity = parseEntity(fixture(name));
    expect(entity.type).toBe(type);
    expect(entity.parts.map((part) => part.type)).toEqual(parts);
    expect(entity.truncated).toBeUndefined();
  });

  it("keeps the signed part's bytes exactly, without the CRLF before the delimiter", () => {
    const raw = fixture("openpgp/gnupg-signed.eml");
    const first = parseEntity(raw).parts[0]!;
    expect(latin1(first.raw)).toBe("Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nHej Ana, h=C3=A4r =C3=A4r utkastet.\r\n\r\n-- \r\nBo");
  });

  it("reads LF-only messages and ignores delimiter look-alikes", () => {
    const entity = parseEntity(utf8('Content-Type: multipart/mixed; boundary="b"\n\npre\n--b\nContent-Type: text/plain\n\none --b inside\n--bx\n--b  \n\ntwo\n--b--\nepilogue'));
    expect(entity.parts.map((part) => fromUtf8(part.body))).toEqual(["one --b inside\n--bx", "two"]);
    expect(entity.parts[1]!.type).toBe("text/plain");
  });

  it("marks a multipart without its closing delimiter", () => {
    expect(parseEntity(utf8('Content-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\n\r\nx')).truncated).toBe(true);
  });
});
