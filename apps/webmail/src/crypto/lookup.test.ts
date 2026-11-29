// @vitest-environment node
import type { AutocryptState, KeyCandidate, KeyLookup } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { autocryptRecommendation, combinedRecommendation, selectKey, type RecipientKey } from "./lookup.ts";

const candidate = (fingerprint: string, source: KeyCandidate["source"], extra: Partial<KeyCandidate> = {}): KeyCandidate => ({
  type: "openpgp",
  source,
  peerKeyId: source === "peer" ? `Z${fingerprint}` : null,
  verified: false,
  fingerprint,
  publicKey: `key ${fingerprint}`,
  chain: [],
  status: "active",
  expiresAt: null,
  canEncrypt: true,
  fetchedAt: null,
  ...extra,
});

const lookup = (candidates: KeyCandidate[]): KeyLookup => ({ address: "bo@remote.test", wkd: "found", vks: "skipped", contacts: "used", autocrypt: null, candidates });

describe("the key selection rule (docs/crypto.md 7.2, 7.5)", () => {
  const cases: [string, KeyCandidate[], string[], RecipientKey["status"], string | null][] = [
    ["a verified peer key wins over everything", [candidate("L", "local"), candidate("W", "wkd"), candidate("P", "peer", { verified: true })], [], "verified", "P"],
    ["the local user's key comes next", [candidate("W", "wkd"), candidate("L", "local"), candidate("P", "peer")], [], "ready", "L"],
    ["peer before contact before directory before WKD", [candidate("W", "wkd"), candidate("D", "directory"), candidate("C", "contact"), candidate("P", "peer")], [], "ready", "P"],
    ["contact before WKD", [candidate("W", "wkd"), candidate("C", "contact")], [], "ready", "C"],
    ["the newest of one source", [candidate("W1", "wkd", { fetchedAt: "2026-11-01T00:00:00Z" }), candidate("W2", "wkd", { fetchedAt: "2026-11-20T00:00:00Z" })], [], "ready", "W2"],
    ["the key server only when nothing else", [candidate("V", "vks"), candidate("W", "wkd")], [], "ready", "W"],
    ["the key server alone", [candidate("V", "vks")], [], "ready", "V"],
    ["expired and revoked keys do not count", [candidate("X", "wkd", { status: "expired" }), candidate("R", "peer", { status: "revoked" })], [], "expired", null],
    ["a key that cannot encrypt does not count", [candidate("S", "wkd", { canEncrypt: false })], [], "expired", null],
    ["nothing found", [], [], "missing", null],
    ["a pin matching the lookup stays", [candidate("A", "peer"), candidate("A", "wkd")], ["ZA"], "ready", "A"],
    ["a different looked-up key than the pin is changed", [candidate("A", "peer"), candidate("B", "wkd")], ["ZA"], "changed", "B"],
    ["a pin alone is used", [candidate("A", "peer")], ["ZA"], "ready", "A"],
    ["a revoked pin is replaced silently", [candidate("A", "peer", { status: "revoked" }), candidate("B", "wkd")], ["ZA"], "ready", "B"],
    ["local users are never pinned against", [candidate("A", "peer"), candidate("L", "local")], ["ZA"], "ready", "L"],
    ["S/MIME candidates are ignored for OpenPGP", [candidate("M", "peer", { type: "smime" })], [], "missing", null],
  ];
  it.each(cases)("%s", (_name, candidates, pins, status, chosen) => {
    const key = selectKey(lookup(candidates), "openpgp", new Set(pins));
    expect(key.status).toBe(status);
    expect(key.chosen?.fingerprint ?? null).toBe(chosen);
    if (status === "changed") expect(key.pinned?.fingerprint).toBe("A");
  });

  it("is checking while there is no answer", () => {
    expect(selectKey(undefined, "openpgp").status).toBe("checking");
  });
});

describe("the Autocrypt recommendation (Level 1 §2.4)", () => {
  const ready: RecipientKey = { address: "bo@remote.test", status: "ready", chosen: candidate("P", "peer"), pinned: null };
  const state = (preferEncrypt: AutocryptState["preferEncrypt"], stale = false): AutocryptState => ({
    lastSeen: "2026-11-27T00:00:00Z",
    autocryptTimestamp: stale ? "2026-09-01T00:00:00Z" : "2026-11-27T00:00:00Z",
    preferEncrypt,
  });
  const cases: [string, RecipientKey, AutocryptState | null, boolean, string][] = [
    ["no key: disable", { ...ready, status: "missing", chosen: null }, state("mutual"), true, "disable"],
    ["a key without Autocrypt state: available", ready, null, true, "available"],
    ["both mutual: encrypt", ready, state("mutual"), true, "encrypt"],
    ["only the peer mutual: available", ready, state("mutual"), false, "available"],
    ["no preference: available", ready, state("nopreference"), true, "available"],
    ["a stale Autocrypt key: discourage", ready, state("mutual", true), true, "discourage"],
  ];
  it.each(cases)("%s", (_name, key, autocrypt, mutual, expected) => {
    expect(autocryptRecommendation(key, autocrypt, mutual)).toBe(expected);
  });

  it("combines to the weakest recipient", () => {
    expect(combinedRecommendation(["encrypt", "encrypt"])).toBe("encrypt");
    expect(combinedRecommendation(["encrypt", "available"])).toBe("available");
    expect(combinedRecommendation(["encrypt", "disable", "discourage"])).toBe("disable");
    expect(combinedRecommendation([])).toBe("disable");
  });
});
