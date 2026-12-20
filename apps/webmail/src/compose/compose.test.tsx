import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { JmapClient } from "@rustpost/jmap-client";
import type { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { deferred } from "../test/deferred.ts";
import { MAILBOX } from "../test/mockClient.ts";
import { ACCOUNT_ID, identities } from "../mock/data.ts";
import { announceIdentity } from "../shell/identityEvents.ts";
import { AUTOSAVE_MS } from "./draft.ts";
import { jmapCalls, renderApp } from "../test/renderApp.tsx";
import { folders, header } from "../test/shell.ts";
import { cryptoClient } from "../crypto/client.ts";
import { clearReadCache, storeRead } from "../crypto/reading/cache.ts";
import type { ReadReport } from "../crypto/reading/pipeline.ts";

afterEach(() => vi.unstubAllGlobals());

const composer = () => document.querySelector<HTMLElement>("[data-composer]")!;
const editorOf = (root: HTMLElement) => (within(root).getByRole("textbox", { name: "Message body" }) as HTMLElement & { editor: Editor }).editor;

async function openNew(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole("listbox", { name: /Messages in Inbox/ });
  await user.click(folders().getByRole("button", { name: "New message" }));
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

  it("sends to the demo user and the message arrives in the inbox", async () => {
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
    expect(request.methodCalls.map(([name]) => name)).toEqual(["EmailSubmission/set"]);
    expect(request.methodCalls[0]![1].onSuccessUpdateEmail).toEqual({
      "#s1": { [`mailboxIds/${MAILBOX.drafts}`]: null, [`mailboxIds/${MAILBOX.sent}`]: true, "keywords/$draft": null },
    });
    const arrived = await screen.findByRole("option", { name: /Hello from the test/ });
    expect(arrived).toBeInTheDocument();
    const sent = server.emails.find((email) => email.subject === "Hello from the test" && email.mailboxIds[MAILBOX.sent])!;
    expect(sent.bodyValues[sent.htmlBody[0]!.partId!]!.value).toContain("<strong>me</strong>");
    expect(sent.bodyValues[sent.textBody[0]!.partId!]!.value).toContain("Hi me");
  });

  it("saves the draft with Ctrl+S as a new version, and then destroys the previous one", async () => {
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
    await waitFor(() => expect(server.emails.some((email) => email.id === first.id)).toBe(false));
    // The previous version goes only once the new one is stored, in a request of its own.
    const sets = jmapCalls(server).filter(([name]) => name === "Email/set");
    const destroyed = sets.findIndex(([, args]) => (args.destroy as string[] | undefined)?.includes(first.id));
    expect(sets[destroyed]![1].create).toBeUndefined();
    expect(sets[destroyed - 1]![1].create).toBeDefined();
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

  it("gives up the download of a forwarded part once it is removed, and the rest once the draft is discarded (prereview of #32)", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderApp({ signedIn: true });
    const answer = fetchMock.getMockImplementation()!;
    const downloads = new Map<string, AbortSignal>();
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (!url.includes("/jmap/download/")) return answer(input, init);
      downloads.set(decodeURIComponent(url.split("?")[0]!.split("/").at(-1)!), init!.signal!);
      // A slow line: the bytes do not come while the test looks.
      return new Promise<Response>(() => {});
    });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(screen.getByRole("option", { name: /Q3 report/ }));
    await screen.findByRole("heading", { name: "Q3 report: numbers for the board" });
    await user.keyboard("f");
    await waitFor(() => expect(composer()).toBeTruthy());
    const root = composer();
    await waitFor(() => expect([...downloads.keys()]).toEqual(["Q3-report.pdf", "traffic-chart.png"]));
    await user.click(within(root).getByRole("button", { name: "Remove Q3-report.pdf" }));
    expect(downloads.get("Q3-report.pdf")!.aborted).toBe(true);
    expect(downloads.get("traffic-chart.png")!.aborted).toBe(false);
    await user.click(within(root).getByRole("button", { name: "Discard draft" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Discard this draft?" })).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(composer()).toBeFalsy());
    expect(downloads.get("traffic-chart.png")!.aborted).toBe(true);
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

  describe("with an image in the body that has not arrived", () => {
    /** Opens a composer and pastes an image whose upload stays on its way until `fail`, `refuse` or `finish`. */
    async function pasteImage(user: ReturnType<typeof userEvent.setup>) {
      const { server, fetchMock } = renderApp({ signedIn: true });
      const root = await openNew(user);
      const answer = fetchMock.getMockImplementation()!;
      const gate = deferred<void>();
      let refused = false;
      fetchMock.mockImplementation(async (input, init) => {
        if (!String(input).includes("/jmap/upload/")) return answer(input, init);
        await gate.promise;
        // As a proxy in front of the server may answer, below the size the server announces.
        if (refused) return new Response(JSON.stringify({ title: "Payload Too Large", status: 413 }), { status: 413, headers: { "Content-Type": "application/problem+json" } });
        return answer(input, init);
      });
      await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
      await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Chart");
      const body = within(root).getByRole("textbox", { name: "Message body" });
      const file = new File([new Uint8Array([137, 80])], "chart.png", { type: "image/png" });
      fireEvent.paste(body, { clipboardData: { files: [file], types: ["Files"], getData: () => "" } });
      await waitFor(() => expect(body.querySelector("img[data-cid]")).toBeTruthy());
      const refuse = () => {
        refused = true;
        gate.resolve();
      };
      return { root, body, server, fail: () => gate.reject(new TypeError("offline")), refuse, finish: () => gate.resolve() };
    }
    const tiles = (root: HTMLElement) => within(root).queryAllByRole("listitem").map((item) => item.getAttribute("aria-label"));

    it("tells what holds the message back as it is now, not as it was when Send was pressed (prereview of #32)", async () => {
      const user = userEvent.setup();
      const { fetchMock } = renderApp({ signedIn: true });
      const root = await openNew(user);
      const answer = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (input, init) => {
        if (!String(input).includes("/jmap/upload/")) return answer(input, init);
        // huge.pdf (3 bytes) is refused as too large; flaky.pdf meets a network error.
        if ((init?.body as Blob).size === 3) return new Response(JSON.stringify({ title: "Payload Too Large", status: 413 }), { status: 413, headers: { "Content-Type": "application/problem+json" } });
        throw new TypeError("offline");
      });
      await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
      await user.upload(root.querySelector<HTMLInputElement>("input[type=file]")!, [new File(["abc"], "huge.pdf", { type: "application/pdf" }), new File(["abcde"], "flaky.pdf", { type: "application/pdf" })]);
      await waitFor(() => expect(tiles(root)).toEqual(["huge.pdf, Too large for the server", "flaky.pdf, Upload failed"]));
      await user.click(within(root).getByRole("button", { name: "Send" }));
      expect(await within(root).findByText("Some attachments or images could not be uploaded. Remove them, or add them again.")).toBeInTheDocument();
      await user.click(within(root).getByRole("button", { name: "Remove flaky.pdf" }));
      // Only the part refused as too large is left: adding it again would bring the same answer.
      expect(await within(root).findByText("Some attachments or images are too large for the server. Remove them.")).toBeInTheDocument();
      expect(within(root).queryByText(/add them again/)).not.toBeInTheDocument();
    });

    it("says a part the server refused as too large is too large, and not to add it again (review of #32)", async () => {
      const user = userEvent.setup();
      const { root, refuse } = await pasteImage(user);
      refuse();
      await waitFor(() => expect(tiles(root)).toEqual(["chart.png, Too large for the server"]));
      expect(within(root).queryByRole("button", { name: "Try chart.png again" })).not.toBeInTheDocument();
      await user.click(within(root).getByRole("button", { name: "Send" }));
      expect(await within(root).findByText("Some attachments or images are too large for the server. Remove them.")).toBeInTheDocument();
    });

    it("holds back Send when the upload fails; removing it takes the image out of the body", async () => {
      const user = userEvent.setup();
      const { root, body, fail } = await pasteImage(user);
      fail();
      await waitFor(() => expect(tiles(root)).toEqual(["chart.png, Upload failed"]));
      await user.click(within(root).getByRole("button", { name: "Send" }));
      expect(await within(root).findByText("Some attachments or images could not be uploaded. Remove them, or add them again.")).toBeInTheDocument();
      expect(composer()).toBeTruthy();
      await user.click(within(root).getByRole("button", { name: "Remove chart.png" }));
      expect(body.querySelector("img[data-cid]")).toBeNull();
      expect(tiles(root)).toEqual([]);
      await user.click(within(root).getByRole("button", { name: "Send" }));
      expect(await screen.findByText("Message sent")).toBeInTheDocument();
    });

    it("keeps the composer open while it uploads, then saves it with the draft", async () => {
      const user = userEvent.setup();
      const { root, server, finish } = await pasteImage(user);
      expect(tiles(root)).toEqual([expect.stringMatching(/^chart\.png, Uploading/)]);
      await user.click(within(root).getByRole("button", { name: "Save and close" }));
      expect(await within(root).findByText("Wait until the attachments finish uploading.")).toBeInTheDocument();
      finish();
      await waitFor(() => expect(tiles(root)).toEqual([]));
      await user.click(within(root).getByRole("button", { name: "Save and close" }));
      expect(await screen.findByText("Draft saved in Drafts")).toBeInTheDocument();
      const stored = server.emails.find((email) => email.subject === "Chart" && email.mailboxIds[MAILBOX.drafts])!;
      expect(stored.attachments).toEqual([expect.objectContaining({ name: "chart.png", disposition: "inline" })]);
    });

    it("takes back what it said about the upload once that is over", async () => {
      const user = userEvent.setup();
      const { root, finish } = await pasteImage(user);
      await user.click(within(root).getByRole("button", { name: "Send" }));
      expect(await within(root).findByText("Wait until the attachments finish uploading.")).toBeInTheDocument();
      finish();
      await waitFor(() => expect(within(root).queryByText("Wait until the attachments finish uploading.")).toBeNull());
      // Another upload, which nobody asked to send yet, does not bring it back.
      vi.spyOn(JmapClient.prototype, "upload").mockReturnValueOnce(new Promise(() => {}));
      await user.upload(root.querySelector<HTMLInputElement>("input[type=file]")!, new File(["x"], "b.pdf", { type: "application/pdf" }));
      await within(root).findByText("b.pdf");
      expect(within(root).queryByText("Wait until the attachments finish uploading.")).toBeNull();
    });

    it("says that the upload failed once the one it told to wait for did (CodeRabbit 4991514519)", async () => {
      const user = userEvent.setup();
      const { root, fail } = await pasteImage(user);
      await user.click(within(root).getByRole("button", { name: "Send" }));
      expect(await within(root).findByText("Wait until the attachments finish uploading.")).toBeInTheDocument();
      fail();
      // Without pressing Send again.
      expect(await within(root).findByText("Some attachments or images could not be uploaded. Remove them, or add them again.")).toBeInTheDocument();
      expect(within(root).queryByText("Wait until the attachments finish uploading.")).toBeNull();
      await user.click(within(root).getByRole("button", { name: "Remove chart.png" }));
      await waitFor(() => expect(within(root).queryByRole("alert")).toBeNull());
    });

    it("says why a folded composer does not close", async () => {
      const user = userEvent.setup();
      const { root } = await pasteImage(user);
      await user.click(within(root).getByRole("button", { name: "Minimize" }));
      await user.click(within(composer()).getByRole("button", { name: "Save and close" }));
      expect(await screen.findByText("Wait until the attachments finish uploading.")).toBeInTheDocument();
      expect(composer()).toBeTruthy();
    });
  });

  describe("closing", () => {
    /** Opens a composer whose next save stays on its way; `fail` ends it. */
    async function closingWithSlowSave(user: ReturnType<typeof userEvent.setup>) {
      const { fetchMock } = renderApp({ signedIn: true });
      const root = await openNew(user);
      await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Plan");
      const answer = fetchMock.getMockImplementation()!;
      const gate = deferred<void>();
      fetchMock.mockImplementation(async (input, init) => {
        if (String(init?.body ?? "").includes('"Email/set"')) await gate.promise;
        return answer(input, init);
      });
      await user.click(within(root).getByRole("button", { name: "Save and close" }));
      return { root, fail: () => gate.reject(new TypeError("offline")) };
    }

    it("says in the composer, and only there, that the draft could not be saved", async () => {
      const user = userEvent.setup();
      const { root, fail } = await closingWithSlowSave(user);
      await user.click(within(root).getByRole("button", { name: "Minimize" }));
      await user.click(within(root).getByRole("button", { name: "Restore" }));
      fail();
      await waitFor(() => expect(within(root).getAllByRole("alert").map((alert) => alert.textContent)).toEqual(["The draft could not be saved."]));
      expect(document.querySelector(".MuiSnackbar-root")).toBeNull();
    });

    it("says it in a toast when the composer was folded meanwhile", async () => {
      const user = userEvent.setup();
      const { root, fail } = await closingWithSlowSave(user);
      await user.click(within(root).getByRole("button", { name: "Minimize" }));
      fail();
      await waitFor(() => expect(document.querySelector(".MuiSnackbar-root")).toHaveTextContent("The draft could not be saved."));
    });

    async function reopen(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
      await user.click(screen.getByRole("treeitem", { name: /Drafts/ }));
      await user.click(await screen.findByRole("option", { name }));
      await user.click(within(await screen.findByRole("article")).getByRole("button", { name: "Edit draft" }));
      await waitFor(() => expect(composer()).toBeTruthy());
      return composer();
    }
    const saves = (server: ReturnType<typeof renderApp>["server"]) => jmapCalls(server).filter(([name, args]) => name === "Email/set" && args.create).length;

    it("leaves a draft nobody changed alone, whatever the editor adds to its body", async () => {
      const user = userEvent.setup();
      const { server } = renderApp({ signedIn: true });
      const first = await openNew(user);
      await user.type(within(first).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
      await user.type(within(first).getByRole("textbox", { name: "Subject" }), "Quoted");
      await user.click(within(first).getByRole("button", { name: "Save and close" }));
      await screen.findByText("Draft saved in Drafts");
      const draft = server.emails.find((email) => email.subject === "Quoted")!;
      // TipTap adds an empty paragraph after a last quote as soon as the body takes the focus.
      draft.bodyValues[draft.htmlBody[0]!.partId!]!.value = "<html><body><p>Hi</p><blockquote><p>quoted</p></blockquote></body></html>";
      const before = saves(server);
      const root = await reopen(user, /Quoted/);
      const body = within(root).getByRole("textbox", { name: "Message body" });
      await waitFor(() => expect(body.lastElementChild?.tagName).toBe("P"));
      await user.click(within(root).getByRole("button", { name: "Save and close" }));
      await waitFor(() => expect(composer()).toBeNull());
      expect(saves(server)).toBe(before);
    });

    it("keeps an image of a reopened draft that cannot be fetched, until the person removes it", async () => {
      const user = userEvent.setup();
      const { server, fetchMock } = renderApp({ signedIn: true });
      const first = await openNew(user);
      await user.type(within(first).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
      await user.type(within(first).getByRole("textbox", { name: "Subject" }), "Logo");
      await user.click(within(first).getByRole("button", { name: "Save and close" }));
      await screen.findByText("Draft saved in Drafts");
      const draft = server.emails.find((email) => email.subject === "Logo")!;
      draft.bodyValues[draft.htmlBody[0]!.partId!]!.value = '<html><body><p>Look <img src="cid:logo@example.org"><img src="cid:map@example.org"></p></body></html>';
      const part = (name: string) => ({ partId: name, blobId: `B${name}`, size: 2, name: `${name}.png`, type: "image/png", charset: null, disposition: "inline", cid: `${name}@example.org` });
      draft.attachments = [part("logo"), part("map")];
      const answer = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (input, init) => {
        if (String(input).includes("Blogo")) throw new TypeError("offline");
        if (String(input).includes("Bmap")) {
          await new Promise((resolve) => setTimeout(resolve, 50)); // well after the other one
          return new Response(new Uint8Array([137, 80]), { headers: { "content-type": "image/png" } });
        }
        return answer(input, init);
      });
      const root = await reopen(user, /Logo/);
      const tile = await within(root).findByRole("listitem", { name: "logo.png, Upload failed" });
      expect(within(root).getByRole("textbox", { name: "Message body" }).querySelectorAll("img[data-cid]")).toHaveLength(1); // the other one
      await user.type(within(root).getByRole("textbox", { name: "Subject" }), " v2");
      await user.keyboard("{Control>}s{/Control}");
      await within(root).findByText(/Draft saved at/);
      expect(server.emails.some((email) => email.id === draft.id)).toBe(true);
      await user.click(within(root).getByRole("button", { name: "Save and close" }));
      expect(await within(root).findByText("Some attachments or images could not be uploaded. Remove them, or add them again.")).toBeInTheDocument();
      await user.click(within(tile).getByRole("button", { name: "Remove logo.png" }));
      await user.click(within(root).getByRole("button", { name: "Save and close" }));
      await waitFor(() => expect(composer()).toBeNull());
      expect(server.emails.filter((email) => email.subject?.startsWith("Logo")).map((email) => email.subject)).toEqual(["Logo v2"]);
    });

    it("lists an image of a reopened draft that its body does not show", async () => {
      const user = userEvent.setup();
      const { server } = renderApp({ signedIn: true });
      const first = await openNew(user);
      await user.type(within(first).getByRole("textbox", { name: "Subject" }), "Hidden");
      await user.click(within(first).getByRole("button", { name: "Save and close" }));
      await screen.findByText("Draft saved in Drafts");
      const draft = server.emails.find((email) => email.subject === "Hidden")!;
      const sample = server.emails.find((email) => email.subject?.includes("LA-20931"))!.attachments.find((part) => part.cid)!;
      // It names the image, but not as one.
      draft.bodyValues[draft.htmlBody[0]!.partId!]!.value = `<html><body><p>See ${sample.cid!.replace(/[<>]/g, "")}</p></body></html>`;
      draft.attachments = [sample];
      const root = await reopen(user, /Hidden/);
      expect(await within(root).findByRole("listitem", { name: new RegExp(sample.name!) })).toBeInTheDocument();
    });

    it("lets back in the parts of a reopened encrypted draft that only the estimate puts over the limit (issue #43)", async () => {
      const user = userEvent.setup();
      const { server } = renderApp({ signedIn: true, server: { crypto: {} } });
      const first = await openNew(user);
      await user.type(within(first).getByRole("textbox", { name: "Subject" }), "Sealed");
      await user.click(within(first).getByRole("button", { name: "Save and close" }));
      await screen.findByText("Draft saved in Drafts");
      // As it is once read here: stored encrypted, decrypted in this tab. About 50.4 MB by the estimate.
      const draft = server.emails.find((email) => email.subject === "Sealed")!;
      draft.security = "pgp-encrypted";
      const part = { partId: "2", blobId: null, size: 26_300_000, name: "plan.pdf", type: "application/pdf", charset: null, disposition: "attachment", cid: null };
      const marker = { key: "X-RustPost-Draft", value: "v=1; sign=0; encrypt=1; type=openpgp" };
      const report: ReadReport = {
        ...{ outcome: "ok", type: "openpgp", encrypted: true, signature: null, tampered: false, partial: false, unprotectedText: [], hpOuter: [], lockedKeys: [], foreignKeyIds: [], failure: null },
        innerHeaders: [marker],
        email: { ...draft },
        parts: [{ part, data: new Uint8Array(part.size) }],
      };
      // It was read with its key unlocked. Without one, the answer about the keys, whenever it comes, makes this tab forget it.
      const status = vi.spyOn(cryptoClient(), "getStatus").mockReturnValue({ unlocked: ["K1"], locksAt: null });
      storeRead(draft.id, report);
      onTestFinished(() => {
        status.mockRestore();
        clearReadCache();
      });
      const root = await reopen(user, /Sealed/);
      expect(await within(root).findByRole("button", { name: "Encrypt" }, { timeout: 20_000 })).toHaveAttribute("aria-pressed", "true");
      expect(await within(root).findByRole("listitem", { name: /^plan\.pdf, / })).not.toHaveAccessibleName(/Waiting/);
      // One more file is too much to close with. Without it the draft can be stored again, though not sent: the notice was about closing.
      await user.upload(root.querySelector<HTMLInputElement>("input[type=file]")!, new File(["late"], "late.txt", { type: "text/plain" }));
      await user.click(within(root).getByRole("button", { name: "Save and close" }));
      const notice = () => within(root).queryAllByRole("alert").filter((alert) => /Remove some/.test(alert.textContent!));
      await waitFor(() => expect(notice()).toHaveLength(1));
      await user.click(within(root).getByRole("button", { name: "Remove late.txt" }));
      await waitFor(() => expect(notice()).toEqual([]));
      expect(composer()).toBeTruthy();
    });

    it("leaves a draft nobody changed alone when messages are signed by default", async () => {
      const user = userEvent.setup();
      const { server } = renderApp({ signedIn: true, server: { crypto: {} } });
      await server.crypto!.call("CryptoSettings/set", { accountId: ACCOUNT_ID, update: { singleton: { signByDefault: true } } });
      await screen.findByRole("listbox", { name: /Messages in Inbox/ });
      const root = await reopen(user, /Slides outline/);
      await waitFor(() => expect(within(root).getByRole("button", { name: "Sign" })).toHaveAttribute("aria-pressed", "true"));
      await user.click(within(root).getByRole("button", { name: "Save and close" }));
      await waitFor(() => expect(composer()).toBeNull());
      expect(saves(server)).toBe(0);
    });
  });

  it("attaches files dropped on the body once", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    const root = await openNew(user);
    const body = within(root).getByRole("textbox", { name: "Message body" });
    const file = (name: string) => new File(["x"], name, { type: "application/pdf" });
    const drop = (target: HTMLElement, name: string) => fireEvent.drop(target, { dataTransfer: { files: [file(name)], types: ["Files"], getData: () => "" } });
    const tiles = () => within(root).getAllByRole("listitem").map((item) => item.getAttribute("aria-label")!.split(",")[0]);
    drop(body, "plan.pdf");
    expect(tiles()).toEqual(["plan.pdf"]);
    drop(within(root).getByRole("textbox", { name: "Subject" }), "map.pdf");
    expect(tiles()).toEqual(["plan.pdf", "map.pdf"]);
  });

  it("refuses a file over the limit of the whole message where it is listed, and keeps the list from covering the message", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    const root = await openNew(user);
    // Files that say they are large, without the bytes; their uploads answer with the size they say, as a real one would.
    const file = (name: string, size: number) => Object.defineProperty(new File(["x"], name, { type: "application/zip" }), "size", { value: size });
    const upload = vi.spyOn(JmapClient.prototype, "upload").mockImplementation(async (body, type) => ({ accountId: ACCOUNT_ID, blobId: `Bbig${body.size}`, type, size: body.size }));
    onTestFinished(() => upload.mockRestore());
    const input = within(root).getByTestId("compose-file-input");
    fireEvent.change(input, { target: { files: [file("T31.zip", 40_000_000)] } });
    fireEvent.change(input, { target: { files: [file("Dual colour.3mf", 37_000_000)] } });
    const list = within(root).getByRole("list", { name: "Attachments" });
    expect(within(list).getByRole("listitem", { name: "Dual colour.3mf, Waiting: the message would pass 48 MB" })).toBeInTheDocument();
    // Told, not only drawn in red.
    expect(list).toHaveAccessibleDescription("38 MB of 48 MB per message · 1 file waits for room: remove another one");
    // Many files scroll inside the list instead of growing over the fields and the body.
    expect(getComputedStyle(list).maxHeight).toBe("128px");
    expect(getComputedStyle(list).overflowY).toBe("auto");
    await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
    await user.click(within(root).getByRole("button", { name: "Send" }));
    expect(await within(root).findByText("Some attachments or images do not fit in the 48 MB limit per message. Remove some of them.")).toBeInTheDocument();
    // Removing the first file makes room: the one that waited comes in.
    await user.click(within(list).getByRole("button", { name: "Remove T31.zip" }));
    await waitFor(() => expect(within(list).getByRole("listitem", { name: /^Dual colour\.3mf, / })).not.toHaveAccessibleName(/Waiting/));
  });

  it("sends once when Ctrl+Enter is pressed twice", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const root = await openNew(user);
    await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
    const subject = within(root).getByRole("textbox", { name: "Subject" });
    await user.type(subject, "Once");
    for (let i = 0; i < 2; i++) fireEvent.keyDown(subject, { key: "Enter", ctrlKey: true });
    expect(await screen.findByText("Message sent")).toBeInTheDocument();
    expect(jmapCalls(server).filter(([name]) => name === "EmailSubmission/set")).toHaveLength(1);
  });

  it("says only that the message was sent when it is closed while it is sent", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderApp({ signedIn: true });
    const root = await openNew(user);
    await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Going");
    const answer = fetchMock.getMockImplementation()!;
    const gate = deferred<void>();
    fetchMock.mockImplementation(async (input, init) => {
      if (String(init?.body ?? "").includes("EmailSubmission/set")) await gate.promise;
      return answer(input, init);
    });
    await user.click(within(root).getByRole("button", { name: "Send" }));
    expect(within(root).getByRole("button", { name: "Discard draft" })).toBeDisabled();
    await user.click(within(root).getByRole("button", { name: "Save and close" }));
    gate.resolve();
    await waitFor(() => expect(composer()).toBeNull());
    expect(screen.getByText("Message sent")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dismiss" })); // the toast: another one would come after it
    await waitFor(() => expect(screen.queryByText("Message sent")).toBeNull());
    expect(screen.queryByText("Draft saved in Drafts")).toBeNull();
  });

  it("does not write into the message when Ctrl+Enter sends it, however long it is held", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const root = await openNew(user);
    await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Held");
    const body = within(root).getByRole("textbox", { name: "Message body" });
    await user.click(body);
    const editor = editorOf(root);
    const html = editor.getHTML();
    for (const repeat of [false, true, true]) fireEvent.keyDown(body, { key: "Enter", code: "Enter", keyCode: 13, ctrlKey: true, repeat });
    expect(editor.getHTML()).toBe(html);
    await waitFor(() => expect(composer()).toBeNull());
    expect(server.emails.filter((email) => email.subject === "Held" && email.mailboxIds[MAILBOX.sent])).toHaveLength(1);
  });

  it("does not send again while Ctrl+Enter is held after it could not", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true, server: { canSend: false } });
    const root = await openNew(user);
    await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Held");
    const subject = within(root).getByRole("textbox", { name: "Subject" });
    fireEvent.keyDown(subject, { key: "Enter", ctrlKey: true });
    await within(root).findByText(/not allowed to send mail/);
    fireEvent.keyDown(subject, { key: "Enter", ctrlKey: true, repeat: true });
    expect(within(root).getByText(/not allowed to send mail/)).toBeInTheDocument();
    expect(jmapCalls(server).filter(([name]) => name === "EmailSubmission/set")).toHaveLength(1);
  });

  it("stays open with what is written while the reply is sent, and marks the message it answers", async () => {
    const user = userEvent.setup();
    const { server, fetchMock } = renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(screen.getByRole("option", { name: /Revisión del contrato/ }));
    await screen.findByRole("heading", { name: "Revisión del contrato de hosting 2027" });
    await user.keyboard("r");
    await waitFor(() => expect(composer()).toBeTruthy());
    const root = composer();
    const answer = fetchMock.getMockImplementation()!;
    const gate = deferred<void>();
    fetchMock.mockImplementation(async (input, init) => {
      if (String(init?.body ?? "").includes("EmailSubmission/set")) await gate.promise;
      return answer(input, init);
    });
    await user.click(within(root).getByRole("button", { name: "Send" }));
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), " and more");
    gate.resolve();
    expect(await within(root).findByText(/was already sent, without your last changes/)).toBeInTheDocument();
    expect(within(root).getByRole("textbox", { name: "Subject" })).toHaveValue("Re: Revisión del contrato de hosting 2027 and more");
    expect(within(root).getByRole("button", { name: "Send" })).toBeEnabled();
    const original = () => server.emails.find((email) => email.subject === "Revisión del contrato de hosting 2027" && email.mailboxIds[MAILBOX.inbox])!;
    await waitFor(() => expect(original().keywords.$answered).toBe(true));
  });

  it.each(["Discard draft", "Save and close"])("says that a message went out when that turns up later (%s)", async (button) => {
    const user = userEvent.setup();
    const { fetchMock } = renderApp({ signedIn: true });
    const root = await openNew(user);
    await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Lost");
    const answer = fetchMock.getMockImplementation()!;
    let lost = false;
    let online = false;
    fetchMock.mockImplementation(async (input, init) => {
      const body = String(init?.body ?? "");
      if (lost && !online && body.includes("EmailSubmission/get")) throw new TypeError("offline");
      if (!body.includes("EmailSubmission/set")) return answer(input, init);
      lost = true;
      await answer(input, init);
      throw new TypeError("offline");
    });
    await user.click(within(root).getByRole("button", { name: "Send" }));
    await within(root).findByText(/may have been sent/);
    online = true;
    await user.click(within(root).getByRole("button", { name: button }));
    if (button === "Discard draft") await user.click(within(await screen.findByRole("dialog", { name: "Discard this draft?" })).getByRole("button", { name: "Discard" }));
    expect(await screen.findByText("Message sent")).toBeInTheDocument();
    expect(composer()).toBeNull();
  });

  it("does not send what is discarded, nor when Ctrl+Enter is pressed in the question", async () => {
    const user = userEvent.setup();
    const { server, fetchMock } = renderApp({ signedIn: true });
    const root = await openNew(user);
    await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Never mind");
    await user.keyboard("{Control>}s{/Control}");
    await within(root).findByText(/Draft saved at/);
    const answer = fetchMock.getMockImplementation()!;
    const gate = deferred<void>();
    fetchMock.mockImplementation(async (input, init) => {
      if (String(init?.body ?? "").includes('"destroy"')) await gate.promise;
      return answer(input, init);
    });
    await user.click(within(root).getByRole("button", { name: "Discard draft" }));
    const dialog = await screen.findByRole("dialog", { name: "Discard this draft?" });
    within(dialog).getByRole("button", { name: "Cancel" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "Enter", ctrlKey: true });
    await user.click(within(dialog).getByRole("button", { name: "Discard" }));
    // At once, before the server has destroyed it.
    await waitFor(() => expect(composer()).toBeNull());
    expect(screen.queryByText("Draft discarded")).toBeNull();
    // Nor is it opened again meanwhile.
    await user.click(screen.getByRole("treeitem", { name: /Drafts/ }));
    await user.click(await screen.findByRole("option", { name: /Never mind/ }));
    await user.click(within(await screen.findByRole("article")).getByRole("button", { name: "Edit draft" }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(composer()).toBeNull();
    gate.reject(new TypeError("offline"));
    expect(await screen.findByText("The draft could not be deleted.")).toBeInTheDocument();
    expect(jmapCalls(server).some(([name]) => name === "EmailSubmission/set")).toBe(false);
  });

  it("does not open the draft of a message that went out while it is removed", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderApp({ signedIn: true });
    const root = await openNew(user);
    await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Going soon");
    await user.keyboard("{Control>}s{/Control}");
    await within(root).findByText(/Draft saved at/);
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "!");
    const answer = fetchMock.getMockImplementation()!;
    const gate = deferred<void>();
    fetchMock.mockImplementation(async (input, init) => {
      if (String(init?.body ?? "").includes('"destroy"')) await gate.promise;
      return answer(input, init);
    });
    await user.click(within(root).getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Message sent")).toBeInTheDocument();
    await user.click(screen.getByRole("treeitem", { name: /Drafts/ }));
    await user.click(await screen.findByRole("option", { name: /Going soon/ }));
    await user.click(within(await screen.findByRole("article")).getByRole("button", { name: "Edit draft" }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(composer()).toBeNull();
    gate.resolve();
  });

  it("leaves Sign off when it was turned off, also in a composer shown anew", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true, server: { crypto: {} } });
    await server.crypto!.call("CryptoSettings/set", { accountId: ACCOUNT_ID, update: { singleton: { signByDefault: true } } });
    const root = await openNew(user);
    await waitFor(() => expect(within(root).getByRole("button", { name: "Sign" })).toHaveAttribute("aria-pressed", "true"));
    await user.click(within(root).getByRole("button", { name: "Sign" }));
    await user.click(within(root).getByRole("button", { name: "Maximize" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("button", { name: "Sign" })).toHaveAttribute("aria-pressed", "false");
  });

  it("asks to unlock the key before it signs", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true, server: { crypto: {} } });
    const root = await openNew(user);
    await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Signed");
    await user.click(await within(root).findByRole("button", { name: "Sign" }));
    await user.click(within(root).getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Your key must be unlocked to sign this message.")).toBeInTheDocument();
  });

  it("uses a signature as it is now", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    const root = await openNew(user);
    await user.click(within(root).getByRole("button", { name: "Save and close" }));
    await waitFor(() => expect(composer()).toBeNull());
    act(() => announceIdentity({ ...identities()[0]!, htmlSignature: "<p>New signature</p>" }));
    const again = await openNew(user);
    expect(within(again).getByRole("textbox", { name: "Message body" })).toHaveTextContent("New signature");
  });

  it("asks again for the addresses to send from when they could not be had at first", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderApp({ signedIn: true });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(init?.body ?? "").includes('"Identity/get"')) throw new TypeError("offline");
      return answer(input, init);
    });
    const root = await openNew(user);
    await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Late");
    fetchMock.mockImplementation(answer);
    await user.click(within(root).getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Message sent")).toBeInTheDocument();
  });

  describe("when a send fails out of sight", () => {
    async function sendSlowly(user: ReturnType<typeof userEvent.setup>) {
      const { fetchMock } = renderApp({ signedIn: true });
      const root = await openNew(user);
      await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
      await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Important");
      const answer = fetchMock.getMockImplementation()!;
      const gate = deferred<void>();
      fetchMock.mockImplementation(async (input, init) => {
        if (String(init?.body ?? "").includes('"EmailSubmission/set"')) await gate.promise;
        return answer(input, init);
      });
      return { root, fail: () => gate.reject(new TypeError("offline")) };
    }
    const toast = () => document.querySelector(".MuiSnackbar-root");

    it("says so when the composer was folded", async () => {
      const user = userEvent.setup();
      const { root, fail } = await sendSlowly(user);
      await user.click(within(root).getByRole("button", { name: "Send" }));
      await user.click(within(root).getByRole("button", { name: "Minimize" }));
      fail();
      await waitFor(() => expect(toast()).toBeTruthy());
      await user.click(within(composer()).getByRole("button", { name: "Restore" }));
      expect(within(composer()).getByRole("alert")).toHaveTextContent(toast()!.textContent!);
    });

    it("says so in the composer it was shown in next", async () => {
      const user = userEvent.setup();
      const { root, fail } = await sendSlowly(user);
      await user.click(within(root).getByRole("button", { name: "Maximize" }));
      const dialog = await screen.findByRole("dialog", { name: "Important" });
      await user.click(within(dialog).getByRole("button", { name: "Send" }));
      await user.click(within(dialog).getByRole("button", { name: "Dock" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      fail();
      expect(await within(composer()).findByRole("alert")).toHaveTextContent("The server did not answer, so the message may have been sent. Look in Sent before you send it again.");
    });

    it("stays when it was being closed, and says only that", async () => {
      const user = userEvent.setup();
      const { root, fail } = await sendSlowly(user);
      await user.click(within(root).getByRole("button", { name: "Send" }));
      await user.click(within(root).getByRole("button", { name: "Save and close" }));
      fail();
      expect(await within(root).findByRole("alert")).toBeInTheDocument();
      expect(composer()).toBe(root);
      expect(toast()).toBeNull();
    });
  });

  describe("staying open", () => {
    const go = (user: ReturnType<typeof userEvent.setup>, module: string) => user.click(within(screen.getByRole("navigation", { name: "Apps" })).getByRole("button", { name: module }));

    /** Until the calendar is there, the mail module is only hidden. */
    async function openCalendar(user: ReturnType<typeof userEvent.setup>) {
      await go(user, "Calendar");
      await screen.findByRole("grid", { name: /Week/ });
    }

    it("stays, with what is in it, when another module opens", async () => {
      const user = userEvent.setup();
      renderApp({ signedIn: true });
      const root = await openNew(user);
      await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Agenda");
      await openCalendar(user);
      expect(composer()).toBe(root);
      // It is written on there, and its buttons are not the calendar's.
      await user.type(within(root).getByRole("textbox", { name: "Subject" }), " for today");
      within(root).getByRole("button", { name: "Attach files" }).focus();
      await user.keyboard("?"); // the shell's help
      expect(screen.queryByRole("dialog")).toBeNull();
      await user.keyboard("m"); // the month, in the calendar
      expect(screen.getByRole("grid", { name: /Week/ })).toBeInTheDocument();
      await go(user, "Mail");
      await screen.findByRole("listbox", { name: /Messages in Inbox/ });
      expect(within(composer()).getByRole("textbox", { name: "Subject" })).toHaveValue("Agenda for today");
    });

    it("shows the mail that arrived meanwhile when Mail opens again", async () => {
      const user = userEvent.setup();
      const { server } = renderApp({ signedIn: true });
      await screen.findByRole("listbox", { name: /Messages in Inbox/ });
      const unread = () => Number(/, (\d+) unread/.exec(screen.getByRole("treeitem", { name: /^Inbox/ }).getAttribute("aria-label")!)![1]);
      const before = unread();
      await openCalendar(user);
      const client = new JmapClient({ fetch: async (url, init) => (await server.handle(url, init))! });
      const body = { htmlBody: [{ partId: "1", type: "text/html" }], bodyValues: { 1: { value: "<p>Hi</p>" } } };
      const answer = await client.call("Email/set", { accountId: ACCOUNT_ID, create: { e1: { mailboxIds: { [MAILBOX.inbox]: true }, keywords: {}, from: [{ name: "Demo", email: "demo@rustpost.test" }], subject: "Arrived meanwhile", ...body } } });
      expect(answer.notCreated).toBeFalsy();
      await go(user, "Mail");
      expect(await screen.findByText("Arrived meanwhile")).toBeInTheDocument();
      await waitFor(() => expect(unread()).toBe(before + 1));
    });

    it("gives way to a fourth one only once its draft is saved", async () => {
      const user = userEvent.setup();
      const { server } = renderApp({ signedIn: true });
      for (const subject of ["One", "Two", "Three", "Four"]) {
        await openNew(user);
        const root = await waitFor(() => {
          const unfolded = [...document.querySelectorAll<HTMLElement>("[data-composer]")].find((candidate) => within(candidate).queryByRole("heading", { name: "New message" }));
          expect(unfolded).toBeTruthy();
          return unfolded!;
        });
        await user.type(within(root).getByRole("textbox", { name: "Subject" }), subject);
      }
      expect(await screen.findByText("Draft saved in Drafts")).toBeInTheDocument();
      expect([...document.querySelectorAll("[data-composer] h2")].map((title) => title.textContent)).toEqual(expect.arrayContaining(["Two", "Three", "Four"]));
      expect(document.querySelectorAll("[data-composer]")).toHaveLength(3);
      expect(server.emails.some((email) => email.subject === "One" && email.mailboxIds[MAILBOX.drafts])).toBe(true);
    });

    it("does not give way to a fourth one when it is unfolded meanwhile", async () => {
      const user = userEvent.setup();
      const { fetchMock } = renderApp({ signedIn: true });
      const first = await openNew(user);
      await user.type(within(first).getByRole("textbox", { name: "Subject" }), "One");
      const answer = fetchMock.getMockImplementation()!;
      const gate = deferred<void>();
      fetchMock.mockImplementation(async (input, init) => {
        if (String(init?.body ?? "").includes('"create"')) await gate.promise;
        return answer(input, init);
      });
      const all = () => [...document.querySelectorAll<HTMLElement>("[data-composer]")];
      for (const count of [2, 3, 4]) {
        await user.click(folders().getByRole("button", { name: "New message" }));
        await waitFor(() => expect(all()).toHaveLength(count));
      }
      const one = all().find((candidate) => candidate.querySelector("h2")!.textContent === "One")!;
      await user.click(within(one).getByRole("button", { name: "Restore" }));
      await user.type(within(one).getByRole("textbox", { name: "Subject" }), " and more");
      gate.resolve();
      await within(one).findByText(/Draft saved at/);
      expect(all()).toContain(one);
      expect(within(one).getByRole("textbox", { name: "Subject" })).toHaveFocus();
    });

    const leaving = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    it("asks before the page or the session goes away with something that is not saved", async () => {
      const user = userEvent.setup();
      const { fetchMock } = renderApp({ signedIn: true });
      const root = await openNew(user);
      expect(leaving()).toBe(false);
      // However slow this runs, no autosave comes in between.
      const answer = fetchMock.getMockImplementation()!;
      const keepUnsaved = () =>
        fetchMock.mockImplementation(async (input, init) => {
          if (String(init?.body ?? "").includes('"create"')) throw new TypeError("offline");
          return answer(input, init);
        });
      keepUnsaved();
      await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Plan");
      expect(leaving()).toBe(true);
      const signOut = async () => {
        await user.click(header().getByRole("button", { name: /^Account:/ }));
        await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
      };
      await signOut();
      const dialog = await screen.findByRole("dialog", { name: "Sign out without saving?" });
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      fetchMock.mockImplementation(answer);
      await user.click(within(root).getByRole("textbox", { name: "Subject" }));
      await user.keyboard("{Control>}s{/Control}");
      await within(root).findByText(/Draft saved at/);
      expect(leaving()).toBe(false);
      keepUnsaved();
      await user.type(within(root).getByRole("textbox", { name: "Subject" }), "!");
      await signOut();
      await user.click(within(await screen.findByRole("dialog", { name: "Sign out without saving?" })).getByRole("button", { name: "Sign out" }));
      expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
      // The session that comes next can be another person's: the draft does not try to save itself into it.
      const before = fetchMock.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, AUTOSAVE_MS + 200));
      expect(fetchMock.mock.calls.slice(before)).toEqual([]);
    });

    it("signs out without asking when everything is saved", async () => {
      const user = userEvent.setup();
      renderApp({ signedIn: true });
      await openNew(user);
      await user.click(header().getByRole("button", { name: /^Account:/ }));
      await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
      expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    });
  });

  it("is translated into Spanish", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true, locale: "es" });
    await screen.findByRole("listbox", { name: /Mensajes en Bandeja de entrada/ });
    await user.click(folders({ name: "Carpetas" }).getByRole("button", { name: "Nuevo mensaje" }));
    await waitFor(() => expect(composer()).toBeTruthy());
    const root = composer();
    expect(within(root).getByRole("combobox", { name: "Para" })).toBeInTheDocument();
    expect(within(root).getByRole("textbox", { name: "Asunto" })).toBeInTheDocument();
    expect(within(root).getByRole("button", { name: "Enviar" })).toBeInTheDocument();
    expect(within(root).getByRole("toolbar", { name: "Formato" })).toBeInTheDocument();
  });
});
