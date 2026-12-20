import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../../test/renderApp.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
});

type View = ReturnType<typeof renderApp>;

async function openPage(setup?: (view: View) => void) {
  const user = userEvent.setup();
  const view = renderApp({ signedIn: true });
  setup?.(view);
  await screen.findByRole("listbox", { name: /Messages in Inbox/ });
  await user.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByRole("dialog", { name: "Settings" });
  await user.click(await within(dialog).findByRole("button", { name: "Junk email" }));
  return { user, dialog, ...view };
}

const sensitivity = (dialog: HTMLElement) => within(dialog).findByRole("radiogroup", { name: "Sensitivity" });
const puts = (view: View) => view.fetchMock.mock.calls.filter(([input, init]) => String(input) === "/api/spam/preferences" && init?.method === "PUT");

/** Answers the PUTs with `answer` instead of the mock server. */
function failPuts(view: View, answer: () => Response) {
  const real = view.fetchMock.getMockImplementation()!;
  view.fetchMock.mockImplementation(async (input, init) => (String(input) === "/api/spam/preferences" && init?.method === "PUT" ? answer() : real(input, init)));
  return () => view.fetchMock.mockImplementation(real);
}

describe("junk email settings", () => {
  it("shows the defaults when nothing was saved, with each choice explained", async () => {
    const { dialog } = await openPage();
    const group = await sensitivity(dialog);
    expect(within(group).getByRole("radio", { name: "Normal" })).toBeChecked();
    expect(within(group).getByRole("radio", { name: "Low" })).toHaveAccessibleDescription("Fewer messages go to Junk. Some unwanted mail may reach your inbox.");
    expect(within(group).getByRole("radio", { name: "High" })).toHaveAccessibleDescription("More messages go to Junk. Look in Junk now and then for mail you want.");
    const quarantine = within(dialog).getByRole("switch", { name: "Hold dangerous messages in quarantine" });
    expect(quarantine).toBeChecked();
    expect(quarantine).toHaveAccessibleDescription(/an administrator reviews them\. When this is off, they go to your Junk folder instead\./);
    expect(within(dialog).getByText(/the filter learns from it/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Your domain administrator may turn off personal preferences/)).toBeInTheDocument();
    expect(within(dialog).getByText(/No message is ever refused because of these preferences/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("saves the choice with one PUT and reads it back the next time", async () => {
    const view = await openPage();
    const { user, dialog, server } = view;
    const group = await sensitivity(dialog);
    await user.click(within(group).getByRole("radio", { name: "High" }));
    await user.click(within(dialog).getByRole("switch", { name: "Hold dangerous messages in quarantine" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Junk email settings saved")).toBeInTheDocument();
    expect(server.spamPreferences).toEqual({ sensitivity: "high", quarantine: false });
    const sent = puts(view);
    expect(sent).toHaveLength(1);
    // With the account the page was loaded for, which the server checks.
    expect(JSON.parse(String(sent[0]![1]!.body))).toEqual({ sensitivity: "high", quarantine: false, accountId: expect.any(String) });
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
    // Another page and back: the page reads what the server holds.
    await user.click(within(dialog).getByRole("button", { name: "Rules" }));
    await user.click(within(dialog).getByRole("button", { name: "Junk email" }));
    expect(within(await sensitivity(dialog)).getByRole("radio", { name: "High" })).toBeChecked();
    expect(within(dialog).getByRole("switch", { name: "Hold dangerous messages in quarantine" })).not.toBeChecked();
  });

  it("keeps the choice and says so when the save fails, and saves it on the next try", async () => {
    let restore = () => {};
    const { user, dialog, server } = await openPage((view) => {
      restore = failPuts(view, () => new Response(JSON.stringify({ status: 500, code: "server.error" }), { status: 500, headers: { "Content-Type": "application/problem+json" } }));
    });
    const group = await sensitivity(dialog);
    await user.click(within(group).getByRole("radio", { name: "Low" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Your junk email settings could not be saved. Your choices are still here: try again.");
    expect(within(group).getByRole("radio", { name: "Low" })).toBeChecked();
    expect(server.spamPreferences).toEqual({ sensitivity: "normal", quarantine: true });
    restore();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Junk email settings saved")).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(server.spamPreferences).toEqual({ sensitivity: "low", quarantine: true });
  });

  it("shows the server's refusal of a value as a failed save", async () => {
    const { user, dialog } = await openPage((view) => {
      failPuts(view, () => new Response(JSON.stringify({ status: 400, code: "request.invalid" }), { status: 400, headers: { "Content-Type": "application/problem+json" } }));
    });
    await user.click(within(dialog).getByRole("switch", { name: "Hold dangerous messages in quarantine" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/could not be saved/);
    expect(within(dialog).getByRole("switch", { name: "Hold dangerous messages in quarantine" })).not.toBeChecked();
  });

  it("offers to try again when the preferences cannot be loaded", async () => {
    let fail = true;
    const { user, dialog } = await openPage((view) => {
      const real = view.fetchMock.getMockImplementation()!;
      view.fetchMock.mockImplementation(async (input, init) => (fail && String(input) === "/api/spam/preferences" ? new Response(null, { status: 502 }) : real(input, init)));
    });
    expect(await within(dialog).findByText("Your junk email settings could not be loaded.")).toBeInTheDocument();
    fail = false;
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(within(await sensitivity(dialog)).getByRole("radio", { name: "Normal" })).toBeChecked();
  });

  it("asks before leaving the page with unsaved changes, and not after discarding them", async () => {
    const { user, dialog } = await openPage();
    await user.click(within(await sensitivity(dialog)).getByRole("radio", { name: "High" }));
    await user.click(within(dialog).getByRole("button", { name: "Rules" }));
    const confirm = await screen.findByRole("dialog", { name: "Discard changes?" });
    await user.click(within(confirm).getByRole("button", { name: "Keep editing" }));
    expect(within(await sensitivity(dialog)).getByRole("radio", { name: "High" })).toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "Discard changes" }));
    expect(within(await sensitivity(dialog)).getByRole("radio", { name: "Normal" })).toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "Rules" }));
    await waitFor(() => expect(within(dialog).queryByRole("radiogroup", { name: "Sensitivity" })).toBeNull());
    expect(screen.queryByRole("dialog", { name: "Discard changes?" })).toBeNull();
  });

  it("ends the session when a save is answered auth.required, like every other request", async () => {
    const view = await openPage();
    const { user, dialog } = view;
    const group = await sensitivity(dialog);
    failPuts(view, () => new Response(JSON.stringify({ type: "about:blank", status: 401, code: "auth.required" }), { status: 401, headers: { "Content-Type": "application/problem+json" } }));
    await user.click(within(group).getByRole("radio", { name: "High" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByText(/could not be saved/)).not.toBeInTheDocument();
  });

  it("ends the session when the load is answered auth.required", async () => {
    await openPage((view) => {
      const real = view.fetchMock.getMockImplementation()!;
      view.fetchMock.mockImplementation(async (input, init) =>
        String(input) === "/api/spam/preferences" && (init?.method ?? "GET") === "GET"
          ? new Response(JSON.stringify({ type: "about:blank", status: 401, code: "auth.required" }), { status: 401, headers: { "Content-Type": "application/problem+json" } })
          : real(input, init),
      );
    });
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
  });

  it("never shows or saves another account's preferences", async () => {
    const { dialog } = await openPage((view) => {
      const real = view.fetchMock.getMockImplementation()!;
      view.fetchMock.mockImplementation(async (input, init) =>
        String(input) === "/api/spam/preferences" && (init?.method ?? "GET") === "GET"
          ? new Response(JSON.stringify({ sensitivity: "high", quarantine: false, accountId: "someone-else" }), { headers: { "Content-Type": "application/json" } })
          : real(input, init),
      );
    });
    expect(await within(dialog).findByText(/Someone signed in to another account in this browser/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("radiogroup", { name: "Sensitivity" })).not.toBeInTheDocument();
  });

  it("stops when a save is answered for another account", async () => {
    const view = await openPage();
    const { user, dialog } = view;
    const group = await sensitivity(dialog);
    failPuts(view, () => new Response(JSON.stringify({ sensitivity: "high", quarantine: true, accountId: "someone-else" }), { headers: { "Content-Type": "application/json" } }));
    await user.click(within(group).getByRole("radio", { name: "High" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByText(/Someone signed in to another account in this browser/)).toBeInTheDocument();
    expect(screen.queryByText("Junk email settings saved")).not.toBeInTheDocument();
  });
});
