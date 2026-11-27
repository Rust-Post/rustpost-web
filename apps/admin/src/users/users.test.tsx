import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bodyRows, renderApp } from "../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

const ADMIN = "admin@rustpost.test";

describe("users list", () => {
  it("pages through the users with the server's cursors", async () => {
    const { user, requests } = renderApp({ signedInAs: ADMIN, path: "/users" });
    expect(await screen.findByText("1–25 of 40")).toBeInTheDocument();
    expect(bodyRows("Users")).toHaveLength(25);
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(await screen.findByText("26–40 of 40")).toBeInTheDocument();
    expect(bodyRows("Users")).toHaveLength(15);
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    const cursorRequest = requests().find((request) => request.startsWith("GET /api/admin/users?") && request.includes("cursor="));
    expect(cursorRequest).toMatch(/limit=25/);

    await user.click(screen.getByRole("button", { name: "Previous page" }));
    expect(await screen.findByText("1–25 of 40")).toBeInTheDocument();
    expect(within(bodyRows("Users")[0]!).getByText("admin@rustpost.test")).toBeInTheDocument();
  });

  it("searches by name or address, and filters by domain", async () => {
    const { user, requests } = renderApp({ signedInAs: ADMIN, path: "/users" });
    await screen.findByText("1–25 of 40");
    await user.type(screen.getByRole("searchbox", { name: "Search by name or address" }), "lucía");
    await waitFor(() => expect(bodyRows("Users")).toHaveLength(1));
    expect(screen.getByText("lucia@example.org")).toBeInTheDocument();
    expect(requests().some((request) => request.includes("q=luc%C3%ADa"))).toBe(true);

    await user.clear(screen.getByRole("searchbox", { name: "Search by name or address" }));
    await screen.findByText("1–25 of 40");
    await user.click(screen.getByRole("combobox", { name: "Domain" }));
    await user.click(await screen.findByRole("option", { name: "acme.example" }));
    expect(await screen.findByText("1–15 of 15")).toBeInTheDocument();
    for (const row of bodyRows("Users")) expect(row).toHaveTextContent("@acme.example");
  });
});

describe("create user", () => {
  it("validates in the form, then shows the server's field errors under the fields", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/users" });
    await screen.findByText("1–25 of 40");
    await user.click(screen.getByRole("button", { name: "Add user" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a user" });

    await user.click(within(dialog).getByRole("button", { name: "Add user" }));
    expect(within(dialog).getByText("Enter the part before the @.")).toBeInTheDocument();
    expect(within(dialog).getByText("Enter a display name.")).toBeInTheDocument();
    expect(within(dialog).getByText("Enter a password or generate one.")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST" && String(init.body).includes("address"))).toBe(false);

    await user.type(within(dialog).getByLabelText("Address"), "ana");
    await user.click(within(dialog).getByRole("combobox", { name: "Domain" }));
    await user.click(await screen.findByRole("option", { name: "example.org" }));
    await user.type(within(dialog).getByLabelText("Display name"), "Another Ana");
    await user.type(within(dialog).getByLabelText("Password"), "short");
    expect(within(dialog).getByText("Too short: use at least 10 characters.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Generate" }));
    expect((within(dialog).getByLabelText("Password") as HTMLInputElement).value).toHaveLength(20);
    await user.click(within(dialog).getByRole("button", { name: "Add user" }));

    expect(await within(dialog).findByText("Already used by a user or an alias.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Address")).toHaveAttribute("aria-invalid", "true");
    const post = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith("/api/admin/users") && init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ address: "ana@example.org", displayName: "Another Ana", quotaBytes: null });

    await user.clear(within(dialog).getByLabelText("Address"));
    await user.type(within(dialog).getByLabelText("Address"), "ana.two");
    await user.type(within(dialog).getByLabelText("Quota"), "2");
    await user.click(within(dialog).getByRole("checkbox", { name: "example.org" }));
    await user.click(within(dialog).getByRole("button", { name: "Add user" }));
    expect(await screen.findByRole("heading", { name: /Another Ana/ })).toBeInTheDocument();
    expect(screen.getByText("ana.two@example.org created.")).toBeInTheDocument();
    const created = fetchMock.mock.calls.filter(([url, init]) => String(url).endsWith("/api/admin/users") && init?.method === "POST").at(-1);
    expect(JSON.parse(String(created?.[1]?.body))).toMatchObject({
      address: "ana.two@example.org",
      quotaBytes: 2 * 1024 ** 3,
      grants: [{ role: "domain_admin", scope: "example.org" }],
    });
  });
});

describe("user detail", () => {
  it("disables and enables an account", async () => {
    const { user, fetchMock } = renderApp({ signedInAs: ADMIN, path: "/users" });
    await screen.findByText("1–25 of 40");
    await user.click(screen.getByRole("link", { name: "Ana Souza" }));
    expect(await screen.findByRole("heading", { name: /Ana Souza/ })).toBeInTheDocument();
    expect(screen.getByText("This account is active")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Disable account" }));
    const dialog = await screen.findByRole("dialog", { name: "Disable ana@example.org?" });
    await user.click(within(dialog).getByRole("button", { name: "Disable" }));
    expect(await screen.findByText("This account is disabled")).toBeInTheDocument();
    expect(screen.getByText("ana@example.org is disabled.")).toBeInTheDocument();
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ disabled: true });
    expect(new Headers(patch?.[1]?.headers).get("X-RustPost-Request")).toBe("1");

    await user.click(await screen.findByRole("button", { name: "Enable account" }));
    expect(await screen.findByText("This account is active")).toBeInTheDocument();
  });

  it("adds and removes an alias, and protects the primary address", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/users" });
    await screen.findByText("1–25 of 40");
    await user.click(screen.getByRole("link", { name: "Ana Souza" }));
    const list = await screen.findByRole("list", { name: "Addresses" });
    expect(within(list).getByLabelText("Primary address, can't be removed")).toBeInTheDocument();
    expect(within(list).queryByRole("button", { name: "Remove ana@example.org" })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText("Alias"), "ana.souza");
    await user.click(screen.getByRole("button", { name: "Add alias" }));
    expect(await within(list).findByText("ana.souza@example.org")).toBeInTheDocument();

    await user.click(within(list).getByRole("button", { name: "Remove info@example.org" }));
    await waitFor(() => expect(within(list).queryByText("info@example.org")).not.toBeInTheDocument());
  });

  it("refuses to remove your own server admin role", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/users/0193a4c2-7a01-7025-8083-00009e3779b1" });
    expect(await screen.findByRole("heading", { name: /Alex Moreno/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete user" })).toBeDisabled();
    await user.click(screen.getByRole("switch", { name: /Server administrator/ }));
    await user.click(screen.getByRole("button", { name: "Save roles" }));
    expect(await screen.findByText(/without a server administrator\. Ask another/)).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Server administrator/ })).toBeChecked();
  });

  it("deletes a user only after typing the address", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/users" });
    await screen.findByText("1–25 of 40");
    await user.click(screen.getByRole("link", { name: "Bruno Costa" }));
    await user.click(await screen.findByRole("button", { name: "Delete user" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete bruno@example.org?" });
    const confirm = within(dialog).getByRole("button", { name: "Delete user and mail" });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Type bruno@example.org to confirm"), "bruno@example.org");
    await user.click(confirm);
    expect(await screen.findByText("1–25 of 39")).toBeInTheDocument();
  });
});
