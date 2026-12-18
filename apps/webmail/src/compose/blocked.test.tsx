import { waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../test/renderApp.tsx";

afterEach(() => vi.unstubAllGlobals());

const composer = () => document.querySelector<HTMLElement>("[data-composer]")!;

describe("composer: blocked attachments", () => {
  // One wiring test: the mock's refusal reaches the composer as the server's data. The texts are covered in
  // mail/errors.test.ts. Every query looks inside the smallest container (CI runners are slow).
  it("names the file inside an archive, from the refusal's data", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true });
    // The folders' navigation, found without a role query over the whole screen.
    const folders = await waitFor(() => document.querySelector<HTMLElement>('nav[aria-label="Folders"]') ?? Promise.reject(new Error("no folders yet")));
    await user.click(within(folders).getByRole("button", { name: "New message" }));
    await waitFor(() => expect(composer()).toBeTruthy());
    const root = composer();
    await user.type(within(root).getByRole("combobox", { name: "To" }), "ana@example.org{Enter}");
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Photos");
    await user.upload(root.querySelector<HTMLInputElement>("input[type=file]")!, new File(["x"], "photos-with-run.js.zip", { type: "application/zip" }));
    await waitFor(() => expect(within(root).getByRole("button", { name: "Send" })).toBeEnabled());
    await user.click(within(root).getByRole("button", { name: "Send" }));
    expect(
      await within(root).findByText('The message was not sent: "⁨run.js⁩", inside "⁨photos-with-run.js.zip⁩", is a type of file that isn\'t allowed, such as a program or a script. Remove "⁨photos-with-run.js.zip⁩" and send again.'),
    ).toBeInTheDocument();
    // A long name wraps anywhere, instead of running out of the composer.
    const message = within(root).getByText(/inside "/).closest(".MuiAlert-message")!;
    expect(getComputedStyle(message).overflowWrap).toBe("anywhere");
  });
});
