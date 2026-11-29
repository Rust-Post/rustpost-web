import { CONTACTS_CAPABILITY, MethodError, RUSTPOST_CONTACTS_CAPABILITY, contactsAccounts } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { MAILBOX, mockClient } from "../test/mockClient.ts";
import { ANA, IRENE, MARCO } from "./calendarData.ts";
import { DIRECTORY_ACCOUNT, fold } from "./contacts.ts";
import { ACCOUNT_ID } from "./data.ts";

const DIR = DIRECTORY_ACCOUNT;

function setup() {
  const { server, client } = mockClient();
  const own = (name: string) => server.contacts.cardByName(ACCOUNT_ID, name)!;
  return { server, client, own };
}

async function query(client: ReturnType<typeof setup>["client"], accountId: string, filter: object | undefined, sort = "name/given") {
  return client.call("ContactCard/query", { accountId, ...(filter ? { filter } : {}), sort: [{ property: sort as "name/given", isAscending: true }], limit: 500, calculateTotal: true });
}

async function names(client: ReturnType<typeof setup>["client"], accountId: string, ids: string[]) {
  const response = await client.call("ContactCard/get", { accountId, ids, properties: ["name"] });
  return response.list.map((card) => card.name?.full ?? "");
}

describe("contacts mock: session", () => {
  it("lists the own account, merged shared accounts and the directory", async () => {
    const { client } = setup();
    const session = await client.session();
    expect(session.capabilities[CONTACTS_CAPABILITY]).toEqual({});
    expect(session.primaryAccounts[RUSTPOST_CONTACTS_CAPABILITY]).toBe(ACCOUNT_ID);
    expect(session.state).toBe("1-1-1");
    expect(session.accounts[ACCOUNT_ID]!.accountCapabilities[RUSTPOST_CONTACTS_CAPABILITY]).toMatchObject({ directoryAccountId: DIR, maxPhotoSize: 262144, davUrl: "/dav/" });
    // Ana shares a calendar (write) and a book (write): one account, both capabilities.
    const ana = session.accounts[ANA.accountId]!;
    expect(ana.isReadOnly).toBe(false);
    expect(Object.keys(ana.accountCapabilities)).toEqual(expect.arrayContaining(["urn:ietf:params:jmap:calendars", CONTACTS_CAPABILITY, "urn:ietf:params:jmap:principals:owner"]));
    expect(session.accounts[MARCO.accountId]!.isReadOnly).toBe(true);
    expect(session.accounts[DIR]).toMatchObject({ name: "Directory", isPersonal: false, isReadOnly: true });
    expect(contactsAccounts(session).map((account) => account.kind)).toEqual(["own", "shared", "shared", "directory"]);
  });

  it("lists books with rights per account", async () => {
    const { client } = setup();
    const own = await client.call("AddressBook/get", { accountId: ACCOUNT_ID, ids: null });
    expect(own.list.map((book) => [book.id, book.name, book.isDefault])).toEqual([
      ["A1", "Contacts", true],
      ["A2", "Suppliers", false],
    ]);
    expect(own.list[0]!.myRights).toEqual({ mayRead: true, mayWrite: true, mayShare: true, mayDelete: false });
    expect(own.list[1]!.shareWith).toEqual({ [`P${IRENE.accountId}`]: { mayRead: true, mayWrite: false, mayShare: false, mayDelete: false } });
    const ana = await client.call("AddressBook/get", { accountId: ANA.accountId, ids: null });
    expect(ana.list.map((book) => [book.id, book.name, book.myRights.mayWrite, book.shareWith])).toEqual([["A4", "Platform team contacts", true, null]]);
    const directory = await client.call("AddressBook/get", { accountId: DIR, ids: null });
    expect(directory.list).toEqual([expect.objectContaining({ id: "AD", myRights: { mayRead: true, mayWrite: false, mayShare: false, mayDelete: false } })]);
    await expect(client.call("AddressBook/get", { accountId: "dir-other", ids: null })).rejects.toMatchObject({ type: "accountNotFound" });
  });
});

describe("contacts mock: reading", () => {
  it("has about 300 own contacts, and letter positions that match the query", async () => {
    const { client } = setup();
    const filter = { inAddressBook: "A1" };
    const all = await query(client, ACCOUNT_ID, filter);
    expect(all.total).toBe(300);
    const index = await client.call("ContactIndex/get", { accountId: ACCOUNT_ID, filter, sort: "name/given" });
    expect(index.total).toBe(300);
    expect(index.letters[0]!.letter).toBe("#");
    // Letters from other scripts come after the Latin ones.
    expect(index.letters.map((entry) => entry.letter)).toEqual(expect.arrayContaining(["B", "Z", "Д", "Ν"]));
    const z = index.letters.findIndex((entry) => entry.letter === "Z");
    expect(index.letters.slice(z + 1).every((entry) => entry.letter.codePointAt(0)! > 0x7f)).toBe(true);
    for (const entry of index.letters) {
      const window = await client.call("ContactCard/query", { accountId: ACCOUNT_ID, filter, position: entry.position, limit: 1 });
      expect(window.ids[0]).toBe(all.ids[entry.position]);
    }
    expect(index.letters.reduce((sum, entry) => sum + entry.count, 0)).toBe(300);
  });

  it("serves a 2,000-entry directory with the same positions, and never hidden or disabled entries", async () => {
    const { client } = setup();
    const index = await client.call("ContactIndex/get", { accountId: DIR, sort: "name/surname" });
    expect(index.total).toBe(2000);
    const m = index.letters.find((entry) => entry.letter === "M")!;
    const window = await client.call("ContactCard/query", { accountId: DIR, sort: [{ property: "name/surname" }], position: m.position, limit: 2 });
    const cards = await client.call("ContactCard/get", { accountId: DIR, ids: window.ids });
    expect(cards.list.every((card) => fold(card.name!.components!.find((part) => part.kind === "surname")!.value).startsWith("m"))).toBe(true);
    for (const text of ["hidden person", "former employee"]) {
      expect((await query(client, DIR, { text })).total).toBe(0);
    }
    const ana = await query(client, DIR, { email: "ana.garcia@rustpost.test" });
    const card = (await client.call("ContactCard/get", { accountId: DIR, ids: ana.ids })).list[0]!;
    expect(card).toMatchObject({ id: "G2", uid: `urn:uuid:${ANA.accountId}`, kind: "individual", media: null, "rustpost:hasKey": true });
    expect(card.emails?.e1).toEqual({ address: "ana.garcia@rustpost.test", contexts: { work: true }, pref: 1 });
    expect(card.organizations?.o1).toEqual({ name: "rustpost.test", units: [{ name: "Engineering" }] });
  });

  it("sorts by surname and searches by word prefix, accents folded", async () => {
    const { client, own } = setup();
    const bySurname = await query(client, ACCOUNT_ID, { inAddressBook: "A1", kind: "individual" }, "name/surname");
    const list = await names(client, ACCOUNT_ID, bySurname.ids.slice(0, 500));
    expect(list.indexOf("Bo Lind")).toBeGreaterThan(list.indexOf("Ana García"));
    const garcia = await query(client, ACCOUNT_ID, { text: "garcia" });
    expect(await names(client, ACCOUNT_ID, garcia.ids)).toContain("Ana García");
    expect((await query(client, ACCOUNT_ID, { text: "lind des" })).total).toBe(1);
    expect((await query(client, ACCOUNT_ID, { text: "ind" })).ids).not.toContain(own("Bo Lind").id);
    // One letter only matches the starts of names and addresses.
    const a = await query(client, DIR, { text: "a" });
    expect(a.total).toBeGreaterThan(0);
    expect(a.total).toBeLessThan(2000);
    expect((await query(client, ACCOUNT_ID, { email: "BO@lind-design.se" })).total).toBe(1);
    expect((await query(client, ACCOUNT_ID, { phone: "4670" })).total).toBe(1);
    expect((await query(client, ACCOUNT_ID, { hasMember: own("Bo Lind").uid })).ids).toEqual([own("Analytics team").id]);
    await expect(query(client, DIR, { hasMember: "x" })).rejects.toMatchObject({ type: "unsupportedFilter" });
    await expect(client.call("ContactCard/query", { accountId: ACCOUNT_ID, sort: [{ property: "email" as "created" }] })).rejects.toMatchObject({ type: "unsupportedSort" });
  });
});

describe("contacts mock: suggestions", () => {
  it("ranks own cards above the directory for the same address, and groups after individuals", async () => {
    const { client } = setup();
    const ana = await client.call("Recipient/suggest", { accountId: ACCOUNT_ID, text: "ana gar" });
    const first = ana.list.find((item) => item.email === "ana.garcia@rustpost.test")!;
    expect(first).toMatchObject({ name: "Ana García", source: "personal", accountId: ACCOUNT_ID, isGroup: false });
    expect(ana.list.filter((item) => item.email === "ana.garcia@rustpost.test")).toHaveLength(1);
    const analytics = await client.call("Recipient/suggest", { accountId: ACCOUNT_ID, text: "analytics", limit: 20 });
    const group = analytics.list.find((item) => item.isGroup)!;
    expect(group).toMatchObject({ name: "Analytics team", email: null, isGroup: true, memberCount: 6, source: "personal" });
    const kenji = await client.call("Recipient/suggest", { accountId: ACCOUNT_ID, text: "kenji" });
    expect(kenji.list[0]).toMatchObject({ email: "kenji@wrenhollow.example", source: "recent", accountId: null, contactId: null });
    await expect(client.call("Recipient/suggest", { accountId: ACCOUNT_ID, text: "" })).rejects.toMatchObject({ type: "invalidArguments" });
    await expect(client.call("Recipient/suggest", { accountId: DIR, text: "a" })).rejects.toMatchObject({ type: "accountNotSupportedByMethod" });
  });

  it("learns from a send and forgets one address or all", async () => {
    const { client, server } = setup();
    const identity = server.identities[0]!;
    const result = client.batch();
    result.call("Email/set", {
      accountId: ACCOUNT_ID,
      create: { d1: { mailboxIds: { [MAILBOX.drafts]: true }, from: [{ name: identity.name, email: identity.email }], to: [{ name: "Zelda Quark", email: "zelda@quark.example" }], bcc: [{ name: "Hidden", email: "bcc@quark.example" }], subject: "Hi", bodyValues: { t: { value: "x" } }, textBody: [{ partId: "t", type: "text/plain" }] } },
    });
    result.call("EmailSubmission/set", { accountId: ACCOUNT_ID, create: { s1: { identityId: identity.id, emailId: "#d1" } } });
    await result.send();
    expect(server.contacts.recent().slice(0, 2).map((row) => [row.address, row.name])).toEqual(expect.arrayContaining([["zelda@quark.example", "Zelda Quark"], ["bcc@quark.example", null]]));
    const zelda = await client.call("Recipient/suggest", { accountId: ACCOUNT_ID, text: "zel" });
    expect(zelda.list[0]).toMatchObject({ name: "Zelda Quark", source: "recent" });
    expect((await client.call("Recipient/forget", { accountId: ACCOUNT_ID, addresses: ["ZELDA@quark.example"] })).forgotten).toBe(1);
    expect((await client.call("Recipient/suggest", { accountId: ACCOUNT_ID, text: "zel" })).list).toEqual([]);
    const all = await client.call("Recipient/forget", { accountId: ACCOUNT_ID, addresses: null });
    expect(all.forgotten).toBeGreaterThan(5);
    expect(server.contacts.recent()).toEqual([]);
  });
});

describe("contacts mock: groups", () => {
  it("expands both stored forms and counts unresolved members", async () => {
    const { client, own } = setup();
    const analytics = await client.call("ContactGroup/expand", { accountId: ACCOUNT_ID, id: own("Analytics team").id });
    expect(analytics.members).toHaveLength(6);
    expect(analytics.members[0]).toEqual({ name: "Bo Lind", email: "bo.lind@example.net", contactId: own("Bo Lind").id });
    expect(analytics.unresolved).toBe(0);
    const family = await client.call("ContactGroup/expand", { accountId: ACCOUNT_ID, id: own("Family").id });
    expect([family.members.length, family.unresolved]).toEqual([3, 1]);
    await expect(client.call("ContactGroup/expand", { accountId: ACCOUNT_ID, id: own("Bo Lind").id })).rejects.toMatchObject({ type: "invalidArguments" });
  });

  it("exports an Apple group in the X- form and a vCard 4.0 group with KIND", async () => {
    const { server, own } = setup();
    const apple = await server.handle(`/jmap/download/${ACCOUNT_ID}/X${own("Analytics team").id.slice(1)}/a.vcf`);
    const text = await apple!.text();
    expect(apple!.headers.get("Content-Type")).toBe("text/vcard; charset=utf-8");
    expect(text).toContain("X-ADDRESSBOOKSERVER-KIND:group");
    expect(text).toContain(`X-ADDRESSBOOKSERVER-MEMBER:${own("Bo Lind").uid}`);
    const family = await (await server.handle(`/jmap/download/${ACCOUNT_ID}/X${own("Family").id.slice(1)}/f.vcf`))!.text();
    expect(family).toContain("VERSION:4.0");
    expect(family).toContain("KIND:group");
    const photo = await server.handle(`/jmap/download/${ACCOUNT_ID}/Y${own("Bo Lind").id.slice(1)}/p`);
    expect(photo!.headers.get("Content-Type")).toBe("image/png");
    expect([...new Uint8Array(await photo!.arrayBuffer()).slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
  });
});

describe("contacts mock: writing", () => {
  it("creates, patches members and keywords, moves and destroys", async () => {
    const { client, own, server } = setup();
    const created = await client.call("ContactCard/set", {
      accountId: ACCOUNT_ID,
      create: { c1: { addressBookIds: { A1: true }, name: { components: [{ kind: "given", value: "Zoe" }, { kind: "surname", value: "Ng" }], full: "Zoe Ng" }, emails: { x: { address: "zoe@ng.example" } }, links: { y: { uri: "https://ng.example" } } } },
    });
    const answer = created.created!.c1!;
    expect(answer).toMatchObject({ id: expect.stringMatching(/^N\d+$/), uid: expect.stringMatching(/^urn:uuid:/), emails: { e1: { address: "zoe@ng.example" } }, phones: {}, addresses: {}, links: { l1: { uri: "https://ng.example" } } });
    const group = own("Analytics team");
    const updated = await client.call("ContactCard/set", {
      accountId: ACCOUNT_ID,
      update: {
        [group.id]: { [`members/${answer.uid!.replace(/~/g, "~0").replace(/\//g, "~1")}`]: true, [`members/${own("Bo Lind").uid}`]: null },
        [answer.id]: { "keywords/VIP": true },
      },
    });
    expect(updated.notUpdated).toBeNull();
    expect(Object.keys(server.contacts.card(group.id)!.members!)).toContain(answer.uid);
    expect(server.contacts.card(group.id)!.members![own("Bo Lind").uid]).toBeUndefined();
    expect(server.contacts.card(answer.id)!.keywords).toEqual({ VIP: true });
    // Move to Suppliers through addressBookIds.
    await client.call("ContactCard/set", { accountId: ACCOUNT_ID, update: { [answer.id]: { "addressBookIds/A1": null, "addressBookIds/A2": true } } });
    expect(server.contacts.card(answer.id)!.addressBookIds).toEqual({ A2: true });
    const refused = await client.call("ContactCard/set", {
      accountId: ACCOUNT_ID,
      update: { [answer.id]: { uid: "x", "name/full": "No" } },
      create: { bad: { addressBookIds: { A1: true } }, dup: { addressBookIds: { A1: true }, uid: own("Bo Lind").uid, name: { full: "Dup" } }, link: { addressBookIds: { A1: true }, name: { full: "L" }, links: { a: { uri: "javascript:alert(1)" } } } },
    });
    expect(refused.notUpdated![answer.id]!.type).toBe("invalidProperties");
    expect(refused.notCreated!.bad).toMatchObject({ type: "invalidProperties", properties: ["name", "organizations", "emails"] });
    expect(refused.notCreated!.dup).toMatchObject({ type: "alreadyExists", existingId: own("Bo Lind").id });
    expect(refused.notCreated!.link).toMatchObject({ type: "invalidProperties", properties: ["links"] });
    const patch = await client.call("ContactCard/set", { accountId: ACCOUNT_ID, update: { [answer.id]: { "name/full": "No" } } });
    expect(patch.notUpdated![answer.id]!.type).toBe("invalidPatch");
    const destroyed = await client.call("ContactCard/set", { accountId: ACCOUNT_ID, destroy: [answer.id] });
    expect(destroyed.destroyed).toEqual([answer.id]);
    expect(destroyed.newState).not.toBe(destroyed.oldState);
  });

  it("refuses writes to a read-only shared book and to the directory, and allows the write share", async () => {
    const { client } = setup();
    const football = await client.call("ContactCard/query", { accountId: MARCO.accountId, limit: 1 });
    const readOnly = await client.call("ContactCard/set", { accountId: MARCO.accountId, update: { [football.ids[0]!]: { notes: null } }, create: { c: { addressBookIds: { A6: true }, name: { full: "X" } } } });
    expect(readOnly.notUpdated![football.ids[0]!]!.type).toBe("forbidden");
    expect(readOnly.notCreated!.c!.type).toBe("forbidden");
    const directory = await client.call("ContactCard/set", { accountId: DIR, destroy: ["G2"] });
    expect(directory.notDestroyed!.G2!.type).toBe("forbidden");
    const platform = await client.call("ContactCard/set", { accountId: ANA.accountId, create: { c: { addressBookIds: { A4: true }, name: { full: "New teammate" } } } });
    expect(platform.created?.c?.id).toMatch(/^N/);
    const book = await client.call("AddressBook/set", { accountId: ACCOUNT_ID, destroy: ["A1", "A2"] });
    expect(book.notDestroyed).toMatchObject({ A1: { type: "forbidden" }, A2: { type: "addressBookHasContents" } });
  });

  it("shares a book through shareWith patches", async () => {
    const { client } = setup();
    const response = await client.call("AddressBook/set", {
      accountId: ACCOUNT_ID,
      create: { b1: { name: "Neighbours" } },
      update: { A2: { [`shareWith/P${MARCO.accountId}`]: { mayRead: true, mayWrite: true } } },
    });
    expect(response.created!.b1).toMatchObject({ id: expect.stringMatching(/^A\d+$/), isDefault: false, myRights: { mayDelete: true } });
    expect(response.updated!.A2!.shareWith).toMatchObject({ [`P${MARCO.accountId}`]: { mayWrite: true, mayShare: false } });
    const self = await client.call("AddressBook/set", { accountId: ACCOUNT_ID, update: { A2: { [`shareWith/P${ACCOUNT_ID}`]: { mayRead: true } } } });
    expect(self.notUpdated!.A2!.type).toBe("invalidProperties");
    const sharee = await client.call("AddressBook/set", { accountId: MARCO.accountId, update: { A6: { isSubscribed: false, name: "Fútbol" } } });
    expect(sharee.notUpdated).toBeNull();
    expect((await client.call("AddressBook/get", { accountId: MARCO.accountId, ids: ["A6"] })).list[0]).toMatchObject({ name: "Fútbol", isSubscribed: false });
  });

  it("checks uploaded photos by their bytes and size", async () => {
    const { client } = setup();
    const text = await client.upload(new Blob(["not an image"]), "image/png");
    const big = await client.upload(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...new Uint8Array(300_000)])]), "image/png");
    const good = await client.upload(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])]), "image/jpeg");
    const response = await client.call("ContactCard/set", {
      accountId: ACCOUNT_ID,
      create: {
        a: { addressBookIds: { A1: true }, name: { full: "A" }, media: { photo: { kind: "photo", blobId: text.blobId } } },
        b: { addressBookIds: { A1: true }, name: { full: "B" }, media: { photo: { kind: "photo", blobId: big.blobId } } },
        c: { addressBookIds: { A1: true }, name: { full: "C" }, media: { photo: { kind: "photo", blobId: good.blobId, mediaType: "image/jpeg" } } },
      },
    });
    expect(response.notCreated!.a!.type).toBe("invalidProperties");
    expect(response.notCreated!.b!.type).toBe("tooLarge");
    expect(response.created!.c!.media).toEqual({ photo: { "@type": "Media", kind: "photo", blobId: `Y${response.created!.c!.id.slice(1)}`, mediaType: "image/jpeg" } });
  });

  it("imports a .vcf with a duplicate and a bad card, as skip, copy or replace", async () => {
    const { client, own, server } = setup();
    const bo = own("Bo Lind");
    const vcf = [
      "BEGIN:VCARD", "VERSION:3.0", "FN:Nora Quist", "N:Quist;Nora;;;", "EMAIL;TYPE=INTERNET,WORK:nora@quist.example", "UID:nora-1", "END:VCARD",
      "BEGIN:VCARD", "VERSION:4.0", "FN:Bo Lind (old)", `UID:${bo.uid}`, "END:VCARD",
      "BEGIN:VCARD", "VERSION:3.0", "NOTE:nothing else", "END:VCARD",
      "BEGIN:VCARD", "VERSION:2.1", "N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:M=C3=BCller;J=C3=BCrgen", "TEL;CELL:+49 170 1", "END:VCARD",
    ].join("\r\n");
    const upload = await client.upload(new Blob([vcf]), "text/vcard");
    const skip = await client.call("ContactCard/import", { accountId: ACCOUNT_ID, addressBookId: "A1", blobId: upload.blobId });
    expect(Object.keys(skip.created)).toEqual(["0", "3"]);
    expect(skip.skipped).toEqual([{ index: 1, uid: bo.uid, existingId: bo.id }]);
    expect(skip.notCreated["2"]).toMatchObject({ type: "invalidProperties", description: expect.any(String) });
    expect(server.contacts.card(skip.created["3"]!)!.name?.components).toEqual([{ kind: "given", value: "Jürgen" }, { kind: "surname", value: "Müller" }]);
    expect(server.contacts.storedVersion(skip.created["3"]!)).toBe("3.0");
    const copy = await client.call("ContactCard/import", { accountId: ACCOUNT_ID, addressBookId: "A1", blobId: upload.blobId, onDuplicate: "copy" });
    expect(Object.keys(copy.created)).toEqual(["0", "1", "3"]);
    const replace = await client.call("ContactCard/import", { accountId: ACCOUNT_ID, addressBookId: "A1", blobId: upload.blobId, onDuplicate: "replace" });
    expect(replace.created["1"]).toBe(bo.id);
    expect(server.contacts.card(bo.id)!.name?.full).toBe("Bo Lind (old)");
    await expect(client.call("ContactCard/import", { accountId: MARCO.accountId, addressBookId: "A6", blobId: upload.blobId })).rejects.toBeInstanceOf(MethodError);
  });

  it("finds keys on personal cards and in the directory", async () => {
    const { client } = setup();
    const keys = await client.call("ContactKey/get", { accountId: ACCOUNT_ID, addresses: ["kai.mueller@example.de", "ana.garcia@rustpost.test", "nobody@example.com"] });
    expect(keys.list["kai.mueller@example.de"]).toEqual([expect.objectContaining({ source: "personal", mediaType: "application/pgp-keys", uri: null })]);
    expect(keys.list["ana.garcia@rustpost.test"]).toEqual([expect.objectContaining({ source: "directory", accountId: DIR, contactId: "G2" })]);
    expect(keys.list["nobody@example.com"]).toEqual([]);
  });

  it("answers polling with states and refuses changes", async () => {
    const { client } = setup();
    const empty = await client.call("ContactCard/get", { accountId: ACCOUNT_ID, ids: [] });
    expect(empty.list).toEqual([]);
    expect(typeof empty.state).toBe("string");
    const batch = client.batch();
    const changes = batch.call("ContactCard/query", { accountId: ACCOUNT_ID, anchor: "x" } as never);
    const result = await batch.send();
    expect(() => result.get(changes)).toThrow(MethodError);
  });
});
