import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockServerOptions } from "../../mock/server.ts";
import { jmapCalls, renderApp } from "../../test/renderApp.tsx";
import { header } from "../../test/shell.ts";

// Monday 30 November 2026, 10:00 in Madrid.
const NOW = Date.parse("2026-11-30T09:00:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  localStorage.setItem("rustpost.settings", JSON.stringify({ displayTimeZone: "Europe/Madrid" }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openPage(sieve: MockServerOptions["sieve"] = {}, setup?: (server: ReturnType<typeof renderApp>["server"]) => void) {
  const user = userEvent.setup();
  const view = renderApp({ signedIn: true, server: { sieve, now: () => Date.now() } });
  setup?.(view.server);
  await screen.findByRole("listbox", { name: /Messages in Inbox/ });
  await user.click(header().getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByRole("dialog", { name: "Settings" });
  await user.click(await within(dialog).findByRole("button", { name: "Out of office" }));
  await within(dialog).findByRole("switch", { name: "Send automatic replies" });
  return { user, dialog, ...view };
}

describe("out of office", () => {
  it("turns on replies for a period, in the user's zone, with subject, message and interval", async () => {
    const { user, dialog, server } = await openPage();
    await user.click(within(dialog).getByRole("switch", { name: "Send automatic replies" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Only during this period" }));
    const start = within(dialog).getByLabelText("Start");
    const end = within(dialog).getByLabelText("End");
    await user.type(start, "2026-12-20T00:00");
    await user.type(end, "2027-01-04T00:00");
    await user.type(within(dialog).getByRole("textbox", { name: "Subject" }), "Away until 4 January");
    await user.type(within(dialog).getByRole("textbox", { name: "Message" }), "I am on holiday.");
    const interval = within(dialog).getByRole("spinbutton");
    await user.clear(interval);
    await user.type(interval, "3");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Automatic replies saved and turned on")).toBeInTheDocument();
    expect(server.sieve.vacation).toMatchObject({
      isEnabled: true,
      fromDate: "2026-12-19T23:00:00Z",
      toDate: "2027-01-03T23:00:00Z",
      subject: "Away until 4 January",
      textBody: "I am on holiday.",
      replyIntervalDays: 3,
    });
    const set = jmapCalls(server).find(([name]) => name === "VacationResponse/set")!;
    expect(set[1]).toMatchObject({ update: { singleton: { isEnabled: true } } });
  });

  it("checks the dates, the subject and the interval before saving", async () => {
    const { user, dialog, server } = await openPage();
    await user.click(within(dialog).getByRole("switch", { name: "Send automatic replies" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Only during this period" }));
    await user.type(within(dialog).getByLabelText("Start"), "2027-01-04T00:00");
    await user.type(within(dialog).getByLabelText("End"), "2026-12-20T00:00");
    const interval = within(dialog).getByRole("spinbutton");
    await user.clear(interval);
    await user.type(interval, "45");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByText("The end must be after the start.")).toBeInTheDocument();
    expect(within(dialog).getByText("Enter a number of days from 1 to 30.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("End")).toHaveFocus();
    expect(jmapCalls(server).some(([name]) => name === "VacationResponse/set")).toBe(false);
  });

  it("asks before leaving the page with unsaved changes", async () => {
    const { user, dialog } = await openPage();
    await user.click(within(dialog).getByRole("switch", { name: "Send automatic replies" }));
    await user.click(within(dialog).getByRole("button", { name: "Rules" }));
    const confirm = await screen.findByRole("dialog", { name: "Discard changes?" });
    await user.click(within(confirm).getByRole("button", { name: "Keep editing" }));
    expect(await within(dialog).findByRole("switch", { name: "Send automatic replies" })).toBeChecked();
    await user.keyboard("{Escape}");
    await user.click(within(await screen.findByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
  });

  it("shows the bar in Mail while replies go out, and turns them off from it", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true, server: { now: () => Date.now() } });
    server.sieve.setVacation({ isEnabled: true, fromDate: "2026-11-29T00:00:00Z", toDate: "2027-01-04T00:00:00Z" });
    const bar = await screen.findByRole("region", { name: "Automatic replies" });
    // en-US in jsdom: "January 4"; en-GB writes "4 January".
    expect(within(bar).getByText(/^Automatic replies are on until (4 January|January 4)$/)).toBeInTheDocument();
    // The account menu says the same.
    await user.click(header().getByRole("button", { name: /^Account:/ }));
    expect(await screen.findByRole("menuitem", { name: /Automatic replies On until (4 Jan|Jan 4)/ })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(within(bar).getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Automatic replies" })).toBeNull());
    expect(server.sieve.vacation.isEnabled).toBe(false);
  });

  it("has no bar before the period starts, and the menu says when it will", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true, server: { now: () => Date.now() } });
    server.sieve.setVacation({ isEnabled: true, fromDate: "2026-12-20T00:00:00Z", toDate: null });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(header().getByRole("button", { name: /^Account:/ }));
    expect(await screen.findByRole("menuitem", { name: /Automatic replies On from (20 Dec|Dec 20)/ })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Automatic replies" })).toBeNull();
  });

  it("is read-only while the filters are paused", async () => {
    const { dialog } = await openPage({ suspended: "Reply loop" });
    expect(within(dialog).getByText("An administrator paused your filters and automatic replies: Reply loop")).toBeInTheDocument();
    expect(within(dialog).getByRole("switch", { name: "Send automatic replies" })).toBeDisabled();
  });
});
