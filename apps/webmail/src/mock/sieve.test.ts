import { MethodError, RUSTPOST_SIEVE_CAPABILITY, SIEVE_CAPABILITY, VACATION_CAPABILITY, accountCapability, type RustPostSieveCapability } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { mockClient } from "../test/mockClient.ts";
import { ACCOUNT_ID } from "./data.ts";
import { checkSieve } from "./sieve.ts";

const accountId = ACCOUNT_ID;

async function upload(client: ReturnType<typeof mockClient>["client"], text: string) {
  return (await client.upload(new Blob([text]), "application/sieve")).blobId;
}

describe("sieve mock", () => {
  it("announces the capabilities and the policy of the own account", async () => {
    const { client } = mockClient({ sieve: { redirect: "local", suspended: "Loop" } });
    const session = await client.session();
    expect(session.capabilities).toHaveProperty(SIEVE_CAPABILITY);
    expect(session.primaryAccounts[VACATION_CAPABILITY]).toBe(ACCOUNT_ID);
    expect(accountCapability<RustPostSieveCapability>(session, RUSTPOST_SIEVE_CAPABILITY)).toMatchObject({ redirect: "local", suspended: true, suspendReason: "Loop" });
    const off = await mockClient({ sieve: { filters: false } }).client.session();
    expect(accountCapability(off, SIEVE_CAPABILITY)).toBeUndefined();
  });

  it("gets scripts with H blob ids, gates the extra properties and serves the content", async () => {
    const { client, server } = mockClient();
    const { list, state } = await client.call("SieveScript/get", { accountId, ids: null });
    expect(list.map((script) => [script.name, script.isActive, script.isGenerated])).toEqual([
      ["rustpost-rules", true, true],
      ["old-vacation", false, false],
    ]);
    expect(list[0]!.blobId).toMatch(/^H\d+-\d+$/);
    expect(state).toEqual(expect.any(String));
    const response = await server.handle(`/jmap/download/${accountId}/${list[0]!.blobId}/rules.sieve?type=application/sieve`);
    expect(await response!.text()).toMatch(/^# rustpost-rules v1 sha256=/);
    // Without the RustPost capability the extra properties are refused.
    const batch = await server.handle("/jmap/api", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-RustPost-Request": "1" },
      body: JSON.stringify({ using: ["urn:ietf:params:jmap:core", SIEVE_CAPABILITY], methodCalls: [["SieveScript/get", { accountId, properties: ["id", "errorCount"] }, "c0"]] }),
    });
    expect((await batch!.json()).methodResponses[0][1].type).toBe("invalidArguments");
  });

  it("refuses bad scripts with diagnostics, names, quota and the active one", async () => {
    const { client } = mockClient();
    const bad = await upload(client, 'require ["fileinto"];\nif true {\n    filein "x";\n}\n');
    const created = await client.call("SieveScript/set", { accountId, create: { s1: { name: "bad", blobId: bad } } });
    expect(created.notCreated!.s1).toMatchObject({ type: "invalidSieve", description: 'line 3, column 5: unknown command "filein"', rustpostDiagnostics: [{ line: 3, column: 5, code: "unknown_command" }] });
    const good = await upload(client, "keep;\n");
    const clash = await client.call("SieveScript/set", { accountId, create: { s1: { name: "rustpost-rules", blobId: good } } });
    expect(clash.notCreated!.s1).toMatchObject({ type: "alreadyExists", existingId: expect.stringMatching(/^F/) });
    const { list } = await client.call("SieveScript/get", { accountId, ids: null });
    const active = list.find((script) => script.isActive)!;
    const destroy = await client.call("SieveScript/set", { accountId, destroy: [active.id] });
    expect(destroy.notDestroyed![active.id]!.type).toBe("sieveIsActive");
    const notUtf8 = (await client.upload(new Blob([new Uint8Array([0xff, 0xfe])]), "application/sieve")).blobId;
    const invalid = await client.call("SieveScript/set", { accountId, create: { s1: { blobId: notUtf8 } } });
    expect(invalid.notCreated!.s1).toMatchObject({ type: "invalidProperties", properties: ["blobId"] });
  });

  it("activates a created script by creation id, deactivating the previous one, with ifInState", async () => {
    const { client } = mockClient();
    const { state, list } = await client.call("SieveScript/get", { accountId, ids: null });
    const previous = list.find((script) => script.isActive)!;
    const blobId = await upload(client, 'require ["fileinto"];\nfileinto "Receipts";\n');
    const response = await client.call("SieveScript/set", { accountId, ifInState: state, create: { s1: { name: "mine", blobId } }, onSuccessActivateScript: "#s1" });
    expect(response.created!.s1).toMatchObject({ isActive: true });
    expect(response.updated![previous.id]).toEqual({ isActive: false });
    await expect(client.call("SieveScript/set", { accountId, ifInState: state, destroy: [previous.id] })).rejects.toMatchObject({ type: "stateMismatch" });
  });

  it("validates with warnings and checks the run restrictions", async () => {
    const { client } = mockClient();
    const blobId = await upload(client, 'require ["fileinto"];\nfileinto "Nowhere";\n');
    const validated = await client.call("SieveScript/validate", { accountId, blobId });
    expect(validated.error).toBeNull();
    expect(validated.rustpostWarnings).toEqual([expect.objectContaining({ code: "unknown_mailbox", line: 2 })]);
    const run = await client.call("SieveRun/set", { accountId, create: { r1: { mailboxId: "Mi1n8x", name: "x", script: 'redirect "a@b.example";\n' } } });
    expect(run.notCreated!.r1).toMatchObject({ type: "invalidSieve", rustpostDiagnostics: [{ code: "not_allowed_in_run" }] });
    const ok = await client.call("SieveRun/set", { accountId, create: { r1: { mailboxId: "Mi1n8x", name: "x", script: "keep;\n" } } });
    expect(ok.created!.r1).toMatchObject({ state: "queued", total: expect.any(Number) });
    const second = await client.call("SieveRun/set", { accountId, create: { r2: { mailboxId: "Mi1n8x", name: "y", script: "keep;\n" } } });
    expect(second.notCreated!.r2!.type).toBe("overQuota");
    const cancelled = await client.call("SieveRun/set", { accountId, destroy: [ok.created!.r1!.id] });
    expect(cancelled.destroyed).toEqual([ok.created!.r1!.id]);
    const { list } = await client.call("SieveRun/get", { accountId, ids: null });
    expect(list[0]!.state).toBe("cancelled");
  });

  it("keeps the vacation rules of RFC 8621 §8 and refuses writes while suspended", async () => {
    const { client } = mockClient();
    const bad = await client.call("VacationResponse/set", { accountId, update: { singleton: { isEnabled: true, fromDate: "2027-01-04T00:00:00Z", toDate: "2026-12-20T00:00:00Z" } } });
    expect(bad.notUpdated!.singleton).toMatchObject({ type: "invalidProperties", properties: ["toDate"] });
    const html = await client.call("VacationResponse/set", { accountId, update: { singleton: { htmlBody: "<p>x</p>" } } });
    expect(html.notUpdated!.singleton!.properties).toEqual(["htmlBody"]);
    const created = await client.call("VacationResponse/set", { accountId, create: { x: {} } });
    expect(created.notCreated!.x!.type).toBe("forbidden");
    const paused = mockClient({ sieve: { suspended: "Loop" } }).client;
    const refused = await paused.call("VacationResponse/set", { accountId, update: { singleton: { isEnabled: true } } });
    expect(refused.notUpdated!.singleton).toMatchObject({ type: "forbidden", description: "Loop" });
  });

  it("answers header:List-Id:asText and refuses other header forms", async () => {
    const { client, server } = mockClient();
    const newsletter = server.emails.find((email) => email.from?.[0]?.email === "newsletter@rustweekly.example")!;
    const { list } = await client.call("Email/get", { accountId, ids: [newsletter.id], properties: ["id", "header:List-Id:asText"] });
    expect(list[0]).toEqual({ id: newsletter.id, "header:List-Id:asText": "The Rust Weekly <weekly.rustweekly.example>" });
    await expect(client.call("Email/get", { accountId, ids: [newsletter.id], properties: ["header:X-Foo:asText" as never] })).rejects.toBeInstanceOf(MethodError);
  });

  it("finds the usual mistakes with line and column", () => {
    expect(checkSieve('if header :contains "subject" "x" {\n  keep;\n').errors).toEqual([expect.objectContaining({ code: "syntax", line: 1, column: 35 })]);
    expect(checkSieve('fileinto "x";').errors).toEqual([expect.objectContaining({ code: "missing_require", line: 1, column: 1 })]);
    expect(checkSieve('keep;\n"unterminated').errors).toEqual([expect.objectContaining({ code: "unterminated_string", line: 2, column: 1 })]);
    expect(checkSieve("/* never closed").errors[0]!.code).toBe("unterminated_comment");
    expect(checkSieve('if bogus { keep; }').errors[0]).toMatchObject({ code: "unknown_test", column: 4 });
    expect(checkSieve('require ["vacation"];\r\nvacation :days 7 text:\r\nAway.\r\n.\r\n;\r\n').errors).toEqual([]);
  });
});
