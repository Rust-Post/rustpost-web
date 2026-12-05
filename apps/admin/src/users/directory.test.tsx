import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bodyRows, renderApp } from "../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

const ADMIN = "admin@rustpost.test";

function patches(fetchMock: ReturnType<typeof renderApp>["fetchMock"]) {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH").map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
}

async function openUser(address: string) {
  const id = renderApp({ signedInAs: ADMIN, path: "/" }).server.users.find((candidate) => candidate.address === address)!.id;
  cleanup();
  vi.unstubAllGlobals();
  const app = renderApp({ signedInAs: ADMIN, path: `/users/${id}` });
  const section = await screen.findByRole("region", { name: "Name and directory" });
  return { ...app, section };
}

describe("directory section of a user", () => {
  it("shows what an administrator filled in and saves only the fields that changed", async () => {
    const { user, fetchMock, section } = await openUser("lucia@example.org");
    expect(within(section).getByRole("switch", { name: "Show in the global address list" })).toBeChecked();
    expect(within(section).getByText("Hidden users can still receive mail and sign in; other users cannot find them in the directory.")).toBeInTheDocument();
    expect(within(section).getByLabelText("Given name")).toHaveValue("Lucía");
    expect(within(section).getByLabelText("Work phone")).toHaveAttribute("dir", "ltr");
    const save = within(section).getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    await user.clear(within(section).getByLabelText("Job title"));
    await user.type(within(section).getByLabelText("Job title"), "Head of sales");
    await user.clear(within(section).getByLabelText("Mobile"));
    await user.click(save);
    expect(await screen.findByText("Name and directory details saved.")).toBeInTheDocument();
    expect(patches(fetchMock)).toEqual([{ directory: { title: "Head of sales", mobilePhone: null } }]);
    // The section starts again from the saved user.
    const saved = screen.getByRole("region", { name: "Name and directory" });
    expect(within(saved).getByLabelText("Mobile")).toHaveValue("");
    expect(within(saved).getByLabelText("Job title")).toHaveValue("Head of sales");
    await waitFor(() => expect(within(saved).getByRole("button", { name: "Save" })).toBeDisabled());
  });

  it("saves the display name and directory fields in one request", async () => {
    const { user, fetchMock, section, server } = await openUser("lucia@example.org");
    const name = within(section).getByLabelText("Display name");
    const before = server.users.find((candidate) => candidate.address === "lucia@example.org")!.displayName;
    expect(name).toHaveValue(before);
    await user.clear(name);
    await user.type(name, "Lucía Fernández Ruiz");
    await user.clear(within(section).getByLabelText("Surname"));
    await user.type(within(section).getByLabelText("Surname"), "Fernández Ruiz");
    await user.click(within(section).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Name and directory details saved.")).toBeInTheDocument();
    expect(patches(fetchMock)).toEqual([{ displayName: "Lucía Fernández Ruiz", directory: { surname: "Fernández Ruiz" } }]);
    expect(server.users.find((candidate) => candidate.address === "lucia@example.org")!.displayName).toBe("Lucía Fernández Ruiz");
  });

  it("asks for a display name before saving", async () => {
    const { user, fetchMock, section } = await openUser("lucia@example.org");
    await user.clear(within(section).getByLabelText("Display name"));
    await user.click(within(section).getByRole("button", { name: "Save" }));
    expect(await within(section).findByText("Enter a display name.")).toBeInTheDocument();
    expect(within(section).getByLabelText("Display name")).toHaveAttribute("aria-invalid", "true");
    expect(patches(fetchMock)).toEqual([]);
  });

  it("hides a user from the directory with the switch", async () => {
    const { user, fetchMock, section, server } = await openUser("ana@example.org");
    await user.click(within(section).getByRole("switch", { name: "Show in the global address list" }));
    await user.click(within(section).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Name and directory details saved.")).toBeInTheDocument();
    expect(patches(fetchMock)).toEqual([{ directory: { hidden: true } }]);
    expect(server.users.find((candidate) => candidate.address === "ana@example.org")?.directory.hidden).toBe(true);
  });

  it("shows the server's phone error under the work phone", async () => {
    const { user, section } = await openUser("bruno@example.org");
    await user.type(within(section).getByLabelText("Work phone"), "call me maybe");
    await user.click(within(section).getByRole("button", { name: "Save" }));
    expect(await within(section).findByText("Use digits, spaces and + ( ) - . / only, at most 40 characters.")).toBeInTheDocument();
    expect(within(section).getByLabelText("Work phone")).toHaveAttribute("aria-invalid", "true");
    expect(within(section).queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("directory in the users list", () => {
  it("marks hidden users and filters by directory visibility", async () => {
    const { user, requests } = renderApp({ signedInAs: ADMIN, path: "/users" });
    await screen.findByText("1–25 of 40");
    const backup = bodyRows("Users").find((row) => within(row).queryByText("backup@rustpost.test"))!;
    expect(within(backup).getAllByText("Hidden from directory").length).toBeGreaterThan(0);
    const ana = bodyRows("Users").find((row) => within(row).queryByText("ana@example.org"))!;
    expect(within(ana).queryByText("Hidden from directory")).not.toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: "Directory" }));
    await user.click(await screen.findByRole("option", { name: "Hidden from directory" }));
    expect(await screen.findByText("1–3 of 3")).toBeInTheDocument();
    expect(requests().some((request) => request.startsWith("GET /api/admin/users?") && request.includes("directory=hidden"))).toBe(true);
    for (const row of bodyRows("Users")) expect(within(row).getAllByText("Hidden from directory").length).toBeGreaterThan(0);
  });
});

describe("directory validation in the mock API", () => {
  it("follows section 6.1: kept fields, clearing, lengths, phones and booleans", async () => {
    const { server } = renderApp({ signedInAs: ADMIN, path: "/users" });
    const id = server.users.find((candidate) => candidate.address === "jonas@rustpost.test")!.id;
    const patch = async (directory: unknown) => {
      const response = await server.handle(`/api/admin/users/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-RustPost-Request": "1" },
        body: JSON.stringify({ directory }),
      });
      return { status: response!.status, body: (await response!.json()) as { directory?: Record<string, unknown>; errors?: unknown[] } };
    };
    const ok = await patch({ department: "", title: "SRE" });
    expect(ok.status).toBe(200);
    expect(ok.body.directory).toMatchObject({ department: null, title: "SRE", givenName: "Jonas", workPhone: "+46 8 123 456 00" });
    const bad = await patch({ title: "x".repeat(101), workPhone: "12#4", hidden: "yes", surname: "a\u0007b" });
    expect(bad.status).toBe(422);
    expect(bad.body.errors).toEqual(
      expect.arrayContaining([
        { field: "directory.title", code: "value.invalid" },
        { field: "directory.workPhone", code: "phone.invalid" },
        { field: "directory.hidden", code: "value.invalid" },
        { field: "directory.surname", code: "value.invalid" },
      ]),
    );
    expect(server.users.find((candidate) => candidate.id === id)!.directory.title).toBe("SRE");
  });
});
