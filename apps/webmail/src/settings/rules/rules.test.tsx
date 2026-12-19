import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MockServerOptions } from "../../mock/server.ts";
import { HAND_WRITTEN } from "../../mock/sieve.ts";
import { jmapCalls, renderApp } from "../../test/renderApp.tsx";
import { readBack } from "./sieve.ts";
import { header } from "../../test/shell.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function openRules(sieve: MockServerOptions["sieve"] = {}) {
  const user = userEvent.setup();
  const view = renderApp({ signedIn: true, server: { sieve } });
  await screen.findByRole("listbox", { name: /Messages in Inbox/ });
  await user.click(header().getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByRole("dialog", { name: "Settings" });
  await user.click(await within(dialog).findByRole("button", { name: "Rules" }));
  return { user, dialog, ...view };
}

const rulesOf = (server: ReturnType<typeof renderApp>["server"]) => {
  const script = server.sieve.scripts.find((candidate) => candidate.name === "rustpost-rules");
  return script ? readBack(script.content)?.rules : undefined;
};
const row = (name: RegExp) => screen.getByRole("listitem", { name });

describe("rules page", () => {
  it("lists the rules with summaries in words, position and state", async () => {
    const { dialog } = await openRules();
    const list = await within(dialog).findByRole("list", { name: "Rules" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveAccessibleName(/^Newsletters: Mailing list contains .rustweekly\.example. · Mark as read, Move to .Receipts., on, position 1 of 3$/);
    expect(rows[2]).toHaveAccessibleName(/^Big attachments: Larger than 10 MB · Flag, off, position 3 of 3$/);
    expect(within(rows[2]!).getByText("Off")).toBeInTheDocument();
    expect(within(rows[0]!).getByText("Stops")).toBeInTheDocument();
    expect(within(rows[0]!).getByRole("switch", { name: "Turn off rule Newsletters" })).toBeChecked();
  });

  it("creates a rule in the editor and saves the whole script with ifInState", async () => {
    const { user, dialog, server } = await openRules();
    await user.click(await within(dialog).findByRole("button", { name: "New rule" }));
    const editor = await screen.findByRole("dialog", { name: "New rule" });
    // Validation first: nothing filled in.
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect(await within(editor).findByText("Some fields need attention.")).toBeInTheDocument();
    expect(within(editor).getByText("Enter a value.")).toBeInTheDocument();
    expect(within(editor).getByText("Choose a folder.")).toBeInTheDocument();

    await user.type(within(editor).getByRole("textbox", { name: "Value" }), "billing@");
    // The name follows the first condition until it is typed.
    expect(within(editor).getByRole("textbox", { name: "Name" })).toHaveValue("From billing@");
    await user.click(within(editor).getByRole("button", { name: "Choose a folder…" }));
    const picker = await screen.findByRole("dialog", { name: "Choose a folder" });
    await user.type(within(picker).getByRole("combobox", { name: "Search folders" }), "Receipts");
    await user.keyboard("{Enter}");
    await user.click(await within(editor).findByRole("button", { name: "Save" }));

    await waitFor(() => expect(rulesOf(server)).toHaveLength(4));
    const created = rulesOf(server)!.at(-1)!;
    expect(created).toMatchObject({ name: "From billing@", conditions: [{ field: "from", op: "contains", value: "billing@" }], actions: [{ type: "move", mailboxId: "Mr4c8t", path: "Receipts" }], stop: true });
    const set = jmapCalls(server).filter(([name]) => name === "SieveScript/set").at(-1)![1];
    expect(set.ifInState).toEqual(expect.any(String));
    expect(Object.keys(set.update as object)).toHaveLength(1);
    expect(await screen.findByText("Rule From billing@ created")).toBeInTheDocument();
  });

  it("edits a rule, then reorders, toggles and deletes by keyboard", async () => {
    const { user, dialog, server } = await openRules();
    await within(dialog).findByRole("list", { name: "Rules" });
    row(/^Forge notifications/).focus();
    await user.keyboard("{Enter}");
    const editor = await screen.findByRole("dialog", { name: "Edit rule" });
    const name = within(editor).getByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Forge");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(rulesOf(server)![1]!.name).toBe("Forge"));

    row(/^Forge:/).focus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    await waitFor(() => expect(rulesOf(server)!.map((rule) => rule.name)).toEqual(["Forge", "Newsletters", "Big attachments"]));
    expect(await screen.findByText("Forge moved to position 1 of 3")).toBeInTheDocument();
    expect(row(/^Forge:/)).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    expect(row(/^Newsletters:/)).toHaveFocus();
    await user.keyboard(" ");
    await waitFor(() => expect(rulesOf(server)![1]!.enabled).toBe(false));
    expect(await screen.findByText("Newsletters turned off")).toBeInTheDocument();

    row(/^Newsletters:/).focus();
    await user.keyboard("{Delete}");
    const confirm = await screen.findByRole("dialog", { name: "Delete the rule “Newsletters”?" });
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(rulesOf(server)!.map((rule) => rule.name)).toEqual(["Forge", "Big attachments"]));
  });

  it("puts the list back and says why when a save fails, and reloads on stateMismatch", async () => {
    const { user, dialog, server } = await openRules();
    await within(dialog).findByRole("list", { name: "Rules" });
    server.sieve.suspended = "Forwarding loop";
    await user.click(within(row(/^Big attachments/)).getByRole("switch"));
    expect(await screen.findByText("Your filters are paused by an administrator.")).toBeInTheDocument();
    await waitFor(() => expect(within(row(/^Big attachments/)).getByRole("switch")).not.toBeChecked());

    server.sieve.suspended = null;
    // Saved again elsewhere with the same content: only the state moves on.
    server.sieve.changeElsewhere(() => server.sieve.putScript("rustpost-rules", server.sieve.scripts[0]!.content, true));
    await user.click(within(row(/^Big attachments/)).getByRole("switch"));
    expect(await screen.findByText("Your rules were changed elsewhere; showing the latest")).toBeInTheDocument();
    expect(rulesOf(server)![2]!.enabled).toBe(false);
  });

  it("shows a hand-written script in the raw editor with diagnostics, and saves it", async () => {
    const { user, dialog, server } = await openRules({ seed: "handWritten" });
    expect(await within(dialog).findByText(/These filters were written by hand or by another program/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Your rules failed on 3 messages/)).toBeInTheDocument();
    const editor = within(dialog).getByRole("textbox", { name: /Script/ }) as HTMLTextAreaElement;
    await waitFor(() => expect(editor.value).toBe(HAND_WRITTEN.replace(/\r\n/g, "\n")));
    await user.clear(editor);
    await user.paste('require ["fileinto"];\nif true {\n  filein "Receipts";\n}');
    await user.click(within(dialog).getByRole("button", { name: "Check" }));
    const problem = await within(dialog).findByRole("button", { name: /Line 3, column 3: Unknown command “filein”/ });
    await user.click(problem);
    expect(editor).toHaveFocus();
    expect(editor.selectionStart).toBe(editor.value.indexOf("  filein") + 2);
    expect(screen.getByText("Line 3, column 3")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findAllByRole("button", { name: /Unknown command/ })).toHaveLength(1);
    expect(server.sieve.scripts[0]!.content).toBe(HAND_WRITTEN);

    editor.focus();
    editor.setSelectionRange(editor.value.indexOf("  filein") + 2, editor.value.indexOf("  filein") + 8);
    await user.keyboard("fileinto");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Script saved")).toBeInTheDocument();
    expect(server.sieve.scripts[0]!.content).toContain('fileinto "Receipts";\r\n');
  });

  it("starts over with rules and keeps the changed script as a dated backup", async () => {
    const { user, dialog, server } = await openRules({ seed: "changed" });
    expect(await within(dialog).findByText(/Your rules were changed outside the webmail/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Start over with rules" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Start over with rules?" })).getByRole("button", { name: "Start over" }));
    expect(await within(dialog).findByText("No rules yet")).toBeInTheDocument();
    const names = server.sieve.scripts.map((script) => script.name);
    expect(names).toContain("rustpost-rules");
    expect(names.some((name) => /^rustpost-rules \(backup \d{4}-\d{2}-\d{2}\)$/.test(name))).toBe(true);
    expect(server.sieve.scripts.find((script) => script.name === "rustpost-rules")!.isActive).toBe(true);
    expect(rulesOf(server)).toEqual([]);
  });

  it("offers Use my rules when another script is active, and switches", async () => {
    const { user, dialog, server } = await openRules();
    await within(dialog).findByRole("list", { name: "Rules" });
    server.sieve.putScript("roundcube", 'require ["fileinto"];\r\nfileinto "Receipts";\r\n', true);
    window.dispatchEvent(new Event("focus"));
    expect(await within(dialog).findByText("Rules are not running because another script is active.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Use my rules" }));
    await waitFor(() => expect(server.sieve.scripts.find((script) => script.isActive)?.name).toBe("rustpost-rules"));
  });

  it("is read-only with the reason while an administrator paused the filters", async () => {
    const { dialog } = await openRules({ suspended: "Forwarding loop to an old address" });
    expect(await within(dialog).findByText("An administrator paused your filters and automatic replies: Forwarding loop to an old address")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "New rule" })).toBeDisabled();
    expect(within(row(/^Newsletters/)).getByRole("switch")).toBeDisabled();
  });

  it("hides Rules and Out of office when the account has no filters", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true, server: { sieve: { filters: false, vacation: false } } });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(header().getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await within(dialog).findByRole("button", { name: "Name and signature" });
    expect(within(dialog).queryByRole("button", { name: "Rules" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Out of office" })).toBeNull();
  });

  it("runs a rule on a folder and shows progress until it finishes", async () => {
    const { user, dialog, server } = await openRules({ runDurationMs: 300 });
    await within(dialog).findByRole("list", { name: "Rules" });
    await user.click(within(row(/^Newsletters/)).getByRole("button", { name: "Options for rule Newsletters" }));
    await user.click(await screen.findByRole("menuitem", { name: "Run on a folder…" }));
    const run = await screen.findByRole("dialog", { name: "Run “Newsletters” on a folder" });
    expect(within(run).getByText("Messages that match: Mark as read, Move to ⁨Receipts⁩.")).toBeInTheDocument();
    expect(within(run).getByRole("button", { name: "Folder: Inbox" })).toBeInTheDocument();
    await user.click(within(run).getByRole("button", { name: "Run" }));
    expect(await within(run).findByText(/^Finished: \d+ checked, \d+ matched\.$/, {}, { timeout: 8000 })).toBeInTheDocument();
    const created = jmapCalls(server).find(([name]) => name === "SieveRun/set")![1] as { create: { run: { script: string; mailboxId: string } } };
    expect(created.create.run.mailboxId).toBe("Mi1n8x");
    expect(created.create.run.script).not.toContain("rustpost-rules");
    expect(await screen.findByText(/^Rule “Newsletters” finished: \d+ messages$/)).toBeInTheDocument();
  });

  it("manages scripts: activate none, rename and upload", async () => {
    const { user, dialog, server } = await openRules();
    await within(dialog).findByRole("list", { name: "Rules" });
    await user.click(within(dialog).getByRole("button", { name: "More rule options" }));
    await user.click(await screen.findByRole("menuitem", { name: "Scripts" }));
    const scripts = await screen.findByRole("dialog", { name: "Scripts" });
    expect(within(scripts).getByRole("button", { name: "Delete rustpost-rules" })).toBeDisabled();
    await user.click(within(scripts).getByRole("button", { name: "Rename old-vacation" }));
    const rename = await screen.findByRole("dialog", { name: "Rename script" });
    await user.clear(within(rename).getByRole("textbox", { name: "Name" }));
    await user.type(within(rename).getByRole("textbox", { name: "Name" }), "vacation-2025{Enter}");
    await waitFor(() => expect(server.sieve.scripts.map((script) => script.name)).toContain("vacation-2025"));
    await user.click(within(scripts).getByRole("radio", { name: "None (filters off)" }));
    await waitFor(() => expect(server.sieve.scripts.some((script) => script.isActive)).toBe(false));
    const file = new File(['require ["fileinto"];\nfileinto "Receipts";\n'], "imported.sieve", { type: "application/sieve" });
    await user.upload(within(scripts).getByLabelText("Script file"), file);
    await waitFor(() => expect(server.sieve.scripts.map((script) => script.name)).toContain("imported"));
  });
});

describe("create rule from a message", () => {
  async function openMessage(subject: RegExp) {
    const user = userEvent.setup();
    const view = renderApp({ signedIn: true });
    const list = await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(within(list).getByRole("option", { name: subject }));
    return { user, ...view };
  }

  it("prefills the mailing list, saves the rule at the end and offers to run it", async () => {
    const { user, server } = await openMessage(/Issue 612/);
    await user.click(await screen.findByRole("button", { name: "Create rule…" }));
    const dialog = await screen.findByRole("dialog", { name: "Create rule" });
    expect(await within(dialog).findByRole("checkbox", { name: "Mailing list weekly.rustweekly.example" })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: "From newsletter@rustweekly.example" })).not.toBeChecked();
    await user.click(within(dialog).getByRole("checkbox", { name: "Mark as read" }));
    await user.click(within(dialog).getByRole("button", { name: "Choose a folder…" }));
    const picker = await screen.findByRole("dialog", { name: "Choose a folder" });
    await user.type(within(picker).getByRole("combobox", { name: "Search folders" }), "Receipts");
    await user.keyboard("{Enter}");
    await user.click(await within(dialog).findByRole("button", { name: "Save" }));
    await waitFor(() => expect(rulesOf(server)).toHaveLength(4));
    expect(rulesOf(server)!.at(-1)).toMatchObject({
      name: "List weekly.rustweekly.example",
      conditions: [{ field: "listId", op: "contains", value: "weekly.rustweekly.example" }],
      actions: [{ type: "markRead" }, { type: "move", mailboxId: "Mr4c8t" }],
    });
    expect(jmapCalls(server).some(([name, args]) => name === "Email/get" && (args.properties as string[] | undefined)?.includes("header:List-Id:asText"))).toBe(true);
    await user.click(await screen.findByRole("button", { name: "Run on this folder now" }));
    await waitFor(() => expect(server.sieve.runs()).toHaveLength(1));
    expect(server.sieve.runs()[0]!.mailboxId).toBe("Mi1n8x");
  });

  it("uses the sender without a List-Id, and More options opens the full editor", async () => {
    const { user } = await openMessage(/Q3 report/);
    await user.click(await screen.findByRole("button", { name: "Create rule…" }));
    const dialog = await screen.findByRole("dialog", { name: "Create rule" });
    expect(await within(dialog).findByRole("checkbox", { name: /^From / })).toBeChecked();
    expect(within(dialog).queryByRole("checkbox", { name: /^Mailing list/ })).toBeNull();
    expect(within(dialog).getByRole("checkbox", { name: /^Sent to / })).not.toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "More options" }));
    const editor = await screen.findByRole("dialog", { name: "New rule" });
    expect(within(editor).getByRole("textbox", { name: "Value" })).toHaveValue("priya.n@quillfern-labs.example");
    expect(screen.getByRole("dialog", { name: "Settings", hidden: true })).toBeInTheDocument();
  });
});
