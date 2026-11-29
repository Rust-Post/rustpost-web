import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bodyRows, renderApp } from "../test/renderApp.tsx";
import { zoneFile } from "./zone.ts";

afterEach(() => vi.unstubAllGlobals());

const ADMIN = "admin@rustpost.test";

describe("domains", () => {
  it("lists domains with their counts", async () => {
    renderApp({ signedInAs: ADMIN, path: "/domains" });
    await waitFor(() => expect(bodyRows("Domains")).toHaveLength(3));
    const row = bodyRows("Domains").find((candidate) => candidate.textContent?.includes("example.org"))!;
    expect(within(row).getByText("20")).toBeInTheDocument();
    expect(within(row).getByText("4")).toBeInTheDocument();
  });

  it("explains why a domain that still has users can't be deleted", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains" });
    await user.click(await screen.findByRole("button", { name: "Delete example.org" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete example.org?" });
    await user.click(within(dialog).getByRole("button", { name: "Delete domain" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("example.org isn't empty");
    expect(alert).toHaveTextContent("It still has 20 users and 4 aliases.");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(bodyRows("Domains")).toHaveLength(3));
  });

  it("adds a domain, shows its DNS records, then deletes it", async () => {
    const { user } = renderApp({ signedInAs: ADMIN, path: "/domains" });
    // user-event installs a clipboard stub; watch what the page writes to it.
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    await user.click(await screen.findByRole("button", { name: "Add domain" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a domain" });
    await user.type(within(dialog).getByLabelText("Domain name"), "not a domain");
    await user.click(within(dialog).getByRole("button", { name: "Add domain" }));
    expect(within(dialog).getByText("Enter a domain name such as example.org.")).toBeInTheDocument();

    await user.clear(within(dialog).getByLabelText("Domain name"));
    await user.type(within(dialog).getByLabelText("Domain name"), "example.org");
    await user.click(within(dialog).getByRole("button", { name: "Add domain" }));
    expect(await within(dialog).findByText("This domain has already been added.")).toBeInTheDocument();

    await user.clear(within(dialog).getByLabelText("Domain name"));
    await user.type(within(dialog).getByLabelText("Domain name"), "New.Example.");
    await user.click(within(dialog).getByRole("button", { name: "Add domain" }));
    expect(await screen.findByRole("heading", { name: "new.example" })).toBeInTheDocument();
    // Nothing is published for a new domain: every record is missing.
    const table = await screen.findByRole("list", { name: "Required for mail" });
    expect(within(table).getByText("_dmarc.new.example.")).toBeInTheDocument();
    expect(within(table).getAllByText("Required")).toHaveLength(4);
    expect(within(table).getAllByText("Missing")).toHaveLength(5);
    expect(screen.getByText("0 of 4 required records are correct")).toBeInTheDocument();
    expect(screen.getByText("Mail delivery", { selector: "dt" })).toBeInTheDocument();

    await user.click(within(table).getByRole("button", { name: "Copy value of MX record new.example." }));
    expect(writeText).toHaveBeenLastCalledWith("10 mail.rustpost.test.");
    await user.click(screen.getByRole("button", { name: "Copy all as zone file" }));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining('_dmarc.new.example.'));

    await user.click(screen.getByRole("button", { name: "Delete domain" }));
    const confirm = await screen.findByRole("dialog", { name: "Delete new.example?" });
    await user.click(within(confirm).getByRole("button", { name: "Delete domain" }));
    expect(await screen.findByText("new.example deleted.")).toBeInTheDocument();
    await waitFor(() => expect(bodyRows("Domains")).toHaveLength(3));
  });
});

describe("zone file", () => {
  it("quotes TXT data and aligns the columns", () => {
    const text = zoneFile("example.org", [
      { type: "MX", name: "example.org.", value: "10 mail.example.org.", purpose: "mx", required: true },
      { type: "TXT", name: "_dmarc.example.org.", value: 'v=DMARC1; p="x"', purpose: "dmarc", required: true },
    ]);
    expect(text).toBe(
      [
        "; example.org",
        "example.org.         3600  IN  MX   10 mail.example.org.",
        '_dmarc.example.org.  3600  IN  TXT  "v=DMARC1; p=\\"x\\""',
        "",
      ].join("\n"),
    );
  });

  it("says what to do for DNSSEC instead of writing an empty DS record", () => {
    const text = zoneFile(
      "example.org",
      [
        { type: "MX", name: "example.org.", value: "10 mail.example.org.", purpose: "mx", required: true },
        { type: "DS", name: "example.org.", value: "", purpose: "dnssec", required: false },
      ],
      "firmar la zona",
    );
    expect(text).toBe(["; example.org", "example.org.  3600  IN  MX  10 mail.example.org.", "; example.org. DS: firmar la zona", ""].join("\n"));
  });

  it("splits long TXT data into 255-character strings", () => {
    const text = zoneFile("example.org", [{ type: "TXT", name: "k._domainkey.example.org.", value: "a".repeat(300), purpose: "dkim", required: true }]);
    expect(text).toContain(`"${"a".repeat(255)}" "${"a".repeat(45)}"`);
  });
});
