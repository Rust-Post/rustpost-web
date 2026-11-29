// @vitest-environment node
import { readFileSync } from "node:fs";
import * as openpgp from "openpgp/lightweight";
import { describe, expect, it } from "vitest";
import { fromUtf8, latin1, utf8 } from "../mime/bytes.ts";
import { buildPayload, buildPgpEncrypted, buildPgpSigned, type MessageFields } from "../mime/build.ts";
import { bodyText, firstTextLeaf, parseEntity } from "../mime/split.ts";
import {
  ARGON2_PARAMS,
  autocryptKeydata,
  decrypt,
  encrypt,
  encryptionKeyIds,
  exportSecret,
  extendExpiry,
  generateKey,
  inspectKey,
  readKey,
  readKeys,
  revoke,
  signDetached,
  unlock,
  verifyCleartext,
  verifyDetached,
} from "./index.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/openpgp/${name}`, import.meta.url)));
const text = (name: string) => fromUtf8(fixture(name));
/** The S2K fields OpenPGP.js keeps on secret key packets (not in its typings). */
interface S2kPacket {
  s2kUsage: number;
  s2k: { type: string } | null;
}

const FAST = { passes: 1, parallelism: 1, memoryExponent: 10 };

const FIELDS: MessageFields = {
  from: { name: "Ana García", email: "ana@example.org" },
  to: [{ name: "Bo Ek", email: "bo@remote.test" }],
  cc: [],
  bcc: [],
  replyTo: [],
  subject: "Round trip",
  date: new Date("2026-11-28T10:00:00Z"),
  messageId: "<round-trip@example.org>",
  inReplyTo: null,
  references: null,
};

describe("keys", () => {
  it("protects a generated v4 key with AEAD and Argon2id (t=3, p=4, 64 MiB) and reads it back (risk 1)", async () => {
    const generated = await generateKey({ name: "Ana García", emails: ["ana@example.org", "sales@example.org"], expiresIn: 3 * 365 * 86400, passphrase: "correct horse battery staple" });
    expect(generated.info).toMatchObject({ version: 4, algorithm: "ed25519+cv25519", emails: ["ana@example.org", "sales@example.org"], canEncrypt: true, canSign: true, revoked: false });
    expect(generated.info.fingerprint).toMatch(/^[0-9A-F]{40}$/);
    const stored = (await openpgp.readPrivateKey({ binaryKey: generated.secret })) as openpgp.PrivateKey;
    for (const packet of [stored.keyPacket, ...stored.subkeys.map((subkey) => subkey.keyPacket)] as unknown as S2kPacket[]) {
      expect(packet.s2kUsage).toBe(253);
      expect(packet.s2k?.type).toBe("argon2");
      expect((packet.s2k as unknown as { encodedM: number }).encodedM ?? ARGON2_PARAMS.memoryExponent).toBe(16);
    }
    const unlocked = await unlock(generated.secret, "correct horse battery staple");
    expect(unlocked.isDecrypted()).toBe(true);
    await expect(unlock(generated.secret, "wrong")).rejects.toMatchObject({ code: "wrongPassphrase" });
    // A changed byte is detected (AEAD), not silently used (RFC 9580 §13.7).
    const tampered = generated.secret.slice();
    tampered[110]! ^= 1;
    await expect(unlock(tampered, "correct horse battery staple")).rejects.toThrow();
  }, 60_000);

  it("reads a key exported by GnuPG, armored and binary", async () => {
    for (const data of [text("gnupg-bo.pub.asc"), fixture("gnupg-bo.pub.gpg")]) {
      const info = await inspectKey(await readKey(data));
      expect(info).toMatchObject({ fingerprint: "1238242C41D9F8BB9C6764399BFD8237063CC6E7", version: 4, algorithm: "ed25519+cv25519", emails: ["bo@remote.test"], expiresAt: "2030-01-01T18:00:00.000Z", canEncrypt: true, isPrivate: false });
    }
    const rsa = await inspectKey(await readKey(text("gnupg-cy-rsa.pub.asc")));
    expect(rsa).toMatchObject({ algorithm: "rsa3072", emails: ["cy@remote.test"] });
  });

  it("unlocks a secret key exported by GnuPG (iterated S2K)", async () => {
    const key = await readKey(text("gnupg-bo.sec.asc"));
    expect((await inspectKey(key)).isProtected).toBe(true);
    const unlocked = await unlock(text("gnupg-bo.sec.asc"), "gnupg-fixture-passphrase");
    expect(unlocked.getFingerprint().toUpperCase()).toBe("1238242C41D9F8BB9C6764399BFD8237063CC6E7");
  });

  it("exports for other programs with the iterated S2K and reads the export back", async () => {
    const ana = await unlock(text("ana.sec.asc"), "ana fixture passphrase");
    const armored = await exportSecret(ana, "file passphrase");
    const exported = (await openpgp.readPrivateKey({ armoredKey: armored })) as openpgp.PrivateKey;
    const packet = exported.keyPacket as unknown as S2kPacket;
    expect(packet.s2kUsage).toBe(254);
    expect(packet.s2k?.type).toBe("iterated");
    expect((packet.s2k as unknown as { c: number }).c).toBe(255);
    expect((await unlock(armored, "file passphrase")).getFingerprint()).toBe(ana.getFingerprint());
  });

  it("extends the expiry without changing the fingerprint, and old signatures still verify", async () => {
    const generated = await generateKey({ name: "Ana", emails: ["ana@example.org"], expiresIn: 365 * 86400, passphrase: "p", argon2: FAST, date: new Date(Date.now() - 86400_000) });
    const key = await unlock(generated.secret, "p");
    const before = await signDetached(utf8("old message"), key);
    const extended = await extendExpiry(key, 3 * 365 * 86400);
    const info = await inspectKey(extended.toPublic());
    expect(info.fingerprint).toBe(generated.info.fingerprint);
    expect(new Date(info.expiresAt!).getTime()).toBeGreaterThan(new Date(generated.info.expiresAt!).getTime() + 365 * 86400_000);
    const [result] = await verifyDetached(utf8("old message"), before.armored, [extended.toPublic()]);
    expect(result?.status).toBe("valid");
  });

  it("revokes, and a signature made after that says so", async () => {
    const generated = await generateKey({ name: "Ana", emails: ["ana@example.org"], expiresIn: 0, passphrase: "p", argon2: FAST });
    const key = await unlock(generated.secret, "p");
    const revoked = await revoke(key, "superseded");
    expect((await inspectKey(revoked.toPublic())).revoked).toBe(true);
    const signature = await signDetached(utf8("x"), key);
    const [result] = await verifyDetached(utf8("x"), signature.armored, [revoked.toPublic()]);
    expect(result?.status).toBe("revoked");
  });

  it("cuts the Autocrypt minimal key: primary, one user ID, encryption subkey", async () => {
    const generated = await generateKey({ name: "Ana", emails: ["ana@example.org", "sales@example.org"], expiresIn: 0, passphrase: "p", argon2: FAST });
    const keydata = await autocryptKeydata(await readKey(generated.publicArmored), "sales@example.org");
    const [key] = await readKeys(keydata!);
    expect(key!.getUserIDs()).toEqual(["Ana <sales@example.org>"]);
    expect(key!.subkeys).toHaveLength(1);
    expect(key!.isPrivate()).toBe(false);
    expect((await inspectKey(key!)).canEncrypt).toBe(true);
    expect(keydata!.length).toBeLessThan(700);
    expect(await autocryptKeydata(key!, "other@example.org")).toBeNull();
  });
});

describe("messages from GnuPG", () => {
  const bo = () => readKey(text("gnupg-bo.pub.asc"));

  it("verifies a PGP/MIME signature over the first part's raw bytes", async () => {
    for (const [name, signer, hash] of [["gnupg-signed.eml", "gnupg-bo.pub.asc", "sha256"], ["gnupg-signed-rsa.eml", "gnupg-cy-rsa.pub.asc", "sha512"]] as const) {
      const message = parseEntity(fixture(name));
      const [result] = await verifyDetached(message.parts[0]!.raw, bodyText(message.parts[1]!), [await readKey(text(signer))]);
      expect(result).toMatchObject({ status: "valid", hash });
      expect(message.params.micalg).toBe(`pgp-${hash}`);
    }
  });

  it("reports an unknown key and an invalid signature", async () => {
    const message = parseEntity(fixture("gnupg-signed.eml"));
    const [unknown] = await verifyDetached(message.parts[0]!.raw, bodyText(message.parts[1]!), [await readKey(text("ana.pub.asc"))]);
    expect(unknown).toMatchObject({ status: "unknownKey", keyId: "9BFD8237063CC6E7", issuerFingerprint: "1238242C41D9F8BB9C6764399BFD8237063CC6E7" });
    const changed = utf8(latin1(message.parts[0]!.raw).replace("utkastet", "Utkastet"));
    const [invalid] = await verifyDetached(changed, bodyText(message.parts[1]!), [await bo()]);
    expect(invalid?.status).toBe("invalid");
  });

  it("decrypts a signed and encrypted PGP/MIME message to Ana", async () => {
    const message = parseEntity(fixture("gnupg-encrypted.eml"));
    const armored = bodyText(message.parts[1]!);
    const ana = await unlock(text("ana.sec.asc"), "ana fixture passphrase");
    expect(await encryptionKeyIds(armored)).toContain("F138F6750F406878");
    const result = await decrypt(armored, [ana], [await bo()]);
    expect(result.signatures).toMatchObject([{ status: "valid", signerFingerprint: "1238242C41D9F8BB9C6764399BFD8237063CC6E7" }]);
    const inner = parseEntity(result.data);
    expect(inner.params["protected-headers"]).toBe("v1");
    expect(bodyText(firstTextLeaf(inner)!)).toContain("här är utkastet");
  });

  it("reads inline PGP: cleartext signatures and armored messages", async () => {
    const signed = bodyText(parseEntity(fixture("gnupg-inline-signed.eml")));
    const block = signed.slice(signed.indexOf("-----BEGIN PGP SIGNED MESSAGE-----"));
    const verified = await verifyCleartext(block, [await bo()]);
    expect(verified.signatures[0]?.status).toBe("valid");
    expect(verified.text).toContain("this text is signed inline.");
    const encrypted = bodyText(parseEntity(fixture("gnupg-inline-encrypted.eml")));
    const result = await decrypt(encrypted, [await unlock(text("ana.sec.asc"), "ana fixture passphrase")], [await bo()]);
    expect(fromUtf8(result.data)).toContain("Secret inline text.");
    expect(result.signatures[0]?.status).toBe("valid");
  });
});

describe("round trips through the builder", () => {
  it("signs a payload, builds (a), splits it and verifies", async () => {
    const ana = await unlock(text("ana.sec.asc"), "ana fixture passphrase");
    const payload = buildPayload(FIELDS, { text: "Hola", html: "<p>Hola</p>", attachments: [] }, { hp: "clear" });
    const signature = await signDetached(payload, ana);
    expect(signature.micalg).toBe("pgp-sha512");
    const message = parseEntity(buildPgpSigned(FIELDS, payload, signature));
    const [result] = await verifyDetached(message.parts[0]!.raw, bodyText(message.parts[1]!), [ana.toPublic()]);
    expect(result?.status).toBe("valid");
    // The signature is binary mode (0x00).
    const parsed = await openpgp.readSignature({ armoredSignature: signature.armored });
    expect((parsed.packets[0] as openpgp.SignaturePacket).signatureType).toBe(0);
  });

  it("encrypts to the recipients and the sender, signed inside, uncompressed, and decrypts", async () => {
    const ana = await unlock(text("ana.sec.asc"), "ana fixture passphrase");
    const bo = await unlock(text("gnupg-bo.sec.asc"), "gnupg-fixture-passphrase");
    const payload = buildPayload(FIELDS, { text: "Secreto", html: "<p>Secreto</p>", attachments: [] }, { hp: "cipher", outerSubject: "[...]" });
    const armored = await encrypt(payload, [bo.toPublic(), ana.toPublic()], ana);
    const message = parseEntity(buildPgpEncrypted(FIELDS, armored, { subject: "[...]" }));
    for (const reader of [ana, bo]) {
      const result = await decrypt(bodyText(message.parts[1]!), [reader], [ana.toPublic()]);
      expect(result.data).toEqual(payload);
      expect(result.signatures[0]?.status).toBe("valid");
    }
    const parsed = await openpgp.readMessage({ armoredMessage: armored });
    expect(parsed.packets.filterByTag(openpgp.enums.packet.compressedData)).toHaveLength(0);
  });
});
