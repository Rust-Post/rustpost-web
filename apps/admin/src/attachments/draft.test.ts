import { describe, expect, it } from "vitest";
import type { AttachmentPolicy } from "../api/attachments.ts";
import { applyChanges, changesOf, sameDraft, toDraft, toUpdate, type Draft } from "./draft.ts";

const DEFAULTS = ["bat", "exe", "js"];

const policy = (patch: Partial<AttachmentPolicy> = {}): AttachmentPolicy => ({
  domain: "example.org",
  enabled: true,
  useDefaults: false,
  extensions: ["exe", "js"],
  blockEncrypted: false,
  defaults: DEFAULTS,
  revision: 1,
  updatedAt: null,
  saveId: null,
  ...patch,
});

const draft = (patch: Partial<Draft> = {}): Draft => ({ enabled: true, useDefaults: false, custom: ["exe", "js"], blockEncrypted: false, ...patch });

describe("draft helpers", () => {
  it("reapplies each change on its own, on top of another policy", () => {
    const from = policy();
    const onto = draft({ custom: ["exe", "iso", "js"], blockEncrypted: true });
    expect(applyChanges(onto, changesOf(from, draft({ enabled: false })), DEFAULTS)).toEqual({ ...onto, enabled: false });
    expect(applyChanges(onto, changesOf(from, draft({ useDefaults: true })), DEFAULTS)).toEqual({ ...onto, useDefaults: true });
    // Removing only.
    expect(applyChanges(onto, changesOf(from, draft({ custom: ["exe"] })), DEFAULTS).custom).toEqual(["exe", "iso"]);
    // Adding only.
    expect(applyChanges(onto, changesOf(from, draft({ custom: ["exe", "js", "lnk"] })), DEFAULTS).custom).toEqual(["exe", "iso", "js", "lnk"]);
    expect(applyChanges(onto, changesOf(from, draft({ blockEncrypted: false })), DEFAULTS)).toEqual(onto);
  });

  it("turns list edits on a policy that uses the defaults into a custom list from the defaults", () => {
    const onto = toDraft(policy({ useDefaults: true, extensions: DEFAULTS }));
    // The draft had another custom list kept aside: the list in force counts.
    const aside = { ...onto, custom: ["zzz"] };
    const next = applyChanges(aside, changesOf(policy(), draft({ custom: ["exe", "js", "lnk"] })), DEFAULTS);
    expect(next).toMatchObject({ useDefaults: false, custom: ["bat", "exe", "js", "lnk"] });
  });

  it("has no list changes when the edits chose the defaults", () => {
    expect(changesOf(policy(), draft({ useDefaults: true, custom: ["exe"] }))).toEqual({ useDefaults: true, added: [], removed: [] });
  });

  it("does not change the draft it applies to", () => {
    const onto = draft();
    const copy = structuredClone(onto);
    applyChanges(onto, changesOf(policy(), draft({ enabled: false, custom: ["exe", "lnk"] })), DEFAULTS);
    expect(onto).toEqual(copy);
  });

  it("compares and sends lists as sets", () => {
    expect(sameDraft(draft({ custom: ["js", "exe"] }), draft())).toBe(true);
    expect(sameDraft(draft({ useDefaults: true, custom: ["a"] }), draft({ useDefaults: true }))).toBe(true);
    expect(sameDraft(draft({ custom: ["exe"] }), draft())).toBe(false);
    expect(toUpdate(draft({ custom: ["js", "exe"] }), 4, "s1").extensions).toEqual(["exe", "js"]);
    expect(toUpdate(draft({ useDefaults: true }), 4, "s1").extensions).toEqual([]);
    expect(toDraft(policy({ extensions: ["js", "exe"] })).custom).toEqual(["exe", "js"]);
  });
});
