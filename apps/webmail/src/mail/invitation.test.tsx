import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_ID } from "../mock/data.ts";
import { jmapCalls, renderApp } from "../test/renderApp.tsx";

const NOW = Date.parse("2026-12-02T11:00:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  localStorage.setItem("rustpost.settings", JSON.stringify({ displayTimeZone: "Europe/Madrid", hourCycle: "h23", weekStart: "monday" }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  const user = userEvent.setup();
  const view = renderApp({ signedIn: true, server: { now: () => Date.now(), calendarZone: "Europe/Madrid" } });
  return { user, ...view };
}

async function open(user: ReturnType<typeof userEvent.setup>, subject: RegExp) {
  const list = await screen.findByRole("listbox", { name: /Messages in/ });
  await user.click(await within(list).findByRole("option", { name: subject }));
  return screen.findByRole("region", { name: /^Invitation: / });
}

describe("invitation banner", () => {
  it("answers a new, verified invitation and can change the answer", async () => {
    const { user, server } = setup();
    const banner = await open(user, /Invitation: Quarterly planning/);
    expect(within(banner).getByRole("heading", { name: "Quarterly planning with Acme Iberia" })).toBeInTheDocument();
    expect(within(banner).getByText("Tuesday, December 1, 11:30 – 12:30")).toBeInTheDocument();
    expect(within(banner).getByText("Acme Iberia, Calle Colón 12, Valencia")).toBeInTheDocument();
    expect(within(banner).getByText("Organizer: Lucía Fernández")).toBeInTheDocument();
    // The user has the design review then.
    expect(await within(banner).findByText("You have something else then: Design review: calendar sharing.")).toBeInTheDocument();
    expect(within(banner).queryByText(/could not be verified/)).not.toBeInTheDocument();
    expect(within(banner).queryByRole("button", { name: "View in calendar" })).not.toBeInTheDocument();

    await user.click(within(banner).getByRole("button", { name: "Accept" }));
    expect(await within(banner).findByText("Accepted")).toBeInTheDocument();
    const act = jmapCalls(server).find(([name]) => name === "CalendarInvite/act")!;
    expect(act[1]).toEqual({ accountId: ACCOUNT_ID, emailId: "Ecal01", action: "accept" });
    expect(server.calendar.eventsOf(ACCOUNT_ID).some((event) => event.uid === "quarterly-planning@acme-iberia.es")).toBe(true);
    expect(within(banner).getByRole("button", { name: "View in calendar" })).toBeInTheDocument();
    await user.click(within(banner).getByRole("button", { name: "Change" }));
    expect(within(banner).getByRole("button", { name: "Accept" })).toHaveAttribute("aria-pressed", "true");
    await user.click(within(banner).getByRole("button", { name: "Decline" }));
    expect(await within(banner).findByText("Declined")).toBeInTheDocument();
  });

  it("warns about an unverified sender", async () => {
    const { user } = setup();
    const banner = await open(user, /Webinar: securing your mail server/);
    expect(within(banner).getByText("This sender could not be verified. Answer only if you expected this invitation.")).toBeInTheDocument();
    expect(within(banner).getByRole("button", { name: "Tentative" })).toBeInTheDocument();
  });

  it("shows the latest version of an updated invitation", async () => {
    const { user } = setup();
    const banner = await open(user, /^Priya Natarajan.*Invitation: Quillfern roadmap review/);
    expect(within(banner).getByText("This invitation was updated: showing the latest.")).toBeInTheDocument();
    expect(await within(banner).findByText("Friday, December 4, 12:00 – 13:00")).toBeInTheDocument();
    expect(within(banner).getByText("Your answer: Accepted")).toBeInTheDocument();
  });

  it("applies or removes a cancellation", async () => {
    const { user, server } = setup();
    const banner = await open(user, /Cancelled: Brindlemoor sync/);
    expect(within(banner).getByText("This event was cancelled.")).toBeInTheDocument();
    await user.click(within(banner).getByRole("button", { name: "Remove from calendar" }));
    expect(await within(banner).findByText("Removed from your calendar")).toBeInTheDocument();
    expect(server.calendar.eventsOf(ACCOUNT_ID).some((event) => event.uid === "brindlemoor-sync@brindlemoor.example")).toBe(false);
  });

  it("says a cancellation of an event not in the calendar needs nothing", async () => {
    const { user } = setup();
    const banner = await open(user, /Cancelled: Wrenhollow retro/);
    expect(within(banner).getByText("This event was cancelled.")).toBeInTheDocument();
    expect(within(banner).queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows answers: one already applied, one to apply by hand", async () => {
    const { user } = setup();
    let banner = await open(user, /^Ana García.*Accepted: Design review/);
    expect(within(banner).getByText("Ana García accepted.")).toBeInTheDocument();
    expect(within(banner).getByText("Your calendar already shows this answer.")).toBeInTheDocument();
    expect(within(banner).queryByRole("button", { name: "Update my calendar" })).not.toBeInTheDocument();

    banner = await open(user, /Tentatively accepted: Design review/);
    expect(within(banner).getByText("Daniel Okafor tentatively accepted.")).toBeInTheDocument();
    expect(within(banner).getByText(/could not be verified/)).toBeInTheDocument();
    await user.click(within(banner).getByRole("button", { name: "Update my calendar" }));
    expect(await within(banner).findByText("Your calendar is updated")).toBeInTheDocument();
  });

  it("explains an invitation for someone else and one in Junk", async () => {
    const { user } = setup();
    let banner = await open(user, /Fwd: Invitation: Wrenhollow architecture review/);
    expect(within(banner).getByText("This invitation is not addressed to you.")).toBeInTheDocument();
    expect(within(banner).queryByRole("button")).not.toBeInTheDocument();

    await user.click(screen.getByRole("treeitem", { name: /^Junk/ }));
    banner = await open(user, /Exclusive VIP gala/);
    expect(within(banner).getByText("This message is in Junk; move it to respond.")).toBeInTheDocument();
    expect(within(banner).queryByRole("button", { name: "Accept" })).not.toBeInTheDocument();
  });

  it("opens the event in the calendar", async () => {
    const { user } = setup();
    const banner = await open(user, /^Ana García.*Invitation: Team offsite planning/);
    expect(within(banner).getByRole("button", { name: "Accept" })).toBeInTheDocument();
    await user.click(within(banner).getByRole("button", { name: "View in calendar" }));
    const popover = await screen.findByRole("dialog", { name: "Team offsite planning" });
    expect(within(popover).getByText("Will you attend?")).toBeInTheDocument();
    await user.click(within(popover).getByRole("button", { name: "Tentative" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Team offsite planning, .*tentative/ })).toBeInTheDocument());
  });
});
