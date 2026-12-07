import { MethodError } from "@rustpost/jmap-client";
import { describe, expect, it, vi } from "vitest";
import { OTHER_ACCOUNT } from "./credentials.ts";
import { ACCOUNT_ID } from "./data.ts";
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
