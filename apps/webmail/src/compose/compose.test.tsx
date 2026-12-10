import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAILBOX } from "../test/mockClient.ts";
import { jmapCalls, renderApp } from "../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

const composer = () => document.querySelector<HTMLElement>("[data-composer]")!;
const editorOf = (root: HTMLElement) => (within(root).getByRole("textbox", { name: "Message body" }) as HTMLElement & { editor: Editor }).editor;

async function openNew(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole("listbox", { name: /Messages in Inbox/ });
  await user.click(screen.getByRole("button", { name: "New message" }));
  await waitFor(() => expect(composer()).toBeTruthy());
  return composer();
}

describe("composer", () => {
  it("validates recipients, turns typed text into chips and inserts the signature", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    const root = await openNew(user);
    expect(within(root).getByRole("textbox", { name: "Message body" })).toHaveTextContent("RustPost demo · demo@rustpost.test");
    await user.click(within(root).getByRole("button", { name: "Send" }));
    expect(await within(root).findByText("Add at least one recipient.")).toBeInTheDocument();

    const to = within(root).getByRole("combobox", { name: "To" });
    await user.type(to, "ana@example.org, not an address;");
    expect(within(root).getByRole("button", { name: "ana@example.org" })).toBeInTheDocument();
    const invalid = within(root).getByRole("button", { name: "not an address, not a valid address" });
    expect(invalid).toHaveAttribute("aria-invalid", "true");
    await user.click(within(root).getByRole("button", { name: "Send" }));
    expect(await within(root).findByText("Some addresses are not valid. Correct or remove the ones in red.")).toBeInTheDocument();
  });

  it("suggests addresses seen in loaded mail", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    const root = await openNew(user);
    await user.type(within(root).getByRole("combobox", { name: "To" }), "lucí");
    const suggestion = await waitFor(() => {
      const found = screen.getAllByRole("option", { name: /Lucía Fernández/ }).find((option) => option.closest(".MuiAutocomplete-popper"));
      expect(found).toBeTruthy();
      return found!;
    });
    expect(suggestion).toHaveClass("Mui-focused");
    await user.keyboard("{Enter}");
    expect(within(root).getByRole("button", { name: "Lucía Fernández <lucia.fernandez@acme-iberia.es>" })).toBeInTheDocument();
  });

  it("sends to the demo user in one request and the message arrives in the inbox", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const root = await openNew(user);
    await user.type(within(root).getByRole("combobox", { name: "To" }), "demo@rustpost.test{Enter}");
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Hello from the test");
    act(() => {
      editorOf(root).commands.setContent("<p>Hi <strong>me</strong></p>");
      editorOf(root).commands.focus();
    });
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(await screen.findByText("Message sent")).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector("[data-composer]")).toBeNull());

    const request = server.requests.find((candidate) => candidate.methodCalls.some(([name]) => name === "EmailSubmission/set"))!;
    expect(request.using).toContain("urn:ietf:params:jmap:submission");
    expect(request.methodCalls.map(([name]) => name)).toEqual(["Email/set", "EmailSubmission/set"]);
    expect(request.methodCalls[1]![1].onSuccessUpdateEmail).toEqual({
      "#s1": { [`mailboxIds/${MAILBOX.drafts}`]: null, [`mailboxIds/${MAILBOX.sent}`]: true, "keywords/$draft": null },
    });
    const arrived = await screen.findByRole("option", { name: /Hello from the test/ });
    expect(arrived).toBeInTheDocument();
    const sent = server.emails.find((email) => email.subject === "Hello from the test" && email.mailboxIds[MAILBOX.sent])!;
    expect(sent.bodyValues[sent.htmlBody[0]!.partId!]!.value).toContain("<strong>me</strong>");
    expect(sent.bodyValues[sent.textBody[0]!.partId!]!.value).toContain("Hi me");
  });

  it("saves the draft with Ctrl+S as create plus destroy of the previous version", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const root = await openNew(user);
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Draft one");
    await user.keyboard("{Control>}s{/Control}");
    expect(await within(root).findByText(/Draft saved at/)).toBeInTheDocument();
    const first = server.emails.find((email) => email.subject === "Draft one")!;
    expect(first.mailboxIds).toEqual({ [MAILBOX.drafts]: true });
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "!");
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(server.emails.some((email) => email.subject === "Draft one!")).toBe(true));
    const save = jmapCalls(server).filter(([name, args]) => name === "Email/set" && args.create).at(-1)!;
    expect(save[1].destroy).toEqual([first.id]);
    expect(server.emails.some((email) => email.id === first.id)).toBe(false);
  });

  it("shows the translated SetError when the account may not send", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true, server: { canSend: false } });
    const root = await openNew(user);
    await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "x");
    await user.click(within(root).getByRole("button", { name: "Send" }));
    expect(await within(root).findByText("Your account is not allowed to send mail. Contact your administrator.")).toBeInTheDocument();
  });

  it("asks before sending without a subject", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    const root = await openNew(user);
    await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
    await user.click(within(root).getByRole("button", { name: "Send" }));
    const dialog = await screen.findByRole("dialog", { name: "Send without a subject?" });
    await user.click(within(dialog).getByRole("button", { name: "Send anyway" }));
    expect(await screen.findByText("Message sent")).toBeInTheDocument();
  });

  it("replies with Re:, threading headers and a sanitized quote; reply all skips own addresses", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(screen.getByRole("option", { name: /Revisión del contrato/ }));
    await screen.findByRole("heading", { name: "Revisión del contrato de hosting 2027" });
    await user.keyboard("a");
    await waitFor(() => expect(composer()).toBeTruthy());
    const root = composer();
    expect(within(root).getByRole("textbox", { name: "Subject" })).toHaveValue("Re: Revisión del contrato de hosting 2027");
    expect(within(root).getByRole("button", { name: "Lucía Fernández <lucia.fernandez@acme-iberia.es>" })).toBeInTheDocument();
    expect(within(root).getByRole("button", { name: "Ana López <ana.lopez@acme-iberia.es>" })).toBeInTheDocument();
    expect(within(root).queryByRole("button", { name: /demo@rustpost\.test/ })).not.toBeInTheDocument();
    const body = within(root).getByRole("textbox", { name: "Message body" });
    expect(body.querySelector("blockquote")).toHaveTextContent("Te adjunto la factura de noviembre");
    expect(body).toHaveTextContent(/Lucía Fernández wrote:/);

    await user.click(within(root).getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Message sent")).toBeInTheDocument();
    const original = server.emails.find((email) => email.subject === "Revisión del contrato de hosting 2027" && email.mailboxIds[MAILBOX.inbox])!;
    const create = jmapCalls(server).filter(([name, args]) => name === "Email/set" && args.create).at(-1)![1].create as Record<string, Record<string, unknown>>;
    expect(create.d1).toMatchObject({ inReplyTo: original.messageId, references: original.messageId });
    await waitFor(() => expect(server.emails.find((email) => email.id === original.id)?.keywords.$answered).toBe(true));
  });

  it("forwards with Fwd: and carries the original attachments by downloading and uploading them", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(screen.getByRole("option", { name: /Q3 report/ }));
    await screen.findByRole("heading", { name: "Q3 report: numbers for the board" });
    await user.keyboard("f");
    await waitFor(() => expect(composer()).toBeTruthy());
    const root = composer();
    expect(within(root).getByRole("textbox", { name: "Subject" })).toHaveValue("Fwd: Q3 report: numbers for the board");
    expect(within(root).getByRole("textbox", { name: "Message body" })).toHaveTextContent("---------- Forwarded message ----------");
    const list = within(root).getByRole("list", { name: "Attachments" });
    await waitFor(() => expect(within(list).getAllByRole("listitem").map((item) => item.getAttribute("aria-label"))).toEqual([expect.stringMatching(/^Q3-report\.pdf, \d/), expect.stringMatching(/^traffic-chart\.png, \d/)]));
    await user.type(within(root).getByRole("combobox", { name: "To" }), "kenji@wrenhollow.example{Enter}");
    await user.click(within(root).getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Message sent")).toBeInTheDocument();
    const create = jmapCalls(server).filter(([name, args]) => name === "Email/set" && args.create).at(-1)![1].create as Record<string, { attachments: { blobId: string; name: string }[] }>;
    expect(create.d1!.attachments.map((part) => part.name)).toEqual(["Q3-report.pdf", "traffic-chart.png"]);
    for (const part of create.d1!.attachments) expect(server.blob(part.blobId)).toBeTruthy();
  });

  it("forwards inline images under new Content-IDs that the HTML and the parts share", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(screen.getByRole("option", { name: /LA-20931/ }));
    await screen.findByRole("heading", { name: /LA-20931/ });
    await user.keyboard("f");
    await waitFor(() => expect(composer()).toBeTruthy());
    const root = composer();
    const body = within(root).getByRole("textbox", { name: "Message body" });
    await waitFor(() => expect(body.querySelectorAll("img[data-cid]")).toHaveLength(2));
    await user.type(within(root).getByRole("combobox", { name: "To" }), "kenji@wrenhollow.example{Enter}");
    await user.click(within(root).getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Message sent")).toBeInTheDocument();
    const create = jmapCalls(server).filter(([name, args]) => name === "Email/set" && args.create).at(-1)![1].create as Record<string, { attachments: { cid?: string }[]; bodyValues: Record<string, { value: string }> }>;
    const cids = create.d1!.attachments.map((part) => part.cid);
    expect(cids).toEqual([expect.stringMatching(/@rustpost$/), expect.stringMatching(/@rustpost$/)]);
    const html = Object.values(create.d1!.bodyValues).map((body) => body.value).join("");
    for (const cid of cids) expect(html).toContain(`src="cid:${cid}"`);
    expect(html).not.toMatch(/cid:[^"]*libreria-atlantida/i);
  });

  it("swaps the signature when the From address changes", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    const root = await openNew(user);
    const body = within(root).getByRole("textbox", { name: "Message body" });
    expect(body.querySelector("[data-signature]")).toHaveTextContent("Demo User");
    await user.click(within(root).getByRole("combobox", { name: "From" }));
    await user.click(await screen.findByRole("option", { name: /RustPost Support/ }));
    await waitFor(() => expect(body.querySelector("[data-signature]")).toBeNull());
  });

  it("discards with confirmation", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const root = await openNew(user);
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Never mind");
    await user.keyboard("{Control>}s{/Control}");
    await within(root).findByText(/Draft saved at/);
    await user.click(within(root).getByRole("button", { name: "Discard draft" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Discard this draft?" })).getByRole("button", { name: "Discard" }));
    expect(await screen.findByText("Draft discarded")).toBeInTheDocument();
    expect(server.emails.some((email) => email.subject === "Never mind")).toBe(false);
  });

  it("is translated into Spanish", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true, locale: "es" });
    await screen.findByRole("listbox", { name: /Mensajes en Bandeja de entrada/ });
    await user.click(screen.getByRole("button", { name: "Nuevo mensaje" }));
    await waitFor(() => expect(composer()).toBeTruthy());
    const root = composer();
    expect(within(root).getByRole("combobox", { name: "Para" })).toBeInTheDocument();
    expect(within(root).getByRole("textbox", { name: "Asunto" })).toBeInTheDocument();
    expect(within(root).getByRole("button", { name: "Enviar" })).toBeInTheDocument();
    expect(within(root).getByRole("toolbar", { name: "Formato" })).toBeInTheDocument();
  });
});
