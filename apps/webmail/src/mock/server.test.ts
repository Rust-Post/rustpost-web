import { MethodError, type Session } from "@rustpost/jmap-client";
import { describe, expect, it, vi } from "vitest";
import { OTHER_ACCOUNT } from "./credentials.ts";
import { ACCOUNT_ID, buildEmails } from "./data.ts";
import type { MockServer } from "./server.ts";
import { MAILBOX, mockClient } from "../test/mockClient.ts";

const accountId = ACCOUNT_ID;

describe("mock server: webmail v2 contract", () => {
  it("creates, renames, nests and destroys mailboxes with the contract's errors", async () => {
    const { client, server } = mockClient();
    const created = await client.call("Mailbox/set", { accountId, create: { k1: { name: "Facturas", parentId: null } } });
    const id = created.created!.k1!.id;
    expect(server.mailboxes.find((mailbox) => mailbox.id === id)?.name).toBe("Facturas");

    const duplicate = await client.call("Mailbox/set", { accountId, create: { k1: { name: "Facturas", parentId: null } } });
    expect(duplicate.notCreated?.k1?.type).toBe("invalidProperties");
    const slash = await client.call("Mailbox/set", { accountId, create: { k1: { name: "a/b", parentId: null } } });
    expect(slash.notCreated?.k1?.properties).toEqual(["name"]);

    const moved = await client.call("Mailbox/set", { accountId, update: { [id]: { parentId: MAILBOX.projects, name: "Facturas 2027" } } });
    expect(moved.updated).toEqual({ [id]: null });
    expect(server.mailboxes.find((mailbox) => mailbox.id === id)).toMatchObject({ parentId: MAILBOX.projects, name: "Facturas 2027" });

    const loop = await client.call("Mailbox/set", { accountId, update: { [MAILBOX.projects]: { parentId: id } } });
    expect(loop.notUpdated?.[MAILBOX.projects]).toMatchObject({ type: "invalidProperties", properties: ["parentId"] });

    const role = await client.call("Mailbox/set", { accountId, update: { [MAILBOX.inbox]: { name: "Entrada" } }, destroy: [MAILBOX.trash] });
    expect(role.notUpdated?.[MAILBOX.inbox]?.type).toBe("forbidden");
    expect(role.notDestroyed?.[MAILBOX.trash]?.type).toBe("forbidden");

    const hasChild = await client.call("Mailbox/set", { accountId, destroy: [MAILBOX.projects] });
    expect(hasChild.notDestroyed?.[MAILBOX.projects]?.type).toBe("mailboxHasChild");
    const hasEmail = await client.call("Mailbox/set", { accountId, destroy: [MAILBOX.receipts] });
    expect(hasEmail.notDestroyed?.[MAILBOX.receipts]?.type).toBe("mailboxHasEmail");
    const before = server.emails.filter((email) => email.mailboxIds[MAILBOX.receipts]).length;
    expect(before).toBeGreaterThan(0);
    const removed = await client.call("Mailbox/set", { accountId, destroy: [MAILBOX.receipts], onDestroyRemoveEmails: true });
    expect(removed.destroyed).toEqual([MAILBOX.receipts]);
    expect(server.emails.some((email) => email.mailboxIds[MAILBOX.receipts])).toBe(false);
  });

  it("reports which special folders may be renamed or deleted in myRights", async () => {
    const { client } = mockClient();
    const { list } = await client.call("Mailbox/get", { accountId, ids: null });
    expect(list.find((mailbox) => mailbox.role === "inbox")?.myRights.mayRename).toBe(false);
    expect(list.find((mailbox) => mailbox.id === MAILBOX.projects)?.myRights.mayDelete).toBe(true);
    expect(list.find((mailbox) => mailbox.id === MAILBOX.clients)?.parentId).toBe(MAILBOX.projects);
  });

  it("moves emails with mailboxIds patches, keeps at least one mailbox, and sets any keyword", async () => {
    const { client, server } = mockClient();
    const email = server.emails.find((candidate) => candidate.mailboxIds[MAILBOX.inbox])!;
    const response = await client.call("Email/set", {
      accountId,
      update: {
        [email.id]: { [`mailboxIds/${MAILBOX.inbox}`]: null, [`mailboxIds/${MAILBOX.junk}`]: true, "keywords/$junk": true },
      },
    });
    expect(response.updated).toEqual({ [email.id]: null });
    const after = server.emails.find((candidate) => candidate.id === email.id)!;
    expect(after.mailboxIds).toEqual({ [MAILBOX.junk]: true });
    expect(after.keywords.$junk).toBe(true);

    const orphan = await client.call("Email/set", { accountId, update: { [email.id]: { [`mailboxIds/${MAILBOX.junk}`]: null } } });
    expect(orphan.notUpdated?.[email.id]?.type).toBe("invalidProperties");

    const destroyed = await client.call("Email/set", { accountId, destroy: [email.id] });
    expect(destroyed.destroyed).toEqual([email.id]);
    expect(server.emails.some((candidate) => candidate.id === email.id)).toBe(false);
  });

  it("refuses Identity and EmailSubmission without the submission capability", async () => {
    const { server } = mockClient();
    const answer = await server.handle("/jmap/api", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-RustPost-Request": "1" },
      body: JSON.stringify({ using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"], methodCalls: [["Identity/get", { accountId }, "c0"]] }),
    });
    const body = (await answer!.json()) as { methodResponses: [string, { type: string }, string][] };
    expect(body.methodResponses[0]).toEqual(["error", { type: "unknownMethod" }, "c0"]);
  });

  it("uploads blobs, stores a draft referencing them and sends it in one request", async () => {
    const { client, server } = mockClient();
    const upload = await client.upload(new Blob(["%PDF-1.4"], { type: "application/pdf" }), "application/pdf");
    expect(upload).toMatchObject({ accountId, type: "application/pdf", size: 8 });

    const batch = client.batch();
    const store = batch.call("Email/set", {
      accountId,
      create: {
        d1: {
          mailboxIds: { [MAILBOX.drafts]: true },
          keywords: { $draft: true, $seen: true },
          from: [{ name: "Demo User", email: "demo@rustpost.test" }],
          to: [{ name: null, email: "demo@rustpost.test" }],
          bcc: [{ name: null, email: "hidden@example.org" }],
          subject: "Hello",
          htmlBody: [{ partId: "html", type: "text/html" }],
          textBody: [{ partId: "text", type: "text/plain" }],
          bodyValues: { html: { value: "<p>Hi</p>" }, text: { value: "Hi" } },
          attachments: [{ blobId: upload.blobId, name: "a.pdf", type: "application/pdf", disposition: "attachment" }],
        },
      },
    });
    const submit = batch.call("EmailSubmission/set", {
      accountId,
      create: { s1: { identityId: "I1", emailId: "#d1" } },
      onSuccessUpdateEmail: { "#s1": { [`mailboxIds/${MAILBOX.drafts}`]: null, [`mailboxIds/${MAILBOX.sent}`]: true, "keywords/$draft": null } },
    });
    const result = await batch.send();
    const emailId = result.get(store).created!.d1!.id;
    expect(result.get(submit).created?.s1).toMatchObject({ undoStatus: "final" });
    expect(result.implicit(submit, "Email/set")?.updated).toEqual({ [emailId]: null });

    const sent = server.emails.find((email) => email.id === emailId)!;
    expect(sent.mailboxIds).toEqual({ [MAILBOX.sent]: true });
    expect(sent.keywords.$draft).toBeUndefined();
    expect(sent.hasAttachment).toBe(true);
    const delivered = server.emails.find((email) => email.mailboxIds[MAILBOX.inbox] && email.subject === "Hello")!;
    expect(delivered.bcc).toBeNull();
    expect(delivered.keywords.$seen).toBeUndefined();
    expect(server.requests.at(-1)?.using).toContain("urn:ietf:params:jmap:submission");
  });

  it("answers each submission error type", async () => {
    const submit = async (from: string, to: string[], options = {}) => {
      const { client } = mockClient(options);
      const batch = client.batch();
      batch.call("Email/set", {
        accountId,
        create: {
          d1: {
            mailboxIds: { [MAILBOX.drafts]: true },
            from: [{ name: null, email: from }],
            to: to.map((email) => ({ name: null, email })),
            textBody: [{ partId: "t", type: "text/plain" }],
            bodyValues: { t: { value: "x" } },
          },
        },
      });
      const handle = batch.call("EmailSubmission/set", { accountId, create: { s1: { identityId: "I1", emailId: "#d1" } } });
      return (await batch.send()).get(handle).notCreated?.s1?.type;
    };
    expect(await submit("support@rustpost.test", ["a@example.org"])).toBe("forbiddenFrom");
    expect(await submit("demo@rustpost.test", [])).toBe("noRecipients");
    expect(await submit("demo@rustpost.test", Array.from({ length: 101 }, (_, n) => `r${n}@example.org`))).toBe("tooManyRecipients");
    expect(await submit("demo@rustpost.test", ["a@example.org"], { canSend: false })).toBe("forbiddenToSend");
  });

  it("refuses drafts from addresses that are not the user's", async () => {
    const { client } = mockClient();
    const response = await client.call("Email/set", {
      accountId,
      create: { d1: { mailboxIds: { [MAILBOX.drafts]: true }, from: [{ name: null, email: "ceo@example.org" }] } },
    });
    expect(response.notCreated?.d1?.type).toBe("forbidden");
  });

  it("previews an HTML-only draft as text, decoding each entity once", async () => {
    const { client, server } = mockClient();
    const response = await client.call("Email/set", {
      accountId,
      create: {
        d1: {
          mailboxIds: { [MAILBOX.drafts]: true },
          from: [{ name: "Demo User", email: "demo@rustpost.test" }],
          htmlBody: [{ partId: "html", type: "text/html" }],
          bodyValues: { html: { value: "<style>p{}</style ><p>Use &amp;lt;b&amp;gt; for&nbsp;bold &amp; &lt;i&gt;</p><script>x()</script\n>" } },
        },
      },
    });
    const draft = server.emails.find((email) => email.id === response.created!.d1!.id)!;
    expect(draft.preview).toBe("Use &lt;b&gt; for bold & <i>");
  });

  it("follows the settled details: role only null, INBOX taken, creation-id parents, keyword limits", async () => {
    const { client, server } = mockClient();
    const roles = await client.call("Mailbox/set", { accountId, create: { a: { name: "X", parentId: null, role: "archive" } } });
    expect(roles.notCreated?.a).toMatchObject({ type: "invalidProperties", properties: ["role"] });
    const inbox = await client.call("Mailbox/set", { accountId, create: { a: { name: "inbox", parentId: null } } });
    expect(inbox.notCreated?.a?.properties).toEqual(["name"]);
    const nested = await client.call("Mailbox/set", { accountId, create: { a: { name: "Top", parentId: null, role: null }, b: { name: "Child", parentId: "#a" } } });
    expect(server.mailboxes.find((mailbox) => mailbox.id === nested.created!.b!.id)?.parentId).toBe(nested.created!.a!.id);
    expect(server.mailboxes.find((mailbox) => mailbox.id === nested.created!.a!.id)?.isSubscribed).toBe(true);

    const email = server.emails[0]!;
    const many = Object.fromEntries(Array.from({ length: 31 }, (_, n) => [`keywords/tag${n}`, true]));
    expect((await client.call("Email/set", { accountId, update: { [email.id]: many } })).notUpdated?.[email.id]?.type).toBe("tooManyKeywords");
    const both = await client.call("Email/set", { accountId, update: { [email.id]: { keywords: {}, "keywords/$seen": true } } });
    expect(both.notUpdated?.[email.id]?.type).toBe("invalidPatch");
    await client.call("Email/set", { accountId, update: { [email.id]: { "keywords/$Important": true } } });
    expect(server.emails.find((candidate) => candidate.id === email.id)?.keywords.$important).toBe(true);
  });

  it("delivers to the local inbox a moment after the send succeeds when queued", async () => {
    vi.useFakeTimers();
    try {
      const { client, server } = mockClient({ deliveryDelayMs: 1500 });
      const batch = client.batch();
      batch.call("Email/set", {
        accountId,
        create: {
          d1: {
            mailboxIds: { [MAILBOX.drafts]: true },
            from: [{ name: null, email: "demo@rustpost.test" }],
            to: [{ name: null, email: "demo@rustpost.test" }],
            subject: "Queued",
            textBody: [{ partId: "t", type: "text/plain" }],
            bodyValues: { t: { value: "x" } },
          },
        },
      });
      batch.call("EmailSubmission/set", { accountId, create: { s1: { identityId: "I1", emailId: "#d1" } } });
      await batch.send();
      const inInbox = () => server.emails.some((email) => email.subject === "Queued" && email.mailboxIds[MAILBOX.inbox]);
      expect(inInbox()).toBe(false);
      vi.advanceTimersByTime(1500);
      expect(inInbox()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("updates signatures with Identity/set and refuses create", async () => {
    const { client, server } = mockClient();
    const response = await client.call("Identity/set", {
      accountId,
      update: { I2: { htmlSignature: "<p>Support</p>", textSignature: "Support" } },
      create: { x: { email: "new@rustpost.test" } },
    });
    expect(response.updated).toEqual({ I2: null });
    expect(response.notCreated?.x?.type).toBe("forbidden");
    expect(server.identities.find((identity) => identity.id === "I2")?.textSignature).toBe("Support");
    await expect(client.call("Thread/get", { accountId, ids: ["nope"] })).resolves.toMatchObject({ notFound: ["nope"] });
    await expect(client.call("Mailbox/changes" as "Mailbox/get", { accountId })).rejects.toBeInstanceOf(MethodError);
  });

  it("answers mail and takes uploads for the account another tab signed in as, and for no other", async () => {
    const { client } = mockClient({ signedInElsewhere: () => true });
    const other = OTHER_ACCOUNT.accountId;
    await expect(client.accountId()).resolves.toBe(other);

    // Every mail answer names the account it was asked for.
    const batch = client.batch();
    const mailboxes = batch.call("Mailbox/get", { accountId: other });
    const query = batch.call("Email/query", { accountId: other, filter: { inMailbox: MAILBOX.inbox }, limit: 1 });
    const emails = batch.call("Email/get", { accountId: other, ids: [] });
    const threads = batch.call("Thread/get", { accountId: other, ids: [] });
    const identities = batch.call("Identity/get", { accountId: other });
    const set = batch.call("Email/set", { accountId: other });
    const answers = await batch.send();
    for (const handle of [mailboxes, query, emails, threads, identities, set]) expect(answers.get(handle).accountId).toBe(other);
    await expect(client.call("Mailbox/get", { accountId })).rejects.toMatchObject({ type: "accountNotFound" });

    // An upload goes to the account's own id, as the session's uploadUrl says, and not to the demo user's.
    await expect(client.upload(new Blob(["x"]), "text/plain")).resolves.toMatchObject({ accountId: other, size: 1 });
    await expect(client.upload(new Blob(["x"]), "text/plain", { accountId })).rejects.toMatchObject({ status: 404 });
  });
});

/** One method of every capability the mock knows, mail and submission included. */
const PROBES: [capability: string, method: string, args: Record<string, unknown>][] = [
  ["urn:ietf:params:jmap:mail", "Mailbox/get", { ids: null }],
  ["urn:ietf:params:jmap:submission", "Identity/get", { ids: null }],
  ["urn:ietf:params:jmap:calendars", "Calendar/get", { ids: null }],
  ["urn:ietf:params:jmap:principals", "Principal/get", { ids: [] }],
  ["https://rustpost.org/ns/jmap/calendars", "CalendarInvite/get", { emailIds: [] }],
  ["urn:ietf:params:jmap:contacts", "AddressBook/get", { ids: null }],
  ["https://rustpost.org/ns/jmap/contacts", "Recipient/suggest", { text: "a" }],
  ["urn:ietf:params:jmap:sieve", "SieveScript/get", { ids: null }],
  ["urn:ietf:params:jmap:vacationresponse", "VacationResponse/get", { ids: null }],
  ["https://rustpost.org/ns/jmap/sieve", "SieveRun/get", { ids: [] }],
  ["https://rustpost.org/ns/jmap/crypto", "CryptoKey/get", { ids: null }],
  ["https://rustpost.org/ns/jmap/notes", "Note/query", {}],
];

/** Sends every probe under `accountId` in one request and returns, per capability, the account the answer names or the error's type. */
async function probe(server: MockServer, accountId: string): Promise<Record<string, string>> {
  const answer = await server.handle("/jmap/api", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-RustPost-Request": "1" },
    body: JSON.stringify({ using: ["urn:ietf:params:jmap:core", ...PROBES.map(([capability]) => capability)], methodCalls: PROBES.map(([, method, args], index) => [method, { accountId, ...args }, `c${index}`]) }),
  });
  const { methodResponses } = (await answer!.json()) as { methodResponses: [string, { accountId?: string; type?: string }, string][] };
  return Object.fromEntries(PROBES.map(([capability], index) => {
    const [name, body] = methodResponses.find(([, , id]) => id === `c${index}`)!;
    return [capability, name === "error" ? `error: ${body.type}` : String(body.accountId)];
  }));
}

const sessionOf = async (server: MockServer) => (await (await server.handle("/jmap/session"))!.json()) as Session;

describe("mock server: the account another tab signed in as", () => {
  it("names in the session exactly the capabilities whose methods answer for the account, for either account", async () => {
    let elsewhere = false;
    const { server } = mockClient({ signedInElsewhere: () => elsewhere });
    // The table covers what the mock can announce: a capability added to the session needs a probe here.
    const demo = await sessionOf(server);
    expect(Object.keys(demo.primaryAccounts).sort()).toEqual(["urn:ietf:params:jmap:core", ...PROBES.map(([capability]) => capability)].sort());

    for (const [signedIn, own, stranger] of [
      [false, ACCOUNT_ID, OTHER_ACCOUNT.accountId],
      [true, OTHER_ACCOUNT.accountId, ACCOUNT_ID],
    ] as const) {
      elsewhere = signedIn;
      const session = await sessionOf(server);
      const answers = await probe(server, own);
      for (const [capability] of PROBES) {
        const announced = capability in session.primaryAccounts;
        // Announced: the session names this account for it, and the method answers under that id. Not announced: it is refused.
        if (announced) expect([capability, session.primaryAccounts[capability], answers[capability]]).toEqual([capability, own, own]);
        else expect([capability, answers[capability]]).toEqual([capability, "error: accountNotSupportedByMethod"]);
        expect([capability, capability in session.capabilities]).toEqual([capability, announced]);
      }
      // What the account itself is said to support is what the session says it is the primary account of.
      const supported = Object.keys(session.accounts[own]!.accountCapabilities);
      for (const capability of supported) expect(session.primaryAccounts[capability]).toBe(own);
      // Nothing answers under the id of the account that is not signed in.
      expect(session.accounts[stranger]).toBeUndefined();
      expect(new Set(Object.values(await probe(server, stranger)))).toEqual(new Set(["error: accountNotFound"]));
    }

    // The second account has mail and nothing else: no account of another user either.
    elsewhere = true;
    const other = await sessionOf(server);
    expect(Object.keys(other.primaryAccounts).sort()).toEqual(["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:submission"]);
    expect(Object.keys(other.accounts)).toEqual([OTHER_ACCOUNT.accountId]);
  });

  it("keeps the mail of each account apart: what one creates, renames or deletes is not answered under the other's id", async () => {
    let elsewhere = false;
    const { client, server } = mockClient({ signedInElsewhere: () => elsewhere });
    const other = OTHER_ACCOUNT.accountId;
    const names = async (id: string) => (await client.call("Mailbox/get", { accountId: id, ids: null })).list.map((mailbox) => mailbox.name);
    const inInbox = async (id: string) => (await client.call("Email/query", { accountId: id, filter: { inMailbox: MAILBOX.inbox }, calculateTotal: true })).total;

    // The demo user adds a folder, renames one, deletes a message, edits a signature and uploads a file.
    const before = await names(accountId);
    const total = (await inInbox(accountId))!;
    const victim = server.emails.find((email) => email.mailboxIds[MAILBOX.inbox])!;
    await client.call("Mailbox/set", { accountId, create: { k1: { name: "Facturas", parentId: null } }, update: { [MAILBOX.projects]: { name: "Proyectos" } } });
    await client.call("Email/set", { accountId, destroy: [victim.id] });
    await client.call("Identity/set", { accountId, update: { I1: { textSignature: "Mine" } } });
    const upload = await client.upload(new Blob(["demo's"]), "text/plain");
    expect(await names(accountId)).toEqual(expect.arrayContaining(["Facturas", "Proyectos"]));

    // The other account signs in: it has the mail it started with, and none of that.
    elsewhere = true;
    // The other account has no notes folder: notes are the demo user's.
    const theirFolders = before.filter((name) => name !== "IA");
    expect(await names(other)).toEqual(theirFolders);
    // The sample messages, without the invitations the demo user's calendar adds, and with the one the demo user deleted.
    const theirs = buildEmails().filter((email) => email.mailboxIds[MAILBOX.inbox]).length;
    expect(theirs).toBeLessThan(total);
    expect(await inInbox(other)).toBe(theirs);
    expect((await client.call("Email/get", { accountId: other, ids: [victim.id], properties: ["id"] })).notFound).toEqual([]);
    const identities = (await client.call("Identity/get", { accountId: other })).list;
    expect(identities.map((identity) => [identity.email, identity.textSignature])).toEqual([[OTHER_ACCOUNT.username, ""]]);
    // The demo user's blob is refused to the other account, under either account's address, and so is its own blob under the demo user's.
    expect((await server.handle(`/jmap/download/${other}/${upload.blobId}/x`))?.status).toBe(404);
    expect((await server.handle(`/jmap/download/${accountId}/${upload.blobId}/x`))?.status).toBe(404);
    const uploaded = await server.handle(`/jmap/upload/${other}/`, { method: "POST", headers: { "X-RustPost-Request": "1", "Content-Type": "text/plain" }, body: new Blob(["theirs"]) });
    expect(uploaded?.status).toBe(201);
    const theirUpload = (await uploaded!.json()) as { blobId: string };
    expect((await server.handle(`/jmap/download/${other}/${theirUpload.blobId}/x`))?.status).toBe(200);
    expect((await server.handle(`/jmap/download/${accountId}/${theirUpload.blobId}/x`))?.status).toBe(404);
    // The test's own view follows the session too.
    expect(server.mailboxes.map((mailbox) => mailbox.name)).toEqual(theirFolders);

    // It changes its own mail: a folder, and a message sent to itself and to the demo user.
    await client.call("Mailbox/set", { accountId: other, create: { k1: { name: "Trabajo", parentId: null } } });
    const batch = client.batch();
    batch.call("Email/set", {
      accountId: other,
      create: {
        d1: {
          mailboxIds: { [MAILBOX.drafts]: true },
          from: [{ name: null, email: OTHER_ACCOUNT.username }],
          to: [{ name: null, email: OTHER_ACCOUNT.username }, { name: null, email: "demo@rustpost.test" }],
          subject: "From work",
          textBody: [{ partId: "t", type: "text/plain" }],
          bodyValues: { t: { value: "x" } },
        },
      },
    });
    const sent = batch.call("EmailSubmission/set", { accountId: other, create: { s1: { identityId: identities[0]!.id, emailId: "#d1" } } });
    expect((await batch.send()).get(sent).created?.s1).toBeDefined();
    expect(await inInbox(other)).toBe(theirs + 1);
    expect(server.submissions).toHaveLength(1);

    // The demo user is back: its own changes are there, the other account's are not, and the message arrived once.
    elsewhere = false;
    const mine = await names(accountId);
    expect(mine).toEqual(expect.arrayContaining(["Facturas", "Proyectos"]));
    expect(mine).not.toContain("Trabajo");
    expect(await inInbox(accountId)).toBe(total - 1 + 1);
    expect(server.emails.filter((email) => email.subject === "From work").map((email) => Object.keys(email.mailboxIds))).toEqual([[MAILBOX.inbox]]);
    expect((await client.call("Email/get", { accountId, ids: [victim.id], properties: ["id"] })).notFound).toEqual([victim.id]);
    expect(server.submissions).toHaveLength(0);
    expect(server.identities.find((identity) => identity.id === "I1")?.textSignature).toBe("Mine");
    expect((await server.handle(`/jmap/download/${accountId}/${upload.blobId}/x`))?.status).toBe(200);
    expect((await server.handle(`/jmap/download/${other}/${upload.blobId}/x`))?.status).toBe(404);
    expect((await server.handle(`/jmap/download/${accountId}/${theirUpload.blobId}/x`))?.status).toBe(404);
  });

  it("gives the other account the bytes of an uploaded attachment, under an id of its own, and keeps shared samples and own copies working", async () => {
    let elsewhere = false;
    const { client, server } = mockClient({ signedInElsewhere: () => elsewhere });
    const other = OTHER_ACCOUNT.accountId;
    const upload = await client.upload(new Blob(["%PDF-1.4 demo"], { type: "application/pdf" }), "application/pdf");
    const batch = client.batch();
    batch.call("Email/set", {
      accountId,
      create: {
        d1: {
          mailboxIds: { [MAILBOX.drafts]: true },
          from: [{ name: null, email: "demo@rustpost.test" }],
          to: [{ name: null, email: OTHER_ACCOUNT.username }, { name: null, email: "demo@rustpost.test" }],
          subject: "With a file",
          textBody: [{ partId: "t", type: "text/plain" }],
          bodyValues: { t: { value: "x" } },
          attachments: [
            { blobId: upload.blobId, name: "a.pdf", type: "application/pdf", disposition: "attachment" },
            { blobId: "Bx1a7f", name: "sample.pdf", type: "application/pdf", disposition: "attachment" },
          ],
        },
      },
    });
    batch.call("EmailSubmission/set", { accountId, create: { s1: { identityId: "I1", emailId: "#d1" } } });
    await batch.send();
    const bytes = async (account: string, blobId: string) => {
      const answer = await server.handle(`/jmap/download/${account}/${blobId}/x`);
      return answer?.status === 200 ? await answer.text() : answer?.status;
    };
    const arrived = () => server.emails.find((email) => email.subject === "With a file" && email.mailboxIds[MAILBOX.inbox])!;

    // The demo user's own copy names the blob it already holds.
    const own = arrived().attachments.map((part) => part.blobId);
    expect(own).toEqual([upload.blobId, "Bx1a7f"]);
    expect(await bytes(accountId, upload.blobId)).toBe("%PDF-1.4 demo");

    // The recipient reads the bytes as itself, from a blob of its own; the shared sample keeps its id.
    elsewhere = true;
    const [copied, sample] = arrived().attachments.map((part) => part.blobId);
    expect(copied).not.toBe(upload.blobId);
    expect(sample).toBe("Bx1a7f");
    expect(await bytes(other, copied!)).toBe("%PDF-1.4 demo");
    expect(await bytes(other, sample!)).toBe("sample Factura-2026-0117.pdf");
    // The sender's blob is still not the recipient's.
    expect(await bytes(other, upload.blobId)).toBe(404);

    // The copy is the recipient's alone, and the sender keeps its own.
    elsewhere = false;
    expect(await bytes(accountId, copied!)).toBe(404);
    expect(await bytes(accountId, upload.blobId)).toBe("%PDF-1.4 demo");
  });

  it("says which account stores which bytes, for the dev server to serve downloads under that account", async () => {
    const stored: [string, string, string][] = [];
    const { client } = mockClient({ onBlobStored: (account, blob) => stored.push([account, blob.id, new TextDecoder().decode(blob.data)]) });
    const upload = await client.upload(new Blob(["%PDF-1.4 demo"], { type: "application/pdf" }), "application/pdf");
    expect(stored).toEqual([[accountId, upload.blobId, "%PDF-1.4 demo"]]);
    const batch = client.batch();
    batch.call("Email/set", {
      accountId,
      create: {
        d1: {
          mailboxIds: { [MAILBOX.drafts]: true },
          from: [{ name: null, email: "demo@rustpost.test" }],
          to: [{ name: null, email: OTHER_ACCOUNT.username }, { name: null, email: "demo@rustpost.test" }],
          subject: "With a file",
          textBody: [{ partId: "t", type: "text/plain" }],
          bodyValues: { t: { value: "x" } },
          attachments: [{ blobId: upload.blobId, name: "a.pdf", type: "application/pdf", disposition: "attachment" }],
        },
      },
    });
    batch.call("EmailSubmission/set", { accountId, create: { s1: { identityId: "I1", emailId: "#d1" } } });
    await batch.send();
    // The copy delivered to the other account, under its id and that account; the demo user's own copy needs nothing new.
    expect(stored).toHaveLength(2);
    const [owner, copied, bytes] = stored[1]!;
    expect([owner, bytes]).toEqual([OTHER_ACCOUNT.accountId, "%PDF-1.4 demo"]);
    expect(copied).not.toBe(upload.blobId);
  });

  it("delivers a queued message to the account it was sent to, whoever holds the session when it arrives", async () => {
    vi.useFakeTimers();
    try {
      let elsewhere = false;
      const { client, server } = mockClient({ deliveryDelayMs: 1500, signedInElsewhere: () => elsewhere });
      const batch = client.batch();
      batch.call("Email/set", {
        accountId,
        create: { d1: { mailboxIds: { [MAILBOX.drafts]: true }, from: [{ name: null, email: "demo@rustpost.test" }], to: [{ name: null, email: "demo@rustpost.test" }], subject: "Queued", textBody: [{ partId: "t", type: "text/plain" }], bodyValues: { t: { value: "x" } } } },
      });
      batch.call("EmailSubmission/set", { accountId, create: { s1: { identityId: "I1", emailId: "#d1" } } });
      await batch.send();
      const inInbox = () => server.emails.some((email) => email.subject === "Queued" && email.mailboxIds[MAILBOX.inbox]);
      // The other account holds the session when the message arrives.
      elsewhere = true;
      vi.advanceTimersByTime(1500);
      expect(inInbox()).toBe(false);
      elsewhere = false;
      expect(inInbox()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("mock server: spam preferences", () => {
  const send = (server: MockServer, method: string, body?: unknown, headers: Record<string, string> = { "Content-Type": "application/json", "X-RustPost-Request": "1" }) =>
    server.handle("/api/spam/preferences", { method, headers, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });

  it("answers the defaults, saves both fields and reads them back", async () => {
    const { server } = mockClient();
    const first = (await (await send(server, "GET"))!.json()) as { accountId: string };
    // Answers name the account they belong to (web-api.md "Spam preferences").
    expect(first).toEqual({ sensitivity: "normal", quarantine: true, accountId: expect.any(String) });
    // A PUT may carry it back; another account's is refused, as on the
    // server, and changes nothing.
    const refused = await send(server, "PUT", { sensitivity: "low", quarantine: true, accountId: "someone-else" });
    expect(refused!.status).toBe(409);
    expect(await refused!.json()).toMatchObject({ code: "preferences.account_changed" });
    const saved = await send(server, "PUT", { sensitivity: "high", quarantine: false, accountId: first.accountId });
    expect(saved!.status).toBe(200);
    expect(await saved!.json()).toEqual({ sensitivity: "high", quarantine: false, accountId: first.accountId });
    expect(await (await send(server, "GET"))!.json()).toEqual({ sensitivity: "high", quarantine: false, accountId: first.accountId });
  });

  it("refuses unknown values and fields, a body that is not JSON, and a PUT without the CSRF header", async () => {
    const { server } = mockClient();
    for (const body of [{ sensitivity: "paranoid" }, { quarantine: "no" }, { sensitivity: "low", quarantine: true, threshold: 3 }, [], "{"]) {
      const answer = (await send(server, "PUT", body))!;
      expect(answer.status, JSON.stringify(body)).toBe(400);
      expect(await answer.json()).toMatchObject({ code: "request.invalid" });
    }
    expect((await send(server, "PUT", { sensitivity: "low" }, { "Content-Type": "application/json" }))!.status).toBe(403);
    expect(server.spamPreferences).toEqual({ sensitivity: "normal", quarantine: true });
  });
});
