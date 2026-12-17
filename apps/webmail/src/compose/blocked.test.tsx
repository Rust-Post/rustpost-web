import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

const composer = () => document.querySelector<HTMLElement>("[data-composer]")!;

/** Sends a message with this file; every query looks inside the smallest container (CI runners are slow). */
async function sendWith(fileName: string) {
  const user = userEvent.setup();
  renderApp({ signedIn: true });
  const folders = await screen.findByRole("navigation", { name: "Folders" });
  await user.click(within(folders).getByRole("button", { name: "New message" }));
  await waitFor(() => expect(composer()).toBeTruthy());
  const root = composer();
  await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
  await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Invoice");
  await user.upload(root.querySelector<HTMLInputElement>("input[type=file]")!, new File(["x"], fileName, { type: "application/octet-stream" }));
  await waitFor(() => expect(within(root).getByRole("button", { name: "Send" })).toBeEnabled());
  await user.click(within(root).getByRole("button", { name: "Send" }));
  return root;
}

describe("composer: blocked attachments", () => {
  it("names the file whose type the server refuses", async () => {
    const root = await sendWith("factura.pdf.exe");
    expect(
      await within(root).findByText(
        'The message was not sent: "factura.pdf.exe" is a type of file that isn\'t allowed, such as a program or a script. Remove it and send again.',
      ),
    ).toBeInTheDocument();
  });

  it("names the password-protected archive the server refuses", async () => {
    const root = await sendWith("locked-payslip.zip");
    expect(await within(root).findByText(/"locked-payslip.zip" is a password-protected archive/)).toBeInTheDocument();
  });

  it("names the file inside an archive, and the archive to remove", async () => {
    const root = await sendWith("photos-with-run.js.zip");
    expect(await within(root).findByText(/"run.js", inside "photos-with-run.js.zip", is a type of file that isn't allowed/)).toBeInTheDocument();
  });

  it("says an archive could not be checked, not that the account may not send", async () => {
    const root = await sendWith("damaged-scan.zip");
    const text = await within(root).findByText(/"damaged-scan.zip" couldn't be checked for dangerous files/);
    expect(text.textContent).not.toMatch(/not allowed to send/);
  });
});
