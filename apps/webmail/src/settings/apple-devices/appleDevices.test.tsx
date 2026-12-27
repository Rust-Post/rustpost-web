import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encode } from "uqr";
import { ME } from "../../mock/data.ts";
import { appleProfileUrl, type MockServerOptions } from "../../mock/server.ts";
import { renderApp } from "../../test/renderApp.tsx";
import { header } from "../../test/shell.ts";
import { QUIET_ZONE } from "./QrCode.tsx";

afterEach(() => vi.unstubAllGlobals());

async function openSettings(server: MockServerOptions = {}) {
  const user = userEvent.setup();
  renderApp({ signedIn: true, server });
  await screen.findByRole("listbox", { name: /Messages in Inbox/ });
  await user.click(header().getByRole("button", { name: "Settings" }));
  return { user, dialog: await screen.findByRole("dialog", { name: "Settings" }) };
}

/** The modules an SVG path of `M x y h w v1 h-w z` runs paints. */
function painted(path: string, size: number): boolean[][] {
  const grid = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  for (const [, x, y, width] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) grid[Number(y)]!.fill(true, Number(x), Number(x) + Number(width));
  return grid;
}

describe("iPhone and iPad settings", () => {
  it("offers the announced profile as a QR code and as a button", async () => {
    const { user, dialog } = await openSettings();
    await user.click(await within(dialog).findByRole("button", { name: "iPhone and iPad" }));
    const url = appleProfileUrl(ME.email, ME.name ?? "");

    const button = await within(dialog).findByRole("link", { name: "Download profile" });
    expect(button).toHaveAttribute("href", url);
    // With it, Safari saves the file instead of offering to install it.
    expect(button).not.toHaveAttribute("download");

    const code = within(dialog).getByRole("img", { name: "QR code to download the profile" });
    const expected = encode(url, { ecc: "M", border: QUIET_ZONE });
    expect(code).toHaveAttribute("viewBox", `0 0 ${expected.size} ${expected.size}`);
    expect(painted(code.querySelector("path")!.getAttribute("d")!, expected.size)).toEqual(expected.data);
  });

  it("says that the device calls the profile unsigned only when it is", async () => {
    const notice = /not signed or not verified/;
    const signed = await openSettings();
    await signed.user.click(await within(signed.dialog).findByRole("button", { name: "iPhone and iPad" }));
    await within(signed.dialog).findByRole("link", { name: "Download profile" });
    expect(within(signed.dialog).queryByText(notice)).not.toBeInTheDocument();
    cleanup();
    const unsigned = await openSettings({ appleProfile: "unsigned" });
    await unsigned.user.click(await within(unsigned.dialog).findByRole("button", { name: "iPhone and iPad" }));
    expect(await within(unsigned.dialog).findByText(notice)).toBeInTheDocument();
  });

  it("is not offered when the server announces no profile", async () => {
    const { dialog } = await openSettings({ appleProfile: false });
    await within(dialog).findByRole("button", { name: "Encryption" });
    expect(within(dialog).queryByRole("button", { name: "iPhone and iPad" })).not.toBeInTheDocument();
  });
});
