import { render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n/i18n.tsx";
import { ThemeRoot } from "../theme/ThemeRoot.tsx";
import { AttachmentList } from "./AttachmentList.tsx";
import type { DraftAttachment } from "./draft.ts";

const part = (name: string, size: number, extra: Partial<DraftAttachment> = {}): DraftAttachment => ({ key: name, name, type: "application/pdf", size, status: "ready", loaded: size, inline: false, ...extra });

async function renderList(attachments: DraftAttachment[], totalBytes: number, waiting = 0, onRetry: (key: string) => void = () => {}, sealed: { encrypt: boolean } | null = null) {
  render(
    <LocaleProvider>
      <ThemeRoot>
        <AttachmentList attachments={attachments} maxBytes={50_000_000} totalBytes={totalBytes} maxTotalBytes={50_000_000} waiting={waiting} sealed={sealed} onRemove={() => {}} onRetry={onRetry} />
      </ThemeRoot>
    </LocaleProvider>,
  );
  // The catalog loads first.
  await screen.findByRole("status");
  return screen.queryByRole("list", { name: "Attachments" });
}

it("says the parts are over the limit even with one file listed (an image brought back into the body)", async () => {
  // 45 MB listed, and a 10 MB image in the body that is not.
  const list = await renderList([part("plan.pdf", 45_000_000)], 55_000_000);
  expect(list).toHaveAccessibleDescription("52 MB of 48 MB per message");
});

it("says nothing of the limit for one file under it", async () => {
  const list = await renderList([part("plan.pdf", 1_000_000)], 1_000_000);
  expect(list).toHaveAccessibleDescription("");
  // The live region is there from the start, empty, so its first change is heard.
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

it("says the parts are over the limit when only images in the body are, with nothing listed", async () => {
  // Two ready images in the body are not listed.
  const image = (name: string) => part(name, 30_000_000, { inline: true, cid: `${name}@rustpost` });
  const list = await renderList([image("a"), image("b")], 60_000_000);
  expect(list).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("57 MB of 48 MB per message");
});

it("has its live region before the first file, so the first change is heard", async () => {
  await renderList([], 0);
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

it("says how many files wait, as the composer counts them", async () => {
  const list = await renderList([part("a.pdf", 30_000_000), part("b.pdf", 30_000_000, { status: "error", error: "overTotal" })], 30_000_000, 1);
  expect(list).toHaveAccessibleDescription("29 MB of 48 MB per message · 1 file waits for room: remove another one");
});

it("says which uploads wait their turn, without a progress bar", async () => {
  const list = await renderList([part("a.pdf", 10, { status: "uploading", loaded: 5 }), part("b.pdf", 10, { status: "uploading", loaded: 0, queued: true })], 20);
  const items = within(list!).getAllByRole("listitem");
  expect(items.map((item) => item.getAttribute("aria-label"))).toEqual(["a.pdf, Uploading, 50%", "b.pdf, Waiting to upload"]);
  expect(items[1]!.querySelector(".MuiLinearProgress-root")).toBeNull();
});

it("offers to try again a failed upload whose bytes are kept, and only that one", async () => {
  const onRetry = vi.fn();
  const list = await renderList([part("kept.pdf", 10, { status: "error", error: "failed", retry: true }), part("gone.pdf", 10, { status: "error", error: "failed" })], 0, 0, onRetry);
  expect(within(list!).queryByRole("button", { name: "Try gone.pdf again" })).toBeNull();
  await userEvent.setup().click(within(list!).getByRole("button", { name: "Try kept.pdf again" }));
  expect(onRetry).toHaveBeenCalledWith("kept.pdf");
  // The button goes once the part is tried again: the focus stays on the file.
  expect(within(list!).getByRole("button", { name: "Remove kept.pdf" })).toHaveFocus();
});

it("keeps the focus in the list when the part tried again leaves it (an image that comes in at once)", async () => {
  function Live() {
    const [parts, setParts] = useState([part("pic.png", 10, { type: "image/png", inline: true, cid: "pic@rustpost", status: "error", error: "failed", retry: true })]);
    return (
      <AttachmentList attachments={parts} maxBytes={50_000_000} totalBytes={0} maxTotalBytes={50_000_000} waiting={0} onRemove={() => {}} onRetry={() => setParts([{ ...parts[0]!, status: "ready", error: undefined, retry: undefined }])} />
    );
  }
  render(
    <LocaleProvider>
      <ThemeRoot>
        <Live />
      </ThemeRoot>
    </LocaleProvider>,
  );
  await userEvent.setup().click(await screen.findByRole("button", { name: "Try pic.png again" }));
  expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
});

it("says about how large the encrypted message is, even with one file", async () => {
  const list = await renderList([part("plan.pdf", 20_000_000)], 39_000_000, 0, () => {}, { encrypt: true });
  expect(list).toHaveAccessibleDescription("About 37 MB of 48 MB once encrypted");
});

it("says it of a signed message too", async () => {
  const list = await renderList([part("plan.pdf", 20_000_000)], 27_000_000, 0, () => {}, { encrypt: false });
  expect(list).toHaveAccessibleDescription("About 26 MB of 48 MB once signed");
});
