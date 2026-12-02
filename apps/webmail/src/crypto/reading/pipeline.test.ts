import { describe, expect, it } from "vitest";
import { CryptoClient } from "../client.ts";
import { MemoryKeyStorage } from "../keystore.ts";
import { CryptoStore } from "../store.ts";
import { DEMO_KEY_PASSPHRASE } from "../../mock/crypto.ts";
import { ACCOUNT_ID } from "../../mock/data.ts";
import { mockClient } from "../../test/mockClient.ts";
import { readDepsFor } from "./deps.ts";
import { readProtected } from "./pipeline.ts";

async function setup() {
  const { server, client } = mockClient({ crypto: { samples: true } });
  const store = new CryptoStore(client, ACCOUNT_ID, new CryptoClient(), new MemoryKeyStorage());
  await store.load();
  const raw = async (id: string) => {
    const response = await server.handle(`/jmap/download/${ACCOUNT_ID}/M${id}/message.eml?type=message/rfc822`);
    return new Uint8Array(await response!.arrayBuffer());
  };
  const email = (id: string) => server.emails.find((candidate) => candidate.id === id)!;
  const read = async (id: string) => readProtected(await raw(id), email(id), readDepsFor(store), { from: email(id).from?.[0]?.email ?? null });
  return { server, store, read };
}

describe("reading the mock's protected samples", () => {
  it("asks to unlock, then decrypts and verifies a message signed by a local user", async () => {
    const { store, read } = await setup();
    const locked = await read("Ecr1x1");
    expect(locked).toMatchObject({ outcome: "locked", type: "openpgp", encrypted: true });
    expect(locked.lockedKeys).toEqual([store.ownKeys("openpgp")[0]!.fingerprint]);
    expect(await store.unlock("wrong")).toMatchObject({ unlocked: [] });
    const opened = await store.unlock(DEMO_KEY_PASSPHRASE);
    expect(opened.unlocked).toHaveLength(1);
    // The escrow was downloaded into this browser on first unlock.
    expect(store.getState().browserKeys).toEqual([store.ownKeys("openpgp")[0]!.fingerprint]);
    const report = await read("Ecr1x1");
    expect(report).toMatchObject({ outcome: "ok", encrypted: true, tampered: false });
    expect(report.signature).toMatchObject({ status: "valid", verified: true, source: "local", matchesFrom: true, signerAddress: "ana.garcia@rustpost.test", signerName: "Ana García" });
    expect(report.email?.subject).toBe("Salary review — confidential");
    expect(report.hpOuter).toContain("Subject: [...]");
    expect(report.email?.bodyValues["local-text"]?.value).toContain("salary review");
  }, 60_000);

  it("reports a valid signature by a WKD key as not verified, and a changed message as invalid", async () => {
    const { read } = await setup();
    const bo = await read("Ecr2x2");
    expect(bo.signature).toMatchObject({ status: "valid", verified: false, source: "wkd", matchesFrom: true });
    expect(bo.encrypted).toBe(false);
    const cy = await read("Ecr3x3");
    expect(cy.signature?.status).toBe("invalid");
  });

  it("decrypts an unsigned message, reads S/MIME with an untrusted chain, and inline PGP with extra text", async () => {
    const { store, read } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const unsigned = await read("Ecr4x4");
    expect(unsigned).toMatchObject({ outcome: "ok", encrypted: true, signature: null });
    const smime = await read("Ecr5x5");
    expect(smime.signature).toMatchObject({ type: "smime", status: "untrusted", matchesFrom: true, signerAddress: "marta@partner.test" });
    expect(smime.signature?.chain?.problem).toBe("untrusted");
    const inline = await read("Ecr6x6");
    expect(inline).toMatchObject({ outcome: "ok", partial: true, unprotectedText: ["Text above the signed block is not protected."] });
    expect(inline.signature?.status).toBe("valid");
  }, 60_000);
});
