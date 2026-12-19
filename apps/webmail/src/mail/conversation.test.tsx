import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_ID } from "../mock/data.ts";
import { MAILBOX, mockClient } from "../test/mockClient.ts";
import { renderApp } from "../test/renderApp.tsx";
import { MailStore } from "./store.ts";
import { threadRows } from "./threads.ts";
import { header } from "../test/shell.ts";

afterEach(() => vi.unstubAllGlobals());

describe("conversation view", () => {
  it("is off by default and harmless with one email per thread", async () => {
    const rows = threadRows(["a", "b"], { a: { threadId: "Ta" }, b: { threadId: "Tb" } }, true);
    expect(rows.ids).toEqual(["a", "b"]);
    expect(rows.size("a")).toBe(1);
    renderApp({ signedIn: true });
    const list = await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    expect(JSON.parse(localStorage.getItem("rustpost.settings") ?? "{}").conversationView).toBeUndefined();
    expect(within(list).getAllByRole("option").length).toBeGreaterThan(20);
  });

  it("groups by threadId when the server has real threads and shows the thread together", async () => {
    const user = userEvent.setup();
    localStorage.setItem("rustpost.settings", JSON.stringify({ conversationView: true }));
    const { server } = renderApp({ signedIn: true });
    server.mutateEmails((emails) => emails.map((email) => (email.subject?.includes("Planning the offsite") ? { ...email, threadId: "Toffsite" } : email)));
    const list = await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    const row = await within(list).findByRole("option", { name: /3 messages/ });
    expect(within(list).getAllByRole("option", { name: /Planning the offsite/ })).toHaveLength(1);
    await user.click(row);
    const article = await screen.findByRole("article");
    // The thread also holds the reply in Sent: the pane shows all four, oldest first.
    await waitFor(() => expect(within(article).getByText("4 messages")).toBeInTheDocument());
    // Older messages are folded; the selected one is open.
    expect(within(article).getAllByRole("button", { name: /^Show message from/ })).toHaveLength(3);

    // After a visit to another module it is still together, with what arrived meanwhile.
    const go = (name: string) => user.click(within(screen.getByRole("navigation", { name: "Apps" })).getByRole("button", { name }));
    await go("Calendar");
    await screen.findByRole("grid", { name: /Week/ });
    server.mutateEmails((emails) => [...emails, { ...emails.find((email) => email.threadId === "Toffsite")!, id: "Enew", mailboxIds: { [MAILBOX.archive]: true } }]);
    await go("Mail");
    await waitFor(() => expect(screen.getByText("5 messages")).toBeInTheDocument());

    // Commands act on every message of the row.
    await user.keyboard("e");
    expect(await screen.findByText("3 messages archived")).toBeInTheDocument();
  });

  it("does not remember what was asked before the threads were forgotten", async () => {
    const { client, server } = mockClient();
    const store = new MailStore(client, ACCOUNT_ID);
    const threadId = server.emails[0]!.threadId;
    const loading = store.loadThread(threadId);
    store.forgetThreads();
    await loading;
    expect(store.getState().threads).toEqual({});
    await store.loadThread(threadId);
    expect(store.getState().threads[threadId]).toContain(server.emails[0]!.id);
  });

  it("asks for the addresses to send from again when there were none", async () => {
    const { client } = mockClient();
    const call = vi.spyOn(client, "call").mockResolvedValueOnce({ list: [] } as never);
    const store = new MailStore(client, ACCOUNT_ID);
    expect(await store.loadIdentities()).toEqual([]);
    expect((await store.loadIdentities()).length).toBeGreaterThan(0);
    await store.loadIdentities();
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("can be turned on in settings", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(header().getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("button", { name: "Layout" }));
    await user.click(await within(dialog).findByRole("switch", { name: "Conversation view" }));
    expect(JSON.parse(localStorage.getItem("rustpost.settings") ?? "{}").conversationView).toBe(true);
  });

  it("edits a signature with Identity/set", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(header().getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("button", { name: "Name and signature" }));
    const editor = (await within(dialog).findByRole("textbox", { name: "Signature for demo@rustpost.test" })) as HTMLElement & {
      editor: { commands: { setContent: (html: string) => void } };
    };
    editor.editor.commands.setContent("<p><em>Saludos</em>, Demo</p>");
    await user.click(within(dialog).getByRole("button", { name: "Save signature" }));
    expect(await within(dialog).findByText("Signature saved")).toBeInTheDocument();
    const identity = server.identities.find((candidate) => candidate.id === "I1")!;
    expect(identity.htmlSignature).toBe("<p><em>Saludos</em>, Demo</p>");
    expect(identity.textSignature).toBe("Saludos, Demo");
  });

  it("changes the sender name of each address with Identity/set", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(header().getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("button", { name: "Name and signature" }));
    const field = await within(dialog).findByRole("textbox", { name: "Name for demo@rustpost.test" });
    expect(field).toHaveValue("Demo User");
    const save = within(dialog).getByRole("button", { name: "Save name" });
    expect(save).toBeDisabled();

    await user.clear(field);
    await user.type(field, "  Demo Ramírez  ");
    await user.click(save);
    expect(await within(dialog).findByText("Name saved")).toBeInTheDocument();
    expect(server.identities.find((candidate) => candidate.id === "I1")!.name).toBe("Demo Ramírez");
    expect(field).toHaveValue("Demo Ramírez");
    expect(within(dialog).getByRole("combobox")).toHaveTextContent("Demo Ramírez <demo@rustpost.test>");

    // An empty name sends with the address alone.
    await user.clear(field);
    await user.click(save);
    expect(await within(dialog).findByText("Name saved")).toBeInTheDocument();
    expect(server.identities.find((candidate) => candidate.id === "I1")!.name).toBe("");
  });

  it("keeps both a sender name and a signature saved at the same time", async () => {
    const user = userEvent.setup();
    const { server, fetchMock } = renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    // Hold every Identity/set until released, so the two saves overlap.
    const held: (() => void)[] = [];
    const handle = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(init?.body ?? "").includes("Identity/set")) await new Promise<void>((release) => held.push(release));
      return handle(input, init);
    });
    await user.click(header().getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("button", { name: "Name and signature" }));
    const field = await within(dialog).findByRole("textbox", { name: "Name for demo@rustpost.test" });
    await user.clear(field);
    await user.type(field, "Demo Ramírez");
    await user.click(within(dialog).getByRole("button", { name: "Save name" }));
    const editor = within(dialog).getByRole("textbox", { name: "Signature for demo@rustpost.test" }) as HTMLElement & {
      editor: { commands: { setContent: (html: string) => void } };
    };
    editor.editor.commands.setContent("<p>Saludos</p>");
    await user.click(within(dialog).getByRole("button", { name: "Save signature" }));
    await waitFor(() => expect(held).toHaveLength(2));

    // The name's answer comes first, the signature's last.
    held[0]!();
    expect(await within(dialog).findByText("Name saved")).toBeInTheDocument();
    held[1]!();
    expect(await within(dialog).findByText("Signature saved")).toBeInTheDocument();
    expect(within(dialog).getByRole("combobox")).toHaveTextContent("Demo Ramírez <demo@rustpost.test>");
    expect(server.identities.find((candidate) => candidate.id === "I1")).toMatchObject({ name: "Demo Ramírez", htmlSignature: "<p>Saludos</p>" });
  });

  it("refuses a sender name longer than the server allows", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(header().getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("button", { name: "Name and signature" }));
    const field = await within(dialog).findByRole("textbox", { name: "Name for demo@rustpost.test" });
    await user.clear(field);
    await user.click(field);
    await user.paste("x".repeat(257));
    expect(within(dialog).getByText("Use at most 256 characters.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Save name" })).toBeDisabled();
    expect(server.identities.find((candidate) => candidate.id === "I1")!.name).toBe("Demo User");
  });
});
