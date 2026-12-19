import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAILBOX } from "../test/mockClient.ts";
import { renderApp } from "../test/renderApp.tsx";
import { folders } from "../test/shell.ts";

afterEach(() => vi.unstubAllGlobals());

const treeitem = (name: RegExp | string) => screen.getByRole("treeitem", { name });

async function openMenu(name: RegExp) {
  fireEvent.contextMenu(await screen.findByRole("treeitem", { name }), { clientX: 100, clientY: 200 });
  return screen.findByRole("menu", { name: /^Actions for/ });
}

describe("folders", () => {
  it("creates a folder and a subfolder, and translates the duplicate-name error", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    await screen.findByRole("tree", { name: "Folders" });
    await user.click(folders().getByRole("button", { name: "New folder" }));
    let dialog = await screen.findByRole("dialog", { name: "New folder" });
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(within(dialog).getByText("Enter a folder name.")).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Folder name"), "a/b");
    expect(within(dialog).getAllByText("Folder names can't contain “/”.").length).toBeGreaterThan(0);
    await user.clear(within(dialog).getByLabelText("Folder name"));
    await user.type(within(dialog).getByLabelText("Folder name"), "Receipts");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText("A folder with this name already exists here.")).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText("Folder name"));
    await user.type(within(dialog).getByLabelText("Folder name"), "Viajes{Enter}");
    expect(await screen.findByRole("treeitem", { name: "Viajes" })).toBeInTheDocument();

    const menu = await openMenu(/^Viajes/);
    await user.click(within(menu).getByRole("menuitem", { name: "New subfolder" }));
    dialog = await screen.findByRole("dialog", { name: "New folder in Viajes" });
    await user.type(within(dialog).getByLabelText("Folder name"), "2027{Enter}");
    const child = await screen.findByRole("treeitem", { name: "2027" });
    expect(child).toHaveAttribute("aria-level", "2");
    const viajes = server.mailboxes.find((mailbox) => mailbox.name === "Viajes")!;
    expect(server.mailboxes.find((mailbox) => mailbox.name === "2027")?.parentId).toBe(viajes.id);
  });

  it("renames and moves a folder, and disables those actions for special folders", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    let menu = await openMenu(/^Inbox/);
    expect(within(menu).getByRole("menuitem", { name: /Rename/ })).toHaveAttribute("aria-disabled", "true");
    expect(within(menu).getByRole("menuitem", { name: /Delete folder/ })).toHaveAttribute("aria-disabled", "true");
    expect(within(menu).getByRole("menuitem", { name: "Move…" })).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");

    menu = await openMenu(/^Receipts/);
    await user.click(within(menu).getByRole("menuitem", { name: /Rename/ }));
    const dialog = await screen.findByRole("dialog", { name: "Rename folder" });
    const input = within(dialog).getByLabelText("Folder name");
    await user.clear(input);
    await user.type(input, "Facturas{Enter}");
    expect(await screen.findByRole("treeitem", { name: "Facturas" })).toBeInTheDocument();

    menu = await openMenu(/^Facturas/);
    await user.click(within(menu).getByRole("menuitem", { name: "Move…" }));
    const move = await screen.findByRole("dialog", { name: "Move “Facturas” to" });
    await user.click(within(move).getByRole("option", { name: /Proyectos/ }));
    await user.click(within(move).getByRole("button", { name: "Move" }));
    await waitFor(() => expect(server.mailboxes.find((mailbox) => mailbox.id === MAILBOX.receipts)?.parentId).toBe(MAILBOX.projects));
    expect(await screen.findByText("Folder “Facturas” moved into Proyectos")).toBeInTheDocument();
  });

  it("explains mailboxHasEmail and offers to delete the contents", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true });
    const menu = await openMenu(/^Receipts/);
    await user.click(within(menu).getByRole("menuitem", { name: /Delete folder/ }));
    let dialog = await screen.findByRole("dialog", { name: "Delete the folder “Receipts”?" });
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    dialog = await screen.findByRole("dialog", { name: "Delete the folder “Receipts”?" });
    expect(await within(dialog).findByText(/This folder still contains 3 messages/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Delete folder and messages" }));
    await waitFor(() => expect(server.mailboxes.some((mailbox) => mailbox.id === MAILBOX.receipts)).toBe(false));
    expect(await screen.findByText("Folder “Receipts” deleted")).toBeInTheDocument();
    const destroys = server.requests.flatMap((request) => request.methodCalls).filter(([name, args]) => name === "Mailbox/set" && args.destroy);
    expect(destroys.map(([, args]) => args.onDestroyRemoveEmails)).toEqual([false, true]);
  });

  it("shows mailboxHasChild as a translated message", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true, locale: "es" });
    fireEvent.contextMenu(await screen.findByRole("treeitem", { name: /^Proyectos/ }), { clientX: 100, clientY: 200 });
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: /Eliminar carpeta/ }));
    const dialog = await screen.findByRole("dialog", { name: "¿Eliminar la carpeta «Proyectos»?" });
    await user.click(within(dialog).getByRole("button", { name: "Eliminar" }));
    expect(await within(dialog).findByText("Esta carpeta tiene subcarpetas. Elimínalas o muévelas primero.")).toBeInTheDocument();
  });

  it("collapses subfolders with the arrow keys and remembers it", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    await screen.findByRole("treeitem", { name: "Clientes" });
    const projects = treeitem(/^Proyectos/);
    expect(projects).toHaveAttribute("aria-expanded", "true");
    projects.focus();
    await user.keyboard("{ArrowLeft}");
    await waitFor(() => expect(screen.queryByRole("treeitem", { name: "Clientes" })).not.toBeInTheDocument());
    expect(JSON.parse(localStorage.getItem("rustpost.settings") ?? "{}").collapsedFolders).toEqual([MAILBOX.projects]);
    await user.keyboard("{ArrowRight}");
    expect(await screen.findByRole("treeitem", { name: "Clientes" })).toBeInTheDocument();
  });

  it("nests a folder by dragging it onto another", async () => {
    const { server } = renderApp({ signedIn: true });
    const source = await screen.findByRole("treeitem", { name: /^Receipts/ });
    const data = new Map<string, string>();
    const transfer = {
      get types() {
        return [...data.keys()];
      },
      setData: (type: string, value: string) => void data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
      setDragImage: () => {},
      effectAllowed: "all",
      dropEffect: "none",
    };
    fireEvent.dragStart(source, { dataTransfer: transfer });
    fireEvent.dragOver(treeitem(/^Clientes/), { dataTransfer: transfer });
    fireEvent.drop(treeitem(/^Clientes/), { dataTransfer: transfer });
    await waitFor(() => expect(server.mailboxes.find((mailbox) => mailbox.id === MAILBOX.receipts)?.parentId).toBe(MAILBOX.clients));
  });
});
