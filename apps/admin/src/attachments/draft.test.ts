import { describe, expect, it } from "vitest";
import type { AttachmentPolicy } from "../api/attachments.ts";
import { applyChanges, changesOf, missingChanges, noChanges, sameDraft, toDraft, toUpdate, type Draft } from "./draft.ts";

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

  it("keeps of the admin's changes only those a policy doesn't have yet (review M1)", () => {
    const from = policy();
    const mine = changesOf(from, draft({ enabled: false, custom: ["exe", "iso"], blockEncrypted: true }));
    expect(mine).toEqual({ enabled: false, blockEncrypted: true, added: ["iso"], removed: ["js"] });
    // Stored now: blocking off and iso blocked already, js still blocked, archives allowed.
    const stored = policy({ enabled: false, extensions: ["exe", "iso", "js"] });
    expect(missingChanges(mine, stored)).toEqual({ blockEncrypted: true, added: [], removed: ["js"] });
    // All of them in what is stored: nothing left.
    const all = missingChanges(mine, policy({ enabled: false, extensions: ["exe", "iso"], blockEncrypted: true }));
    expect(noChanges(all)).toBe(true);
    expect(noChanges(mine)).toBe(false);
    // A type left to add or to remove is a change too.
    expect(noChanges({ added: ["iso"], removed: [] })).toBe(false);
    expect(noChanges({ added: [], removed: ["js"] })).toBe(false);
    // The list chosen counts as a change of its own.
    expect(missingChanges(changesOf(from, draft({ useDefaults: true })), policy({ useDefaults: true, extensions: DEFAULTS }))).toEqual({ added: [], removed: [] });
    expect(missingChanges(changesOf(from, draft({ useDefaults: true })), policy())).toEqual({ useDefaults: true, added: [], removed: [] });
    // A type to remove from a stored default list makes it a custom one: listed as a change (review 12).
    const removal = changesOf(policy({ extensions: ["exe", "vbs"] }), draft({ custom: ["exe"] }));
    const defaults = policy({ useDefaults: true, extensions: ["exe", "js", "vbs"] });
    expect(missingChanges(removal, defaults)).toEqual({ useDefaults: false, added: [], removed: ["vbs"] });
    expect(applyChanges(toDraft(defaults), missingChanges(removal, defaults), defaults.extensions)).toMatchObject({ useDefaults: false, custom: ["exe", "js"] });
  });

  it("does not take back another admin's switch to the defaults when they block what was added (CodeRabbit 4990804016)", () => {
    // The admin added pdf to a custom list; another admin stored the defaults, which block pdf too.
    const custom = policy({ extensions: ["exe"] });
    const added = changesOf(custom, draft({ custom: ["exe", "pdf"] }));
    expect(added).toEqual({ added: ["pdf"], removed: [] });
    const defaults = policy({ useDefaults: true, extensions: ["bat", "exe", "js", "pdf"], defaults: ["bat", "exe", "js", "pdf"] });
    // The change is in what is stored: nothing to reapply, so the other admin's choice stands.
    expect(noChanges(missingChanges(added, defaults))).toBe(true);
    // The admin's own list was custom before as after: keeping it is no change of theirs. Only a
    // switch they made counts, and then their list comes with it.
    const switched = changesOf(policy({ useDefaults: true, extensions: DEFAULTS }), draft({ custom: ["exe", "pdf"] }));
    expect(switched).toEqual({ useDefaults: false, added: ["pdf"], removed: ["bat", "js"] });
    expect(applyChanges(toDraft(defaults), missingChanges(switched, defaults), defaults.defaults)).toMatchObject({ useDefaults: false, custom: ["exe", "pdf"] });
  });
});
