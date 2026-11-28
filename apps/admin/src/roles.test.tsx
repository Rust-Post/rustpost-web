import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bodyRows, renderApp } from "./test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

const DOMAIN_ADMIN = "lucia@example.org";

describe("role-aware interface", () => {
  it("shows a domain admin only their domain, without domain management", async () => {
    const { requests } = renderApp({ signedInAs: DOMAIN_ADMIN, path: "/domains" });
    await waitFor(() => expect(bodyRows("Domains")).toHaveLength(1));
    const row = bodyRows("Domains")[0]!;
    expect(row).toHaveTextContent("example.org");
    expect(await within(row).findByText("20")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add domain" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Delete / })).not.toBeInTheDocument();
    // The domain list endpoint is for server admins; the console doesn't call it.
    expect(requests().some((request) => request.startsWith("GET /api/admin/domains?"))).toBe(false);
  });

  it("lets a domain admin see their DNS records but not other domains", async () => {
    const { user } = renderApp({ signedInAs: DOMAIN_ADMIN, path: "/domains/example.org" });
    expect(await screen.findByRole("list", { name: "Required for mail" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete domain" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "Overview" }));
    expect(await screen.findByText(/These numbers cover the domains you manage/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Add a domain" })).not.toBeInTheDocument();
  });

  it("hides other domains' pages from a domain admin", async () => {
    renderApp({ signedInAs: DOMAIN_ADMIN, path: "/domains/acme.example" });
    expect(await screen.findByText("Page not found")).toBeInTheDocument();
  });

  it("limits a domain admin's users to their domain and hides grant editing", async () => {
    const { user } = renderApp({ signedInAs: DOMAIN_ADMIN, path: "/users" });
    expect(await screen.findByText("1–20 of 20")).toBeInTheDocument();
    for (const row of bodyRows("Users")) expect(row).toHaveTextContent("@example.org");
    expect(screen.queryByRole("combobox", { name: "Domain" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add user" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a user" });
    expect(within(dialog).queryByText("Admin roles")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await user.click(await screen.findByRole("link", { name: "Omar Farouk" }));
    expect(await screen.findByText("Only a server administrator can change admin roles.")).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: /Server administrator/ })).not.toBeInTheDocument();
  });

  it("tells a domain admin when a user holds admin roles beyond their domains", async () => {
    // Kenji administers acme.example; Felix (acme.example) also administers example.org.
    const { user } = renderApp({ signedInAs: "kenji@acme.example", path: "/users" });
    expect(await screen.findByText("1–15 of 15")).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "Amara Okafor" }));
    expect(await screen.findByRole("heading", { name: /Amara Okafor/ })).toBeInTheDocument();
    expect(screen.queryByText(/holds admin roles outside the domains you manage/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete user" })).toBeEnabled();

    await user.click(within(screen.getByRole("navigation", { name: "Admin sections" })).getByRole("link", { name: "Users" }));
    await user.click(await screen.findByRole("link", { name: "Felix Berg" }));
    expect(await screen.findByText(/holds admin roles outside the domains you manage/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete user" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Disable account" })).toBeDisabled();
  });

  it("answers 404 for unknown and 403 for foreign items, as the server does", async () => {
    const { server } = renderApp({ signedInAs: DOMAIN_ADMIN, path: "/users" });
    await screen.findByText("1–20 of 20");
    const status = async (method: string, path: string, body?: unknown) =>
      (await server.handle(path, { method, headers: { "X-RustPost-Request": "1", "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }))!.status;
    expect(await status("GET", "/api/admin/users/nope")).toBe(404);
    expect(await status("GET", "/api/admin/users/0193a4c2-7a01-7025-8083-00009e3779b1")).toBe(403);
    expect(await status("GET", "/api/admin/domains/nope.example")).toBe(404);
    expect(await status("GET", "/api/admin/domains/acme.example/dns")).toBe(403);
    expect(await status("DELETE", "/api/admin/aliases/nobody@example.org")).toBe(404);
    expect(await status("DELETE", "/api/admin/aliases/support@acme.example")).toBe(403);
    expect(await status("GET", "/api/admin/users?limit=0")).toBe(422);
    const answer = await server.handle("/api/admin/users?limit=9999", {});
    expect((await answer!.json()).items).toHaveLength(20);
  });

  it("gives a server admin grant editing and domain management", async () => {
    renderApp({ signedInAs: "priya@rustpost.test", path: "/domains" });
    expect(await screen.findByRole("button", { name: "Add domain" })).toBeInTheDocument();
    await waitFor(() => expect(bodyRows("Domains")).toHaveLength(3));
  });
});
