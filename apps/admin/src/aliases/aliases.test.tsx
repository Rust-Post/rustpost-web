import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bodyRows, problem, renderApp } from "../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

const ADMIN = "admin@rustmail.test";

describe("aliases", () => {
  it("creates an alias for a user picked by search", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/aliases" });
    expect(await screen.findByText("1–11 of 11")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add alias" }));
    const dialog = await screen.findByRole("dialog", { name: "Add an alias" });

    await user.click(within(dialog).getByRole("button", { name: "Add alias" }));
    expect(within(dialog).getByText("Choose the user who receives the mail.")).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText("Alias"), "team");
    await user.click(within(dialog).getByRole("combobox", { name: "Domain" }));
    await user.click(await screen.findByRole("option", { name: "example.org" }));
    await user.type(within(dialog).getByRole("combobox", { name: "Delivers to" }), "bruno");
    await user.click(await screen.findByRole("option", { name: /bruno@example\.org/ }));
    await user.click(within(dialog).getByRole("button", { name: "Add alias" }));

    expect(await screen.findByText("team@example.org now delivers to bruno@example.org.")).toBeInTheDocument();
    expect(await screen.findByText("1–12 of 12")).toBeInTheDocument();
    const post = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith("/api/admin/aliases") && init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ address: "team@example.org", userId: expect.stringMatching(/^0193/) });
  });

  it("shows the server's error when the alias address is taken", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/aliases" });
    await screen.findByText("1–11 of 11");
    await user.click(screen.getByRole("button", { name: "Add alias" }));
    const dialog = await screen.findByRole("dialog", { name: "Add an alias" });
    await user.type(within(dialog).getByLabelText("Alias"), "admin");
    await user.click(within(dialog).getByRole("combobox", { name: "Domain" }));
    await user.click(await screen.findByRole("option", { name: "rustmail.test" }));
    await user.type(within(dialog).getByRole("combobox", { name: "Delivers to" }), "jonas");
    await user.click(await screen.findByRole("option", { name: /jonas@rustmail\.test/ }));
    await user.click(within(dialog).getByRole("button", { name: "Add alias" }));
    expect(await within(dialog).findByText("Already used by a user or an alias.")).toBeInTheDocument();
  });

  it("deletes an alias after confirmation", async () => {
    const { user, requests } = renderApp({ signedInAs: ADMIN, path: "/aliases" });
    await screen.findByText("1–11 of 11");
    await user.click(screen.getByRole("button", { name: "Remove press@example.org" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove press@example.org?" });
    await user.click(within(dialog).getByRole("button", { name: "Remove alias" }));
    expect(await screen.findByText("1–10 of 10")).toBeInTheDocument();
    expect(screen.queryByText("press@example.org")).not.toBeInTheDocument();
    expect(requests()).toContain("DELETE /api/admin/aliases/press%40example.org");
  });

  it("explains that a primary address can't be removed (409 alias.primary)", async () => {
    const { user } = renderApp({
      signedInAs: ADMIN,
      path: "/aliases",
      intercept: (url, init) => (init.method === "DELETE" && url.includes("sales") ? problem(409, "alias.primary") : null),
    });
    await screen.findByText("1–11 of 11");
    expect(screen.getByText(/primary addresses aren't listed here and can't be removed/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove sales@example.org" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove sales@example.org?" });
    await user.click(within(dialog).getByRole("button", { name: "Remove alias" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("This is a primary address");
    expect(alert).toHaveTextContent("To stop mail to it, disable or delete the user.");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(bodyRows("Aliases")).toHaveLength(11));
  });
});
