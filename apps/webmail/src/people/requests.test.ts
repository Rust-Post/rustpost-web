import type { ContactCard } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { addLabels,
  canSave,
  cardToDraft,
  createCard,
  createGroup,
  draftFromAddress,
  draftFromDirectory,
  draftProblems,
  emptyDraft,
  exportBlobId,
  hasHiddenData,
  memberUri,
  memberValuesOf,
  membersPatch,
  normaliseLink,
  sharePath,
  updatePatch,
  withNamePart,
} from "./requests.ts";

/** Bo Lind as the server projects him (section 5.3), keys as the server chose them. */
const BO: ContactCard = {
  id: "N1",
  uid: "urn:uuid:9b1c",
  addressBookIds: { A1: true },
  kind: "individual",
  name: { components: [{ kind: "given", value: "Bo" }, { kind: "surname", value: "Lind" }], full: "Bo Lind" },
  organizations: { o1: { name: "Lind Design", units: [] } },
  titles: { t1: { name: "Art director", kind: "title" } },
  emails: {
    e1: { address: "bo.lind@example.net", contexts: { private: true }, pref: 1 },
    e2: { address: "bo@lind-design.se", contexts: { work: true }, label: "Studio" },
  },
  phones: { p1: { number: "+46 70 123 45 67", features: { mobile: true } } },
  anniversaries: { birth: { kind: "birth", date: { "@type": "PartialDate", month: 3, day: 15 } } },
  links: { l1: { uri: "https://lind-design.se" } },
  keywords: { Design: true },
  notes: { n1: { note: "Met at the Malmö design week." } },
};

describe("editor ⇄ JSContact", () => {
  it("creates the request of section 5.5 from a new draft", () => {
    let draft = withNamePart(emptyDraft(), { given: "Bo" });
    draft = withNamePart(draft, { surname: "Lind" });
    expect(draft.displayName).toBe("Bo Lind");
    draft = {
      ...draft,
      emails: [{ value: "bo@example.net", type: "home" }],
      phones: [{ value: "+46 70 123 45 67", type: "mobile" }],
      birthday: { day: "15", month: "3", year: "" },
    };
    expect(createCard(draft, "A1", { kind: "upload", blobId: "U5f0c", mediaType: "image/jpeg" })).toEqual({
      addressBookIds: { A1: true },
      kind: "individual",
      name: { components: [{ kind: "given", value: "Bo" }, { kind: "surname", value: "Lind" }], full: "Bo Lind" },
      emails: { e1: { address: "bo@example.net", contexts: { private: true } } },
      phones: { p1: { number: "+46 70 123 45 67", features: { mobile: true } } },
      anniversaries: { birth: { kind: "birth", date: { "@type": "PartialDate", month: 3, day: 15 } } },
      media: { photo: { "@type": "Media", kind: "photo", blobId: "U5f0c", mediaType: "image/jpeg" } },
    });
  });

  it("reads a card into the draft and back without changes: an untouched save sends nothing", () => {
    const draft = cardToDraft(BO);
    expect(draft).toMatchObject({ given: "Bo", surname: "Lind", displayName: "Bo Lind", displayNameEdited: false, organization: "Lind Design", title: "Art director", birthday: { day: "15", month: "3", year: "" }, labels: ["Design"] });
    expect(draft.emails).toEqual([
      { key: "e1", value: "bo.lind@example.net", type: "home" },
      { key: "e2", value: "bo@lind-design.se", type: "work" },
    ]);
    expect(updatePatch(BO, draft)).toEqual({});
  });

  it("writes only changed top-level properties, each map whole, keeping labels and pref of kept entries", () => {
    const draft = cardToDraft(BO);
    draft.title = "Creative director";
    draft.emails = [...draft.emails, { value: "bo@new.example", type: "other" }];
    const patch = updatePatch(BO, draft, { kind: "remove" });
    expect(Object.keys(patch).sort()).toEqual(["emails", "media", "titles"]);
    expect(patch.titles).toEqual({ t1: { name: "Creative director", kind: "title" } });
    expect(patch.emails).toEqual({
      e1: { address: "bo.lind@example.net", contexts: { private: true }, pref: 1 },
      e2: { address: "bo@lind-design.se", contexts: { work: true }, label: "Studio" },
      e3: { address: "bo@new.example" },
    });
    expect(patch.media).toBeNull();
  });

  it("clears a property with null and changes a type without carrying the old one", () => {
    const draft = cardToDraft(BO);
    draft.notes = "";
    draft.phones = [{ key: "p1", value: "+46 70 123 45 67", type: "work" }];
    draft.birthday = { day: "", month: "", year: "" };
    const patch = updatePatch(BO, draft);
    expect(patch).toEqual({
      notes: null,
      anniversaries: null,
      phones: { p1: { number: "+46 70 123 45 67", features: { voice: true }, contexts: { work: true } } },
    });
  });

  it("follows the name parts with the display name until the user edits it", () => {
    let draft = withNamePart(emptyDraft(), { given: "Ana", surname: "García" });
    expect(draft.displayName).toBe("Ana García");
    draft = { ...draft, displayName: "Anita", displayNameEdited: true };
    draft = withNamePart(draft, { suffix: "PhD" });
    expect(draft.displayName).toBe("Anita");
  });

  it("marks wrong emails but saves them, and needs a name, organization or email", () => {
    const empty = draftProblems(emptyDraft());
    expect(empty.empty).toBe(true);
    expect(canSave(empty)).toBe(false);
    const odd = draftProblems({ ...emptyDraft(), emails: [{ value: "not-an-address", type: "work" }] });
    expect(odd).toMatchObject({ empty: false, invalidEmails: [0] });
    expect(canSave(odd)).toBe(true);
    expect(canSave(draftProblems({ ...emptyDraft(), organization: "Acme", links: [{ value: "javascript:alert(1)" }] }))).toBe(false);
    expect(canSave(draftProblems({ ...emptyDraft(), organization: "Acme", birthday: { day: "31", month: "", year: "" } }))).toBe(false);
  });

  it("writes only http(s) websites, adding https when the scheme is missing", () => {
    expect(normaliseLink("lind-design.se")).toBe("https://lind-design.se");
    expect(normaliseLink("http://example.org/a")).toBe("http://example.org/a");
    expect(normaliseLink("ftp://example.org")).toBeNull();
    expect(normaliseLink("javascript:alert(1)")).toBeNull();
  });
});

describe("groups, copies and ids", () => {
  it("adds and removes members with escaped patch paths, and creates groups", () => {
    expect(memberUri({ uid: "ABC-1" })).toBe("urn:uuid:ABC-1");
    expect(memberUri({ uid: "urn:uuid:9b1c" })).toBe("urn:uuid:9b1c");
    expect(membersPatch(["urn:uuid:9b1c"], ["urn:uuid:44aa", "mailto:a/b@example.org"])).toEqual({
      "members/urn:uuid:9b1c": true,
      "members/urn:uuid:44aa": null,
      "members/mailto:a~1b@example.org": null,
    });
    expect(memberValuesOf(BO).sort()).toEqual(["mailto:bo.lind@example.net", "mailto:bo@lind-design.se", "urn:uuid:9b1c"]);
    expect(createGroup(" Analytics team ", "A1", ["urn:uuid:9b1c"])).toEqual({ addressBookIds: { A1: true }, kind: "group", name: { full: "Analytics team" }, members: { "urn:uuid:9b1c": true } });
    expect(sharePath("P0193b")).toBe("shareWith/P0193b");
  });

  it("copies a directory card's name, emails, phones, title and department, with a new uid", () => {
    const entry: ContactCard = {
      id: "G17",
      uid: "urn:uuid:0193a",
      addressBookIds: { AD: true },
      kind: "individual",
      name: { full: "Ana Ruiz" },
      emails: { e1: { address: "aruiz@example.org", contexts: { work: true }, pref: 1 } },
      phones: { p1: { number: "+34 910 000 000", features: { voice: true }, contexts: { work: true } } },
      titles: { t1: { name: "Account manager", kind: "title" } },
      organizations: { o1: { name: "example.org", units: [{ name: "Sales" }] } },
    };
    const body = createCard(draftFromDirectory(entry), "A1");
    expect(body).not.toHaveProperty("uid");
    expect(body).toMatchObject({
      name: { full: "Ana Ruiz" },
      emails: { e1: { address: "aruiz@example.org", contexts: { work: true } } },
      phones: { p1: { number: "+34 910 000 000", contexts: { work: true } } },
      titles: { t1: { name: "Account manager", kind: "title" } },
      organizations: { o1: { units: [{ name: "Sales" }] } },
    });
  });

  it("starts 'Add to contacts' from a name split at its last space", () => {
    const draft = draftFromAddress("Lucía Fernández Ortega", "lucia@acme-iberia.es");
    expect(draft).toMatchObject({ given: "Lucía Fernández", surname: "Ortega", displayName: "Lucía Fernández Ortega", emails: [{ value: "lucia@acme-iberia.es", type: "other" }] });
  });

  it("derives the export blob ids of section 5.8", () => {
    expect(exportBlobId("N40", "card")).toBe("X40");
    expect(exportBlobId("G17", "card")).toBe("XG17");
    expect(exportBlobId("A71", "book")).toBe("XA71");
  });

  it("notices data the editor does not show", () => {
    expect(hasHiddenData(BO)).toBe(true); // the "Studio" label
    expect(hasHiddenData({ ...BO, emails: { e1: { address: "bo@example.net" } } })).toBe(false);
    expect(hasHiddenData({ ...BO, emails: {}, "rustpost:hasKey": true })).toBe(true);
  });
});

describe("addLabels", () => {
  it("splits at commas and semicolons, trims, and drops empty and repeated labels", () => {
    expect(addLabels(["Family"], "Friends, Clients;  Gym ,, family,Family")).toEqual(["Family", "Friends", "Clients", "Gym", "family"]);
    expect(addLabels([], ["a, b", " c "])).toEqual(["a", "b", "c"]);
    expect(addLabels(["x"], "  ")).toEqual(["x"]);
  });
});
