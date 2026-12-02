// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { generateKey } from "../openpgp/index.ts";
import type { OpName, ProtectedSecret } from "../protocol.ts";
import { createHandler } from "./handler.ts";

const FAST = { passes: 1, parallelism: 1, memoryExponent: 10 };

async function secret(passphrase: string): Promise<ProtectedSecret> {
  const key = await generateKey({ name: "Ana", emails: ["ana@example.org"], expiresIn: 0, passphrase, argon2: FAST });
  return { fingerprint: key.info.fingerprint, kind: "openpgp", data: key.secret, publicKey: key.publicArmored };
}

function setup() {
  let now = 1_000_000;
  const timers: { fn: () => void; at: number; id: number }[] = [];
  let nextId = 0;
  const statuses: string[][] = [];
  const sleep = vi.fn(async () => {});
  const handler = createHandler(
    { call: async () => [], status: (status) => statuses.push(status.unlocked) },
    {
      now: () => now,
      setTimer: (fn, ms) => {
        const timer = { fn, at: now + ms, id: ++nextId };
        timers.push(timer);
        return timer.id;
      },
      clearTimer: (id) => {
        const index = timers.findIndex((timer) => timer.id === id);
        if (index >= 0) timers.splice(index, 1);
      },
      sleep,
    },
  );
  const advance = (ms: number) => {
    now += ms;
    for (const timer of [...timers].filter((candidate) => candidate.at <= now)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.fn();
    }
  };
  return { handler, advance, statuses, sleep, timers };
}

describe("the unlock timer (docs/crypto.md 7.4)", () => {
  it("locks after the idle period, and any use restarts it", async () => {
    const { handler, advance, statuses } = setup();
    const ana = await secret("one passphrase for both");
    const bo = await secret("one passphrase for both");
    const result = (await handler.handle("unlock", { secrets: [ana, bo], passphrase: "one passphrase for both", minutes: 5 })) as { unlocked: string[]; status: { locksAt: number } };
    // One passphrase opens every key that shares it.
    expect(result.unlocked.sort()).toEqual([ana.fingerprint, bo.fingerprint].sort());
    expect(result.status.locksAt).toBe(1_000_000 + 5 * 60_000);
    advance(4 * 60_000);
    // Signing uses the key: the five minutes start again.
    await handler.handle("signOpenpgp", { data: new Uint8Array([1, 2, 3]), fingerprint: ana.fingerprint });
    advance(4 * 60_000);
    expect(((await handler.handle("status", {})) as { unlocked: string[] }).unlocked).toHaveLength(2);
    advance(60_001);
    expect(((await handler.handle("status", {})) as { unlocked: string[] }).unlocked).toEqual([]);
    expect(statuses).toEqual([[]]);
    await expect(handler.handle("signOpenpgp", { data: new Uint8Array([1]), fingerprint: ana.fingerprint })).rejects.toMatchObject({ code: "locked" });
  });

  it("keeps keys until the session ends with 0 minutes, and Lock now drops them", async () => {
    const { handler, advance, timers } = setup();
    const ana = await secret("passphrase");
    await handler.handle("unlock", { secrets: [ana], passphrase: "passphrase", minutes: 0 });
    expect(timers).toHaveLength(0);
    advance(24 * 3600_000);
    expect(((await handler.handle("status", {})) as { unlocked: string[] }).unlocked).toEqual([ana.fingerprint]);
    await handler.handle("lock", {});
    expect(((await handler.handle("status", {})) as { unlocked: string[] }).unlocked).toEqual([]);
  });

  it("waits 5 seconds after five wrong passphrases in a row", async () => {
    const { handler, sleep } = setup();
    const ana = await secret("right");
    for (let i = 0; i < 5; i++) {
      expect(await handler.handle("unlock", { secrets: [ana], passphrase: "wrong", minutes: 5 })).toMatchObject({ unlocked: [], failed: [ana.fingerprint] });
    }
    expect(sleep).not.toHaveBeenCalled();
    await handler.handle("unlock", { secrets: [ana], passphrase: "right", minutes: 5 });
    expect(sleep).toHaveBeenCalledWith(5000);
    await handler.handle("lock", {});
    await handler.handle("unlock", { secrets: [ana], passphrase: "wrong", minutes: 5 });
    // The success reset the count.
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("decrypting names the key ids when nothing is unlocked", async () => {
    const { handler } = setup();
    const ana = await secret("p");
    const armored = ((await handler.handle("encryptOpenpgp", { data: new Uint8Array([104, 105]), recipients: [ana.publicKey!], signWith: null })) as { armored: string }).armored;
    await expect(handler.handle("decryptOpenpgp", { data: armored, verificationKeys: [] })).rejects.toMatchObject({ code: "locked", keyIds: expect.any(Array) });
    await handler.handle("unlock", { secrets: [ana], passphrase: "p", minutes: 5 });
    expect(((await handler.handle("decryptOpenpgp", { data: armored, verificationKeys: [] })) as { data: Uint8Array }).data).toEqual(new Uint8Array([104, 105]));
  });
});

describe("operation names from messages", () => {
  it("refuses names that are not the handler's own operations", async () => {
    const { handler } = setup();
    for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "noSuchOperation"]) {
      await expect(handler.handle(name as OpName, {})).rejects.toMatchObject({ name: "CryptoError", code: "unknownOperation" });
    }
    await expect(handler.handle(undefined as unknown as OpName, {})).rejects.toMatchObject({ code: "unknownOperation" });
    // The real ones still answer.
    expect(await handler.handle("status", {})).toMatchObject({ unlocked: [] });
  });
});
